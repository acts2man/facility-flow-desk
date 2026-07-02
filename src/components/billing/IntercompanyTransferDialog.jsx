import React, { useState, useEffect, useMemo, useRef } from "react";
import { base44 } from "@/api/base44Client";
import { useMutation, useQueryClient, useQuery } from "@tanstack/react-query";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Badge } from "@/components/ui/badge";
import { useToast } from "@/components/ui/use-toast";
import { Loader2, ArrowLeftRight, AlertCircle } from "lucide-react";
import { format, parseISO } from "date-fns";
import { createIntercompanyTransfer, updateIntercompanyTransfer } from "@/lib/intercompanyTransfer";
import { invoiceBalanceCap, isTransferOverCap, parseTransferAmount } from "@/lib/intercompanyTransferCap";
import {
  OTHER_REASON,
  TRANSFER_REASON_OPTIONS,
  DEFAULT_TRANSFER_REASON_PRESET,
  composeReason,
  parseReason,
  isReasonValid,
} from "@/lib/intercompanyTransferReason";

/**
 * IntercompanyTransferDialog — records (create) or amends (edit) a cross-LLC
 * payment that will be applied to an EXISTING invoice once the funds land
 * (status pending). Layout models TransactionPairingDialog; invoice/amount
 * selection models PostPaymentSplitDialog.
 *
 * Props:
 *   open, onOpenChange
 *   resident      — optional; when provided the resident is locked (OM flow from
 *                   the resident Billing tab where the misrouted payment was noticed)
 *   editTarget    — optional; an existing pending intercompany_transfer row. When
 *                   provided the dialog runs in EDIT mode: fields pre-fill and the
 *                   resident is LOCKED (never changed on edit).
 *   onCreated     — optional callback after a successful create
 */
export default function IntercompanyTransferDialog({ open, onOpenChange, resident, editTarget, onCreated }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const isEdit = !!editTarget?.id;

  // The resident is locked either by an explicit resident prop OR by edit mode.
  const lockedResidentId = resident?.id || (isEdit ? editTarget?.resident_id : "") || "";
  const lockResident = !!lockedResidentId;

  const [fromLlcId, setFromLlcId] = useState("");
  const [toLlcId, setToLlcId] = useState("");
  const [residentId, setResidentId] = useState(lockedResidentId);
  const [invoiceId, setInvoiceId] = useState("");
  const [amount, setAmount] = useState("");
  const [expectedBy, setExpectedBy] = useState("");
  const [reference, setReference] = useState("");
  const [referenceDirty, setReferenceDirty] = useState(false);
  // Reason is stored as a single free-text column but entered via a preset
  // dropdown + optional details line. These two fields compose into `reason`.
  const [reasonPreset, setReasonPreset] = useState(DEFAULT_TRANSFER_REASON_PRESET);
  const [reasonDetails, setReasonDetails] = useState("");
  const [paymentMethod, setPaymentMethod] = useState("intercompany");

  // Tracks the invoice the edit dialog opened with, so its pre-filled amount is
  // not clobbered when the invoice query resolves (mirror of referenceDirty).
  const initialInvoiceRef = useRef(null);

  // Reset / pre-fill whenever the dialog opens.
  useEffect(() => {
    if (!open) return;
    if (isEdit) {
      setFromLlcId(editTarget.from_llc_id || "");
      setToLlcId(editTarget.to_llc_id || "");
      setResidentId(editTarget.resident_id || "");
      setInvoiceId(editTarget.invoice_id || "");
      setAmount(editTarget.amount != null ? String(editTarget.amount) : "");
      setExpectedBy(editTarget.expected_by || "");
      setReference(editTarget.reference || "");
      setReferenceDirty(true); // keep the pre-filled reference when the invoice query resolves
      {
        const { preset, details } = parseReason(editTarget.reason || "");
        setReasonPreset(preset);
        setReasonDetails(details);
      }
      setPaymentMethod(editTarget.payment_method || "intercompany");
      initialInvoiceRef.current = editTarget.invoice_id || null;
    } else {
      setFromLlcId("");
      setToLlcId("");
      setResidentId(resident?.id || "");
      setInvoiceId("");
      setAmount("");
      setExpectedBy("");
      setReference("");
      setReferenceDirty(false);
      setReasonPreset(DEFAULT_TRANSFER_REASON_PRESET);
      setReasonDetails("");
      setPaymentMethod("intercompany");
      initialInvoiceRef.current = null;
    }
  }, [open, isEdit, editTarget, resident?.id]);

  const { data: llcs = [] } = useQuery({
    queryKey: ["llcs", "all"],
    queryFn: () => base44.entities.LLC.list("name", 200),
    staleTime: 60000,
    enabled: open,
  });

  // Residents — used both to resolve names (locked display) and, in create mode,
  // to build the alphabetical, To-LLC-scoped picker.
  const { data: residents = [] } = useQuery({
    queryKey: ["residents", "ict-picker"],
    queryFn: () => base44.entities.Resident.list("last_name", 500),
    staleTime: 60000,
    enabled: open,
  });

  // Open/overdue invoices at the receiving (To) LLC — the scope for both the
  // resident picker and the target-invoice picker.
  const { data: llcInvoices = [], isFetching: llcInvoicesFetching } = useQuery({
    queryKey: ["accounting-invoices", "by-llc", toLlcId, "ict"],
    queryFn: () => base44.entities.AccountingInvoice.filter({ llc_id: toLlcId }, "-date", 500),
    staleTime: 30000,
    enabled: open && !!toLlcId,
  });

  // EDIT — authoritative fetch of the currently-linked invoice by id (read-only).
  // Guarantees the entry-cap is the invoice's CURRENT open balance the moment the
  // prefilled dialog opens, even if that invoice isn't in the To-LLC list above
  // (older than the 500-row window, or since paid/closed). The cap must never be
  // inferred from the transfer amount.
  const { data: linkedInvoiceRows = [] } = useQuery({
    queryKey: ["accounting-invoice", "by-id", editTarget?.invoice_id],
    queryFn: () => base44.entities.AccountingInvoice.filter({ id: editTarget.invoice_id }),
    staleTime: 30000,
    enabled: open && isEdit && !!editTarget?.invoice_id,
  });
  const linkedInvoice = linkedInvoiceRows[0] || null;

  // All eligible open invoices at the To-LLC (any resident).
  const llcOpenInvoices = useMemo(() => {
    return llcInvoices.filter(inv =>
      ["open", "overdue"].includes(inv.status) &&
      (inv.balance || 0) > 0 &&
      inv.invoice_type !== "credit_memo" &&
      (!toLlcId || inv.llc_id === toLlcId)
    );
  }, [llcInvoices, toLlcId]);

  // Distinct residents that have an eligible open invoice at the To-LLC.
  const eligibleResidentIds = useMemo(() => {
    const s = new Set();
    for (const inv of llcOpenInvoices) if (inv.resident_id) s.add(inv.resident_id);
    return s;
  }, [llcOpenInvoices]);

  // Resident picker options — scoped to the To-LLC, sorted last_name then first_name.
  const residentOptions = useMemo(() => {
    return residents
      .filter(r => eligibleResidentIds.has(r.id))
      .sort((a, b) => {
        const l = (a.last_name || "").localeCompare(b.last_name || "");
        return l !== 0 ? l : (a.first_name || "").localeCompare(b.first_name || "");
      });
  }, [residents, eligibleResidentIds]);

  const activeResident = useMemo(() => {
    if (resident?.id) return resident;
    return residents.find(r => r.id === residentId) || null;
  }, [resident, residents, residentId]);

  const lockedName = useMemo(() => {
    if (resident?.id) return `${resident.first_name || ""} ${resident.last_name || ""}`.trim() || resident.id;
    if (activeResident) return `${activeResident.first_name || ""} ${activeResident.last_name || ""}`.trim() || activeResident.id;
    return lockedResidentId || "—";
  }, [resident, activeResident, lockedResidentId]);

  // Eligible target invoices — the To-LLC open invoices for the chosen resident.
  const eligibleInvoices = useMemo(() => {
    return llcOpenInvoices.filter(inv => inv.resident_id === residentId);
  }, [llcOpenInvoices, residentId]);

  // In edit mode, never silently drop the pre-filled invoice: if it isn't in the
  // eligible set, surface it anyway so the operator still sees what's set. The
  // pinned option carries the invoice's REAL balance (from the To-LLC list or the
  // by-id fetch) — NEVER the transfer amount. If neither has resolved yet, balance
  // is left null (unknown) so the cap gate blocks a save until it is known.
  const invoiceOptions = useMemo(() => {
    const opts = [...eligibleInvoices];
    if (isEdit && invoiceId && !opts.some(i => i.id === invoiceId)) {
      const pinned = llcInvoices.find(i => i.id === invoiceId) || linkedInvoice;
      opts.unshift(pinned || { id: invoiceId, number: null, balance: null });
    }
    return opts;
  }, [eligibleInvoices, isEdit, invoiceId, llcInvoices, linkedInvoice]);

  const selectedInvoice = useMemo(
    () => invoiceOptions.find(i => i.id === invoiceId) || null,
    [invoiceOptions, invoiceId]
  );

  // Create mode only: clear the chosen resident if it falls out of the To-LLC set
  // (mirror the invoice-eviction guard). Wait for the invoice query to settle so a
  // just-picked resident isn't cleared mid-load.
  useEffect(() => {
    if (isEdit || lockResident) return;
    if (!toLlcId || llcInvoicesFetching) return;
    if (residentId && !eligibleResidentIds.has(residentId)) {
      setResidentId("");
    }
  }, [isEdit, lockResident, toLlcId, llcInvoicesFetching, residentId, eligibleResidentIds]);

  // Clear the chosen invoice if it falls out of the eligible set (create mode).
  // Edit mode keeps the pre-filled invoice (see invoiceOptions).
  useEffect(() => {
    if (isEdit) return;
    if (invoiceId && !eligibleInvoices.some(i => i.id === invoiceId)) {
      setInvoiceId("");
    }
  }, [isEdit, eligibleInvoices, invoiceId]);

  // Default amount to the invoice balance; auto-suggest the reference string. In
  // edit mode, don't overwrite the pre-filled amount for the initial invoice.
  useEffect(() => {
    if (!selectedInvoice) return;
    if (!(isEdit && selectedInvoice.id === initialInvoiceRef.current)) {
      setAmount(String(selectedInvoice.balance ?? ""));
    }
    if (!referenceDirty) {
      const last = activeResident?.last_name || "";
      setReference(`ICT ${selectedInvoice.number || ""} ${last}`.trim());
    }
  }, [selectedInvoice, activeResident, referenceDirty, isEdit]);

  const llcLabel = (code) => {
    const llc = llcs.find(l => l.llc_id === code);
    return llc ? `${llc.name}${llc.llc_id ? ` (${llc.llc_id})` : ""}` : code;
  };

  const fmtPeriod = (inv) => {
    try {
      if (inv?.period_start && inv?.period_end) {
        return `${format(parseISO(inv.period_start), "MMM d")}–${format(parseISO(inv.period_end), "MMM d")}`;
      }
      if (inv?.date) return format(parseISO(inv.date), "MMM d, yyyy");
    } catch {
      /* fall through to em-dash on any unparseable date */
    }
    return "—";
  };

  const invoiceLabel = (inv) =>
    `${inv.number || (inv.id || "").slice(0, 8)} · ${fmtPeriod(inv)} · $${Number(inv.balance || 0).toFixed(2)}`;

  const parsedAmount = parseTransferAmount(amount);
  // Entry cap: a transfer can never apply more than the target invoice's CURRENT
  // open balance. The cap is derived from the selected invoice via shared pure
  // helpers (same logic the mutation backstop + unit tests use). Applies to BOTH
  // create and edit. `invoiceBalance == null` means the balance isn't known yet —
  // Save stays disabled until it resolves, so an unverifiable cap can't leak a
  // save through.
  const invoiceBalance = invoiceBalanceCap(selectedInvoice);
  const capKnown = invoiceBalance != null;
  const overCap = isTransferOverCap(amount, selectedInvoice);

  // Reason: preset + optional details compose into the stored free-text column.
  // "Other" makes details required (see isReasonValid).
  const reasonSelection = { preset: reasonPreset, details: reasonDetails };
  const reason = composeReason(reasonSelection);
  const reasonValid = isReasonValid(reasonSelection);
  const reasonDetailsRequired = reasonPreset === OTHER_REASON;

  const canSubmit =
    !!toLlcId &&
    !!residentId &&
    !!selectedInvoice &&
    capKnown &&
    parsedAmount > 0 &&
    !overCap &&
    reasonValid &&
    !!expectedBy &&
    fromLlcId !== toLlcId;

  const saveMutation = useMutation({
    mutationFn: async () => {
      if (fromLlcId && fromLlcId === toLlcId) {
        throw new Error("The sending and receiving LLC must be different.");
      }
      if (parsedAmount <= 0) {
        throw new Error("Amount must be greater than zero.");
      }
      if (!capKnown) {
        throw new Error("The invoice balance isn't loaded yet — wait a moment and try again.");
      }
      if (overCap) {
        throw new Error(`Amount can't exceed the invoice balance ($${invoiceBalance.toFixed(2)}).`);
      }
      if (!reasonValid) {
        throw new Error('Enter details for the "Other" reason.');
      }
      if (isEdit) {
        return updateIntercompanyTransfer({
          ict: editTarget,
          fromLlcId,
          toLlcId,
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
      qc.invalidateQueries({ queryKey: ["intercompany-transfers"] });
      qc.invalidateQueries({ queryKey: ["accounting-invoices"] });
      qc.invalidateQueries({ queryKey: ["collection-cases"] });
      if (isEdit) {
        toast({
          title: res?.noop ? "No change" : "Intercompany transfer updated",
          description: res?.noop
            ? "This transfer was no longer pending — nothing was changed."
            : `${llcLabel(fromLlcId) || "?"} → ${llcLabel(toLlcId)} · $${parsedAmount.toFixed(2)} · invoice #${selectedInvoice?.number || "—"}.`,
        });
      } else {
        toast({
          title: "Intercompany transfer created",
          description: `${llcLabel(fromLlcId) || "?"} → ${llcLabel(toLlcId)} · $${parsedAmount.toFixed(2)} · invoice #${selectedInvoice?.number} held from collections until ${expectedBy}.`,
        });
        onCreated?.();
      }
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
      <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <ArrowLeftRight className="w-4 h-4 text-indigo-600" />
            {isEdit ? "Edit Intercompany Transfer" : "New Intercompany Transfer"}
          </DialogTitle>
        </DialogHeader>

        <div className="space-y-4">
          {/* From / To LLC — LOCKED on edit (changing an LLC is cancel-and-recreate). */}
          {isEdit ? (
            // Locked in edit mode — plain read-only text, never an interactive
            // control. Changing an LLC is cancel-and-recreate, not an edit.
            <div className="grid grid-cols-2 gap-3">
              <div>
                <Label>From LLC (paid)</Label>
                <div
                  aria-readonly="true"
                  className="mt-1.5 px-3 py-2 rounded-md border bg-muted/40 text-sm font-medium text-muted-foreground"
                >
                  {llcLabel(fromLlcId) || "—"}
                </div>
              </div>
              <div>
                <Label>To LLC (owes)</Label>
                <div
                  aria-readonly="true"
                  className="mt-1.5 px-3 py-2 rounded-md border bg-muted/40 text-sm font-medium text-muted-foreground"
                >
                  {llcLabel(toLlcId) || "—"}
                </div>
              </div>
            </div>
          ) : (
            <>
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
            </>
          )}

          {/* Resident */}
          <div>
            <Label>Resident</Label>
            {lockResident ? (
              <div className="mt-1.5 px-3 py-2 rounded-md border bg-muted/40 text-sm font-medium">
                {lockedName}
              </div>
            ) : (
              <Select value={residentId} onValueChange={setResidentId} disabled={!toLlcId}>
                <SelectTrigger className="mt-1.5">
                  <SelectValue placeholder={
                    !toLlcId ? "Select To LLC first"
                      : residentOptions.length === 0 ? "No residents with open invoices at that LLC"
                      : "Select resident..."
                  } />
                </SelectTrigger>
                <SelectContent>
                  {residentOptions.map(r => (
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
                  !toLlcId ? "Select the receiving LLC first..."
                    : !residentId ? "Select a resident first..."
                    : invoiceOptions.length === 0 ? "No open invoices at that LLC"
                    : "Select invoice..."
                } />
              </SelectTrigger>
              <SelectContent>
                {invoiceOptions.map(inv => (
                  <SelectItem key={inv.id} value={inv.id}>
                    {invoiceLabel(inv)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {selectedInvoice && (
              <div className="mt-1.5 text-xs text-muted-foreground flex items-center gap-2">
                <Badge variant="outline" className="bg-orange-50 text-orange-700 border-orange-200">
                  ${(selectedInvoice.balance || 0).toFixed(2)} balance
                </Badge>
                {selectedInvoice.date && <span>Issued {fmtPeriod({ date: selectedInvoice.date })}</span>}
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
                  max={capKnown ? invoiceBalance : undefined}
                  value={amount}
                  onChange={e => setAmount(e.target.value)}
                  placeholder="0.00"
                  className={overCap ? "border-red-400 focus-visible:ring-red-400" : ""}
                />
              </div>
              {selectedInvoice && (
                !capKnown ? (
                  <p className="mt-1 text-xs text-muted-foreground">Loading invoice balance…</p>
                ) : overCap ? (
                  <p className="mt-1 text-xs text-red-600 flex items-center gap-1.5">
                    <AlertCircle className="w-3.5 h-3.5" />
                    Amount can't exceed the invoice balance (${invoiceBalance.toFixed(2)}).
                  </p>
                ) : (
                  <p className="mt-1 text-xs text-muted-foreground">Max: ${invoiceBalance.toFixed(2)}</p>
                )
              )}
            </div>
            <div>
              <Label>Expected By *</Label>
              <Input type="date" value={expectedBy} onChange={e => setExpectedBy(e.target.value)} className="mt-1.5" />
            </div>
          </div>

          {/* Payment method — editable on edit; create hard-codes "intercompany". */}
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

          {/* Reason — preset dropdown + optional details, composed into one
              free-text column. "Other" makes details required. */}
          <div className="space-y-2">
            <div>
              <Label>Reason</Label>
              <Select value={reasonPreset} onValueChange={setReasonPreset}>
                <SelectTrigger className="mt-1.5"><SelectValue placeholder="Select a reason..." /></SelectTrigger>
                <SelectContent>
                  {TRANSFER_REASON_OPTIONS.map(opt => (
                    <SelectItem key={opt} value={opt}>{opt}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label>{reasonDetailsRequired ? "Details *" : "Details (optional)"}</Label>
              <Input
                value={reasonDetails}
                onChange={e => setReasonDetails(e.target.value)}
                placeholder={reasonDetailsRequired ? "Describe the reason" : "Add details (optional)"}
                className="mt-1.5"
              />
              {reasonDetailsRequired && !reasonValid && (
                <p className="mt-1 text-xs text-red-600 flex items-center gap-1.5">
                  <AlertCircle className="w-3.5 h-3.5" /> Details are required when the reason is "Other".
                </p>
              )}
            </div>
          </div>

          <p className="text-xs text-muted-foreground bg-slate-50 border rounded px-3 py-2">
            {isEdit ? "Saving" : "Creating"} this transfer holds invoice #{selectedInvoice?.number || "—"} out of collections until <strong>{expectedBy || "the expected date"}</strong>.
            No payment is posted until you <strong>Confirm</strong> the transfer on the Intercompany Transfers page.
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
              : (isEdit ? "Save Changes" : "Create Transfer")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
