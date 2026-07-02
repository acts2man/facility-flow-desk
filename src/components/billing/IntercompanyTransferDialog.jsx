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
import { Loader2, ArrowLeftRight, AlertCircle, Pencil } from "lucide-react";
import { format } from "date-fns";
import { createIntercompanyTransfer, updateIntercompanyTransfer } from "@/lib/intercompanyTransfer";

/**
 * IntercompanyTransferDialog — records a cross-LLC payment that will be applied
 * to an EXISTING invoice once the funds land (status pending). Layout models
 * TransactionPairingDialog; invoice/amount selection models PostPaymentSplitDialog.
 *
 * Props:
 *   open, onOpenChange
 *   resident      — optional; when provided the resident is locked (OM flow from
 *                   the resident Billing tab where the misrouted payment was noticed).
 *                   In EDIT mode this MUST be the transfer's resident (also locked).
 *   editTarget    — optional; when provided the dialog runs in EDIT mode for that
 *                   PENDING intercompany_transfer row: resident + From/To LLC are
 *                   locked, all fields prefill, and Save calls
 *                   updateIntercompanyTransfer (not create).
 *   onCreated     — optional callback after a successful create/update
 */
export default function IntercompanyTransferDialog({ open, onOpenChange, resident, editTarget, onCreated }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const isEdit = !!editTarget;
  // Resident is locked when passed explicitly OR whenever we're editing.
  const lockResident = isEdit || !!resident?.id;

  const [fromLlcId, setFromLlcId] = useState("");
  const [toLlcId, setToLlcId] = useState("");
  const [residentId, setResidentId] = useState(resident?.id || "");
  const [invoiceId, setInvoiceId] = useState("");
  const [amount, setAmount] = useState("");
  const [amountDirty, setAmountDirty] = useState(false);
  const [expectedBy, setExpectedBy] = useState("");
  const [reference, setReference] = useState("");
  const [referenceDirty, setReferenceDirty] = useState(false);
  const [reason, setReason] = useState("");
  const [paymentMethod, setPaymentMethod] = useState("intercompany");

  // Reset (create) or prefill (edit) whenever the dialog opens.
  useEffect(() => {
    if (!open) return;
    if (editTarget) {
      setFromLlcId(editTarget.from_llc_id || "");
      setToLlcId(editTarget.to_llc_id || "");
      setResidentId(editTarget.resident_id || "");
      setInvoiceId(editTarget.invoice_id || "");
      setAmount(editTarget.amount != null ? String(editTarget.amount) : "");
      setAmountDirty(true);      // preserve the prefilled amount (don't clobber with balance)
      setExpectedBy(editTarget.expected_by || "");
      setReference(editTarget.reference || "");
      setReferenceDirty(true);   // preserve the prefilled reference
      setReason(editTarget.reason || "");
      setPaymentMethod(editTarget.payment_method || "intercompany");
    } else {
      setFromLlcId("");
      setToLlcId("");
      setResidentId(resident?.id || "");
      setInvoiceId("");
      setAmount("");
      setAmountDirty(false);
      setExpectedBy("");
      setReference("");
      setReferenceDirty(false);
      setReason("");
      setPaymentMethod("intercompany");
    }
  }, [open, resident?.id, editTarget]);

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

  // In EDIT mode the currently-linked invoice must always be selectable, even if
  // its balance dropped to 0 / it left the open set since the transfer was made.
  const currentInvoice = useMemo(
    () => (isEdit ? (residentInvoices.find(i => i.id === editTarget?.invoice_id) || null) : null),
    [isEdit, residentInvoices, editTarget]
  );

  // The dropdown options: eligible open invoices, plus the currently-linked one
  // pinned to the top in edit mode if it isn't already eligible.
  const invoiceOptions = useMemo(() => {
    if (currentInvoice && !eligibleInvoices.some(i => i.id === currentInvoice.id)) {
      return [currentInvoice, ...eligibleInvoices];
    }
    return eligibleInvoices;
  }, [eligibleInvoices, currentInvoice]);

  const selectedInvoice = useMemo(
    () => invoiceOptions.find(i => i.id === invoiceId) || null,
    [invoiceOptions, invoiceId]
  );

  // Clear the chosen invoice if it falls out of the option set (e.g. to-LLC change
  // in create mode). The pinned current invoice keeps edit-mode selection stable.
  useEffect(() => {
    if (invoiceId && !invoiceOptions.some(i => i.id === invoiceId)) {
      setInvoiceId("");
    }
  }, [invoiceOptions, invoiceId]);

  // Default amount to the invoice balance (unless the operator has typed one);
  // auto-suggest the reference string (unless edited/prefilled).
  useEffect(() => {
    if (selectedInvoice) {
      if (!amountDirty) setAmount(String(selectedInvoice.balance ?? ""));
      if (!referenceDirty) {
        const last = activeResident?.last_name || "";
        setReference(`ICT ${selectedInvoice.number || ""} ${last}`.trim());
      }
    }
  }, [selectedInvoice, activeResident, referenceDirty, amountDirty]);

  const llcLabel = (code) => {
    const llc = llcs.find(l => l.llc_id === code);
    return llc ? `${llc.name}${llc.llc_id ? ` (${llc.llc_id})` : ""}` : code;
  };

  const parsedAmount = parseFloat(amount) || 0;

  // ENTRY CAP: the transfer can't exceed the selected invoice's current open
  // balance. Shared by create + edit (same component). $0.005 tolerance guards
  // float noise. expectedBy is not required in edit mode (it may already be set).
  const invoiceBalance = selectedInvoice ? Number(selectedInvoice.balance || 0) : 0;
  const overCap = !!selectedInvoice && parsedAmount > invoiceBalance + 0.005;

  const canSubmit =
    !!toLlcId &&
    !!residentId &&
    !!selectedInvoice &&
    parsedAmount > 0 &&
    !overCap &&
    (isEdit || !!expectedBy) &&
    fromLlcId !== toLlcId;

  const saveMutation = useMutation({
    mutationFn: async () => {
      if (fromLlcId && fromLlcId === toLlcId) {
        throw new Error("The sending and receiving LLC must be different.");
      }
      if (overCap) {
        throw new Error(`Amount can't exceed the invoice balance ($${invoiceBalance.toFixed(2)}).`);
      }
      if (isEdit) {
        return updateIntercompanyTransfer({
          ict: editTarget,
          invoice: selectedInvoice,
          amount: parsedAmount,
          expectedBy,
          reference,
          reason,
          paymentMethod,
        });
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
    onSuccess: (res) => {
      // Stale-status guard: the row moved past pending while the dialog was open.
      if (res?.noop) {
        qc.invalidateQueries({ queryKey: ["intercompany-transfers"] });
        toast({
          title: "Can't edit transfer",
          description: "This transfer is no longer pending and can't be edited.",
          variant: "destructive",
        });
        onCreated?.();
        onOpenChange(false);
        return;
      }
      qc.invalidateQueries({ queryKey: ["intercompany-transfers"] });
      qc.invalidateQueries({ queryKey: ["accounting-invoices"] });
      qc.invalidateQueries({ queryKey: ["collection-cases"] });
      toast(
        isEdit
          ? {
              title: "Transfer updated",
              description: `${llcLabel(fromLlcId)} → ${llcLabel(toLlcId)} · $${parsedAmount.toFixed(2)} · invoice #${selectedInvoice?.number}.`,
            }
          : {
              title: "Intercompany transfer created",
              description: `${llcLabel(fromLlcId) || "?"} → ${llcLabel(toLlcId)} · $${parsedAmount.toFixed(2)} · invoice #${selectedInvoice?.number} held from collections until ${expectedBy}.`,
            }
      );
      onCreated?.();
      onOpenChange(false);
    },
    onError: (err) => toast({
      title: isEdit ? "Could not update transfer" : "Could not create transfer",
      description: err.message,
      variant: "destructive",
    }),
  });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            {isEdit
              ? <><Pencil className="w-4 h-4 text-indigo-600" />Edit Intercompany Transfer</>
              : <><ArrowLeftRight className="w-4 h-4 text-indigo-600" />New Intercompany Transfer</>}
          </DialogTitle>
        </DialogHeader>

        <div className="space-y-4">
          {/* From / To LLC — locked in edit mode (changing them is cancel-and-recreate). */}
          <div className="grid grid-cols-2 gap-3">
            <div>
              <Label>From LLC (paid)</Label>
              {isEdit ? (
                <div className="mt-1.5 px-3 py-2 rounded-md border bg-muted/40 text-sm font-medium">{llcLabel(fromLlcId)}</div>
              ) : (
                <Select value={fromLlcId} onValueChange={setFromLlcId}>
                  <SelectTrigger className="mt-1.5"><SelectValue placeholder="Sending LLC..." /></SelectTrigger>
                  <SelectContent>
                    {llcs.map(l => (
                      <SelectItem key={l.id} value={l.llc_id}>{l.name}{l.llc_id ? ` (${l.llc_id})` : ""}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}
            </div>
            <div>
              <Label>To LLC (owes)</Label>
              {isEdit ? (
                <div className="mt-1.5 px-3 py-2 rounded-md border bg-muted/40 text-sm font-medium">{llcLabel(toLlcId)}</div>
              ) : (
                <Select value={toLlcId} onValueChange={setToLlcId}>
                  <SelectTrigger className="mt-1.5"><SelectValue placeholder="Receiving LLC..." /></SelectTrigger>
                  <SelectContent>
                    {llcs.map(l => (
                      <SelectItem key={l.id} value={l.llc_id}>{l.name}{l.llc_id ? ` (${l.llc_id})` : ""}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}
            </div>
          </div>
          {!isEdit && fromLlcId && toLlcId && fromLlcId === toLlcId && (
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
            <Select
              value={invoiceId}
              onValueChange={(v) => { setInvoiceId(v); setAmountDirty(false); }}
              disabled={!residentId || !toLlcId}
            >
              <SelectTrigger className="mt-1.5">
                <SelectValue placeholder={
                  !residentId ? "Select a resident first..."
                    : !toLlcId ? "Select the receiving LLC first..."
                    : invoiceOptions.length === 0 ? "No open invoices at that LLC"
                    : "Select invoice..."
                } />
              </SelectTrigger>
              <SelectContent>
                {invoiceOptions.map(inv => (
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
                <Input
                  type="number"
                  step="0.01"
                  min="0.01"
                  max={selectedInvoice ? invoiceBalance : undefined}
                  value={amount}
                  onChange={e => { setAmount(e.target.value); setAmountDirty(true); }}
                  placeholder="0.00"
                  className={overCap ? "border-red-400 focus-visible:ring-red-400" : ""}
                />
              </div>
              {selectedInvoice && (
                <p className={`mt-1 text-xs ${overCap ? "text-red-600" : "text-muted-foreground"}`}>
                  {overCap
                    ? `Amount can't exceed the invoice balance ($${invoiceBalance.toFixed(2)}).`
                    : `Max: invoice balance $${invoiceBalance.toFixed(2)}`}
                </p>
              )}
            </div>
            <div>
              <Label>Expected By {isEdit ? "" : "*"}</Label>
              <Input type="date" value={expectedBy} onChange={e => setExpectedBy(e.target.value)} className="mt-1.5" />
            </div>
          </div>

          {/* Reference + (edit only) payment method */}
          <div className={isEdit ? "grid grid-cols-2 gap-3" : ""}>
            <div>
              <Label>Reference</Label>
              <Input
                value={reference}
                onChange={e => { setReference(e.target.value); setReferenceDirty(true); }}
                placeholder="ICT INV-… LastName"
                className="mt-1.5"
              />
            </div>
            {isEdit && (
              <div>
                <Label>Payment Method</Label>
                <Input
                  value={paymentMethod}
                  onChange={e => setPaymentMethod(e.target.value)}
                  placeholder="intercompany"
                  className="mt-1.5"
                />
              </div>
            )}
          </div>

          {/* Reason */}
          <div>
            <Label>Reason / Notes</Label>
            <Textarea value={reason} onChange={e => setReason(e.target.value)} placeholder="Why is this being transferred?" className="mt-1.5 h-16" />
          </div>

          <p className="text-xs text-muted-foreground bg-slate-50 border rounded px-3 py-2">
            {isEdit ? (
              <>Editing this pending transfer updates the transfer record only — no payment is posted and no invoice balance changes. It stays <strong>pending</strong> until you <strong>Confirm</strong> it.</>
            ) : (
              <>Creating this transfer holds invoice #{selectedInvoice?.number || "—"} out of collections until <strong>{expectedBy || "the expected date"}</strong>. No payment is posted until you <strong>Confirm</strong> the transfer on the Intercompany Transfers page.</>
            )}
          </p>
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button
            onClick={() => saveMutation.mutate()}
            disabled={!canSubmit || saveMutation.isPending}
            className="bg-indigo-600 hover:bg-indigo-700 text-white"
          >
            {saveMutation.isPending
              ? <><Loader2 className="w-3.5 h-3.5 mr-1.5 animate-spin" />{isEdit ? "Saving..." : "Creating..."}</>
              : isEdit ? "Save Changes" : "Create Transfer"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
