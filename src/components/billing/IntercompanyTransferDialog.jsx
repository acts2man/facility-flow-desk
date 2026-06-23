import React, { useState, useEffect, useMemo } from "react";
import { base44 } from "@/api/base44Client";
import { useMutation, useQueryClient, useQuery } from "@tanstack/react-query";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import { useToast } from "@/components/ui/use-toast";
import { Loader2, ArrowLeftRight, AlertCircle } from "lucide-react";
import { format } from "date-fns";
import { createIntercompanyTransfer } from "@/lib/intercompanyTransfer";

/**
 * IntercompanyTransferDialog — records a cross-LLC payment that will be applied
 * to an EXISTING invoice once the funds land (status pending). Layout models
 * TransactionPairingDialog; invoice/amount selection models PostPaymentSplitDialog.
 *
 * Props:
 *   open, onOpenChange
 *   resident      — optional; when provided the resident is locked (OM flow from
 *                   the resident Billing tab where the misrouted payment was noticed)
 *   onCreated     — optional callback after a successful create
 */
export default function IntercompanyTransferDialog({ open, onOpenChange, resident, onCreated }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const lockResident = !!resident?.id;

  const [fromLlcId, setFromLlcId] = useState("");
  const [toLlcId, setToLlcId] = useState("");
  const [residentId, setResidentId] = useState(resident?.id || "");
  const [invoiceId, setInvoiceId] = useState("");
  const [amount, setAmount] = useState("");
  const [expectedBy, setExpectedBy] = useState("");
  const [reference, setReference] = useState("");
  const [referenceDirty, setReferenceDirty] = useState(false);
  const [reason, setReason] = useState("");

  // Reset whenever the dialog opens.
  useEffect(() => {
    if (open) {
      setFromLlcId("");
      setToLlcId("");
      setResidentId(resident?.id || "");
      setInvoiceId("");
      setAmount("");
      setExpectedBy("");
      setReference("");
      setReferenceDirty(false);
      setReason("");
    }
  }, [open, resident?.id]);

  const { data: llcs = [] } = useQuery({
    queryKey: ["llcs", "all"],
    queryFn: () => base44.entities.LLC.list("name", 200),
    staleTime: 60000,
    enabled: open,
  });

  // Resident picker options (only when not locked to a single resident).
  const { data: residentList = [] } = useQuery({
    queryKey: ["residents", "ict-picker"],
    queryFn: () => base44.entities.Resident.list("last_name", 500),
    staleTime: 60000,
    enabled: open && !lockResident,
  });

  const activeResident = useMemo(() => {
    if (lockResident) return resident;
    return residentList.find(r => r.id === residentId) || null;
  }, [lockResident, resident, residentList, residentId]);

  // Invoices for the chosen resident; filtered to open/overdue at the receiving LLC.
  const { data: residentInvoices = [] } = useQuery({
    queryKey: ["accounting-invoices", "by-resident", residentId, "ict"],
    queryFn: () => base44.entities.AccountingInvoice.filter({ resident_id: residentId }, "-date", 200),
    staleTime: 30000,
    enabled: open && !!residentId,
  });

  const eligibleInvoices = useMemo(() => {
    return residentInvoices.filter(inv =>
      ["open", "overdue"].includes(inv.status) &&
      (inv.balance || 0) > 0 &&
      inv.invoice_type !== "credit_memo" &&
      (!toLlcId || inv.llc_id === toLlcId)
    );
  }, [residentInvoices, toLlcId]);

  const selectedInvoice = useMemo(
    () => eligibleInvoices.find(i => i.id === invoiceId) || null,
    [eligibleInvoices, invoiceId]
  );

  // Clear the chosen invoice if it falls out of the eligible set (e.g. to-LLC change).
  useEffect(() => {
    if (invoiceId && !eligibleInvoices.some(i => i.id === invoiceId)) {
      setInvoiceId("");
    }
  }, [eligibleInvoices, invoiceId]);

  // Default amount to the invoice balance; auto-suggest the reference string.
  useEffect(() => {
    if (selectedInvoice) {
      setAmount(String(selectedInvoice.balance ?? ""));
      if (!referenceDirty) {
        const last = activeResident?.last_name || "";
        setReference(`ICT ${selectedInvoice.number || ""} ${last}`.trim());
      }
    }
  }, [selectedInvoice, activeResident, referenceDirty]);

  const llcLabel = (code) => {
    const llc = llcs.find(l => l.llc_id === code);
    return llc ? `${llc.name}${llc.llc_id ? ` (${llc.llc_id})` : ""}` : code;
  };

  const parsedAmount = parseFloat(amount) || 0;
  const canSubmit =
    !!toLlcId &&
    !!residentId &&
    !!selectedInvoice &&
    parsedAmount > 0 &&
    !!expectedBy &&
    fromLlcId !== toLlcId;

  const createMutation = useMutation({
    mutationFn: async () => {
      if (fromLlcId && fromLlcId === toLlcId) {
        throw new Error("The sending and receiving LLC must be different.");
      }
      return createIntercompanyTransfer({
        fromLlcId,
        toLlcId,
        residentId,
        invoice: selectedInvoice,
        amount: parsedAmount,
        expectedBy,
        reference,
        reason,
      });
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["intercompany-transfers"] });
      qc.invalidateQueries({ queryKey: ["accounting-invoices"] });
      qc.invalidateQueries({ queryKey: ["collection-cases"] });
      toast({
        title: "Intercompany transfer created",
        description: `${llcLabel(fromLlcId) || "?"} → ${llcLabel(toLlcId)} · $${parsedAmount.toFixed(2)} · invoice #${selectedInvoice?.number} held from collections until ${expectedBy}.`,
      });
      onCreated?.();
      onOpenChange(false);
    },
    onError: (err) => toast({ title: "Could not create transfer", description: err.message, variant: "destructive" }),
  });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <ArrowLeftRight className="w-4 h-4 text-indigo-600" />
            New Intercompany Transfer
          </DialogTitle>
        </DialogHeader>

        <div className="space-y-4">
          {/* From / To LLC */}
          <div className="grid grid-cols-2 gap-3">
            <div>
              <Label>From LLC (paid)</Label>
              <Select value={fromLlcId} onValueChange={setFromLlcId}>
                <SelectTrigger className="mt-1.5"><SelectValue placeholder="Sending LLC..." /></SelectTrigger>
                <SelectContent>
                  {llcs.map(l => (
                    <SelectItem key={l.id} value={l.llc_id}>{l.name}{l.llc_id ? ` (${l.llc_id})` : ""}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label>To LLC (owes)</Label>
              <Select value={toLlcId} onValueChange={setToLlcId}>
                <SelectTrigger className="mt-1.5"><SelectValue placeholder="Receiving LLC..." /></SelectTrigger>
                <SelectContent>
                  {llcs.map(l => (
                    <SelectItem key={l.id} value={l.llc_id}>{l.name}{l.llc_id ? ` (${l.llc_id})` : ""}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>
          {fromLlcId && toLlcId && fromLlcId === toLlcId && (
            <p className="text-xs text-red-600 flex items-center gap-1.5">
              <AlertCircle className="w-3.5 h-3.5" /> Sending and receiving LLC must differ.
            </p>
          )}

          {/* Resident */}
          <div>
            <Label>Resident</Label>
            {lockResident ? (
              <div className="mt-1.5 px-3 py-2 rounded-md border bg-muted/40 text-sm font-medium">
                {`${resident.first_name || ""} ${resident.last_name || ""}`.trim() || resident.id}
              </div>
            ) : (
              <Select value={residentId} onValueChange={setResidentId}>
                <SelectTrigger className="mt-1.5"><SelectValue placeholder="Select resident..." /></SelectTrigger>
                <SelectContent>
                  {residentList.map(r => (
                    <SelectItem key={r.id} value={r.id}>
                      {`${r.first_name || ""} ${r.last_name || ""}`.trim() || r.id}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
          </div>

          {/* Target invoice */}
          <div>
            <Label>Target Invoice {toLlcId ? "(open/overdue at receiving LLC)" : ""}</Label>
            <Select value={invoiceId} onValueChange={setInvoiceId} disabled={!residentId || !toLlcId}>
              <SelectTrigger className="mt-1.5">
                <SelectValue placeholder={
                  !residentId ? "Select a resident first..."
                    : !toLlcId ? "Select the receiving LLC first..."
                    : eligibleInvoices.length === 0 ? "No open invoices at that LLC"
                    : "Select invoice..."
                } />
              </SelectTrigger>
              <SelectContent>
                {eligibleInvoices.map(inv => (
                  <SelectItem key={inv.id} value={inv.id}>
                    {inv.number || "—"} · ${(inv.balance || 0).toFixed(2)} due
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {selectedInvoice && (
              <div className="mt-1.5 text-xs text-muted-foreground flex items-center gap-2">
                <Badge variant="outline" className="bg-orange-50 text-orange-700 border-orange-200">
                  ${(selectedInvoice.balance || 0).toFixed(2)} balance
                </Badge>
                {selectedInvoice.date && <span>Issued {format(new Date(selectedInvoice.date), "MMM d, yyyy")}</span>}
              </div>
            )}
          </div>

          {/* Amount + Expected-by */}
          <div className="grid grid-cols-2 gap-3">
            <div>
              <Label>Amount *</Label>
              <div className="flex items-center gap-2 mt-1.5">
                <span className="text-sm text-muted-foreground">$</span>
                <Input type="number" step="0.01" min="0.01" value={amount} onChange={e => setAmount(e.target.value)} placeholder="0.00" />
              </div>
            </div>
            <div>
              <Label>Expected By *</Label>
              <Input type="date" value={expectedBy} onChange={e => setExpectedBy(e.target.value)} className="mt-1.5" />
            </div>
          </div>

          {/* Reference */}
          <div>
            <Label>Reference</Label>
            <Input
              value={reference}
              onChange={e => { setReference(e.target.value); setReferenceDirty(true); }}
              placeholder="ICT INV-… LastName"
              className="mt-1.5"
            />
          </div>

          {/* Reason */}
          <div>
            <Label>Reason / Notes</Label>
            <Textarea value={reason} onChange={e => setReason(e.target.value)} placeholder="Why is this being transferred?" className="mt-1.5 h-16" />
          </div>

          <p className="text-xs text-muted-foreground bg-slate-50 border rounded px-3 py-2">
            Creating this transfer holds invoice #{selectedInvoice?.number || "—"} out of collections until <strong>{expectedBy || "the expected date"}</strong>.
            No payment is posted until you <strong>Confirm</strong> the transfer on the Intercompany Transfers page.
          </p>
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button
            onClick={() => createMutation.mutate()}
            disabled={!canSubmit || createMutation.isPending}
            className="bg-indigo-600 hover:bg-indigo-700 text-white"
          >
            {createMutation.isPending
              ? <><Loader2 className="w-3.5 h-3.5 mr-1.5 animate-spin" />Creating...</>
              : "Create Transfer"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
