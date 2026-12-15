import React, { useState, useMemo, useEffect } from "react";
import { base44 } from "@/api/base44Client";
import { useMutation, useQueryClient, useQuery } from "@tanstack/react-query";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useToast } from "@/components/ui/use-toast";
import { format, parseISO } from "date-fns";
import { logBillingAudit, displayActor, resolveCurrentActor } from "@/lib/billingAudit";
import { isInvoiceOnCollectionsHold } from "@/lib/collectionsPredicate";
import { applyPaymentsToInvoice } from "@/lib/autoApplyFunds";
import { Loader2, ChevronDown, ChevronUp, AlertTriangle } from "lucide-react";

/**
 * ApplyPaymentDialog — apply UNAPPLIED payments (cash on account) to an open
 * invoice. Mirrors ApplyCreditDialog, but works on AccountingPayment rows with
 * invoice_id = null and uses PAYMENT math (amount_paid), not credits_applied.
 *
 * On apply, each held payment is applied up to the invoice's balance; if a held
 * payment exceeds the remaining balance it is split: the applied portion gets
 * invoice_id set (amount = applied), the leftover stays a held payment
 * (invoice_id null, amount = remainder).
 *
 * Payer/LLC safety (mirrors ApplyFundsConfirmDialog + the autoApplyFunds LLC
 * guard): the invoice dropdown defaults to invoices whose payer matches the cash
 * on account, and NEVER lists invoices from a different LLC than the cash. A
 * "Show all payers" toggle reveals other-payer (same-LLC) invoices with an amber
 * mismatch warning; cross-LLC application is never offered (that goes through the
 * intercompany transfer flow).
 *
 * Props:
 *   open, onOpenChange
 *   openInvoices   — invoices with open/overdue status and balance > 0
 *   heldPayments   — this resident's AccountingPayments where invoice_id is null
 *   residentId
 */
export default function ApplyPaymentDialog({ open, onOpenChange, openInvoices = [], heldPayments = [], residentId }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [advanced, setAdvanced] = useState(false);
  const [selectedIds, setSelectedIds] = useState([]);
  const [invoiceId, setInvoiceId] = useState("");
  // Reveal other-payer (same-LLC) invoices. Off by default so the safe,
  // matching-payer set is what the operator sees first.
  const [showAllPayers, setShowAllPayers] = useState(false);

  // Payer aliases for resolving payer_alias_id → display name (labels + warning).
  const { data: payerAliases = [] } = useQuery({
    queryKey: ["payer-aliases"],
    queryFn: () => base44.entities.PayerAlias.list(),
  });
  const aliasName = useMemo(() => {
    const byId = {};
    for (const a of payerAliases || []) {
      if (a?.id) byId[a.id] = a.alias || a.canonical || null;
    }
    return (id) => (id ? byId[id] || null : null);
  }, [payerAliases]);

  // Never draw from / apply to soft-deleted (voided) rows. Defensive: keeps the
  // dialog correct regardless of what the parent passes.
  const cashPool = useMemo(
    () => (heldPayments || []).filter(p => !p.is_soft_deleted),
    [heldPayments]
  );
  const invoicePool = useMemo(
    () => (openInvoices || []).filter(i => !i.is_soft_deleted),
    [openInvoices]
  );

  // Distinct payer(s) and LLC(s) of the cash being drawn from.
  const cashPayerSet = useMemo(
    () => new Set(cashPool.map(p => p.payer_alias_id).filter(Boolean)),
    [cashPool]
  );
  const cashLlcSet = useMemo(
    () => new Set(cashPool.map(p => p.llc_id).filter(Boolean)),
    [cashPool]
  );
  const cashPayerLabel = useMemo(() => {
    if (cashPayerSet.size === 1) return aliasName([...cashPayerSet][0]) || "these funds";
    if (cashPayerSet.size > 1) return "mixed-payer";
    return null;
  }, [cashPayerSet, aliasName]);

  // LLC boundary (ALWAYS enforced, even with "Show all payers"): an invoice is
  // eligible only when the cash carries no LLC, or the invoice has no LLC, or the
  // invoice's LLC is one the cash belongs to. Cross-LLC never appears here.
  const llcEligible = (inv) =>
    cashLlcSet.size === 0 || !inv.llc_id || cashLlcSet.has(inv.llc_id);
  // Payer match: invoice's payer is one of the cash pool's payers.
  const payerMatch = (inv) => !!inv.payer_alias_id && cashPayerSet.has(inv.payer_alias_id);

  // LLC-scoped candidates, oldest-due first (FIFO ordering preserved).
  const llcScopedInvoices = useMemo(
    () => invoicePool.filter(llcEligible).sort((a, b) => new Date(a.date) - new Date(b.date)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [invoicePool, cashLlcSet]
  );

  // Whether we can even do payer filtering (cash has a known payer).
  const canPayerFilter = cashPayerSet.size > 0;
  const matchingInvoices = useMemo(
    () => llcScopedInvoices.filter(payerMatch),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [llcScopedInvoices, cashPayerSet]
  );

  // The invoices actually shown in the dropdown. Default view = matching payer
  // only (when we can filter); "Show all payers" = every LLC-eligible invoice.
  const visibleInvoices = useMemo(() => {
    if (!canPayerFilter) return llcScopedInvoices; // no payer on the cash → can't filter
    return showAllPayers ? llcScopedInvoices : matchingInvoices;
  }, [canPayerFilter, showAllPayers, llcScopedInvoices, matchingInvoices]);

  // Are there any other-payer invoices we're currently hiding? Drives the toggle.
  const hasOtherPayerInvoices = canPayerFilter && llcScopedInvoices.length > matchingInvoices.length;

  // Default selection: oldest matching-payer invoice; never a mismatched one.
  const defaultInvoiceId = useMemo(() => {
    const pool = canPayerFilter ? matchingInvoices : llcScopedInvoices;
    return pool[0]?.id || "";
  }, [canPayerFilter, matchingInvoices, llcScopedInvoices]);

  useEffect(() => {
    if (open) {
      setAdvanced(false);
      setSelectedIds([]);
      setShowAllPayers(false);
      setInvoiceId(defaultInvoiceId);
    }
  }, [open, defaultInvoiceId]);

  // Look the invoice up in the full (soft-delete-filtered) pool so it stays
  // resolved even if the current filter view wouldn't include it.
  const invoice = useMemo(() => invoicePool.find(i => i.id === invoiceId) || null, [invoicePool, invoiceId]);
  const invoiceBalance = invoice?.balance || 0;

  // Is the SELECTED invoice a payer mismatch (its payer isn't in the cash pool)?
  const selectedMismatch = !!(
    invoice &&
    invoice.payer_alias_id &&
    cashPayerSet.size > 0 &&
    !cashPayerSet.has(invoice.payer_alias_id)
  );

  // FIFO-sorted held payments (oldest first).
  const sortedPayments = useMemo(
    () => [...cashPool].sort((a, b) => new Date(a.payment_date || a.created_date || 0) - new Date(b.payment_date || b.created_date || 0)),
    [cashPool]
  );

  // FIFO auto-selection: greedily pick held payments until balance is met.
  const fifoSelection = useMemo(() => {
    let remaining = invoiceBalance;
    const selected = [];
    for (const p of sortedPayments) {
      if (remaining <= 0) break;
      selected.push(p);
      remaining -= Math.abs(p.amount || 0);
    }
    return selected;
  }, [sortedPayments, invoiceBalance]);

  const activePayments = advanced
    ? sortedPayments.filter(p => selectedIds.includes(p.id))
    : fifoSelection;

  const selectedTotal = activePayments.reduce((s, p) => s + Math.abs(p.amount || 0), 0);
  // Overage is allowed — the last payment splits and the remainder stays on account.
  const willApply = Math.min(selectedTotal, invoiceBalance);
  const leftoverHeld = Math.max(0, selectedTotal - invoiceBalance);

  const togglePayment = (id) => {
    setSelectedIds(prev => prev.includes(id) ? prev.filter(x => x !== id) : [...prev, id]);
  };

  // Toggling "Show all payers" off while a mismatched invoice is selected would
  // hide the selection — snap back to the safe default instead.
  const toggleShowAllPayers = () => {
    setShowAllPayers(prev => {
      const next = !prev;
      if (!next && selectedMismatch) setInvoiceId(defaultInvoiceId);
      return next;
    });
  };

  const applyMutation = useMutation({
    mutationFn: async () => {
      if (!invoice) throw new Error("Select an invoice to apply to");
      if (activePayments.length === 0) throw new Error("No payments selected");
      if (invoiceBalance <= 0) throw new Error("This invoice has no open balance");

      const user = await resolveCurrentActor(base44);

      // Shared apply math (identical to the auto-apply hook).
      const { totalApplied, newBalance, splitCount } = await applyPaymentsToInvoice({
        base44,
        invoice,
        payments: activePayments,
        user,
        residentId,
      });

      await logBillingAudit({
        resident_id: residentId,
        entity_type: "Payment",
        entity_id: invoice.id,
        action: "payment_applied",
        notes: `Applied $${totalApplied.toFixed(2)} of cash on account to invoice #${invoice.number} (${activePayments.length} payment(s)${splitCount > 0 ? `, ${splitCount} split` : ""})${selectedMismatch ? ` [payer mismatch: ${cashPayerLabel} funds → ${aliasName(invoice.payer_alias_id) || "other payer"} invoice]` : ""}. New balance: $${newBalance.toFixed(2)}.`,
        performed_by: displayActor(user),
      });

      return { totalApplied };
    },
    onSuccess: ({ totalApplied } = {}) => {
      qc.invalidateQueries({ queryKey: ["accounting-invoices"] });
      qc.invalidateQueries({ queryKey: ["accounting-payments"] });
      qc.invalidateQueries({ queryKey: ["collection-cases"] });
      toast({ title: "Payment applied", description: `$${(totalApplied || 0).toFixed(2)} applied to invoice #${invoice?.number}.` });
      onOpenChange(false);
    },
    onError: (err) => toast({ title: "Error", description: err.message, variant: "destructive" }),
  });

  const handleClose = (isOpen) => {
    if (!isOpen) { setAdvanced(false); setSelectedIds([]); setShowAllPayers(false); }
    onOpenChange(isOpen);
  };

  const invoiceOptionLabel = (inv) => {
    const base = `#${inv.number || "—"} · $${(inv.balance || 0).toFixed(2)} due${inv.date ? ` · ${format(parseISO(inv.date), "MMM d, yyyy")}` : ""}`;
    // Label by payer when the pool spans payers OR when showing all payers, so a
    // mismatched target is obvious in the list.
    const showPayer = showAllPayers || cashPayerSet.size !== 1;
    const payer = aliasName(inv.payer_alias_id);
    return showPayer && payer ? `${base} · ${payer}` : base;
  };

  return (
    <Dialog open={open} onOpenChange={handleClose}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>Apply Cash on Account</DialogTitle>
        </DialogHeader>

        <div className="space-y-4">
          {/* Target invoice */}
          <div>
            <div className="flex items-center justify-between mb-1.5">
              <p className="text-sm font-medium">Apply to invoice</p>
              {hasOtherPayerInvoices && (
                <label className="flex items-center gap-1.5 text-xs text-muted-foreground cursor-pointer">
                  <input
                    type="checkbox"
                    checked={showAllPayers}
                    onChange={toggleShowAllPayers}
                    className="rounded"
                  />
                  Show all payers
                </label>
              )}
            </div>
            <Select value={invoiceId} onValueChange={setInvoiceId}>
              <SelectTrigger>
                <SelectValue placeholder="Select an open invoice..." />
              </SelectTrigger>
              <SelectContent>
                {visibleInvoices.map(inv => (
                  <SelectItem key={inv.id} value={inv.id}>
                    {invoiceOptionLabel(inv)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {invoice && (
              <p className="text-xs text-muted-foreground mt-1">
                Balance: <span className="font-semibold text-orange-600">${invoiceBalance.toFixed(2)}</span>
              </p>
            )}
            {invoice && isInvoiceOnCollectionsHold(invoice) && (
              <div className="mt-2 flex items-start gap-1 text-xs font-medium text-sky-800 bg-sky-50 border border-sky-200 rounded px-2.5 py-2">
                <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                <span>
                  Transfer pending — an intercompany transfer is in progress for this invoice
                  (expected by {invoice.collections_hold_until}). Confirm the transfer has not already
                  paid it before applying money.
                </span>
              </div>
            )}
            {selectedMismatch && (
              <div className="mt-2 flex items-start gap-1 text-xs font-medium text-amber-700 bg-amber-50 border border-amber-200 rounded px-2.5 py-2">
                <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                <span>
                  Payer mismatch — {cashPayerLabel || "these"} funds on a{" "}
                  {aliasName(invoice?.payer_alias_id) || "different-payer"} invoice. Apply only if
                  you intend to move this payer's money onto this invoice.
                </span>
              </div>
            )}
          </div>

          {visibleInvoices.length === 0 && (
            <p className="text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded px-3 py-2">
              {canPayerFilter && !showAllPayers && hasOtherPayerInvoices
                ? "No open invoices for this payer. Turn on “Show all payers” to apply to another payer's invoice."
                : "No open invoices to apply to."}
            </p>
          )}

          {/* Mode toggle */}
          <div className="flex items-center justify-between">
            <p className="text-sm font-medium">
              {advanced ? "Select payments to apply" : "Auto-selected (FIFO — oldest first)"}
            </p>
            <button
              onClick={() => { setAdvanced(v => !v); setSelectedIds(fifoSelection.map(p => p.id)); }}
              className="text-xs text-primary flex items-center gap-1 hover:underline"
            >
              {advanced ? <><ChevronUp className="w-3 h-3" />Simple</> : <><ChevronDown className="w-3 h-3" />Advanced</>}
            </button>
          </div>

          {/* Held payments list */}
          <div className="border rounded-md divide-y max-h-60 overflow-y-auto">
            {sortedPayments.length === 0 && (
              <div className="px-3 py-4 text-sm text-muted-foreground text-center">No cash on account.</div>
            )}
            {sortedPayments.map(payment => {
              const amount = Math.abs(payment.amount || 0);
              const isActive = activePayments.some(p => p.id === payment.id);
              return (
                <div
                  key={payment.id}
                  onClick={() => advanced && togglePayment(payment.id)}
                  className={`flex items-center justify-between px-3 py-2.5 text-sm transition-colors
                    ${advanced ? "cursor-pointer hover:bg-muted/40" : ""}
                    ${isActive ? "bg-emerald-50" : ""}
                  `}
                >
                  <div className="flex items-center gap-2">
                    {advanced && (
                      <input
                        type="checkbox"
                        checked={isActive}
                        onChange={() => togglePayment(payment.id)}
                        onClick={e => e.stopPropagation()}
                        className="rounded"
                      />
                    )}
                    {!advanced && (
                      <span className={`w-2 h-2 rounded-full ${isActive ? "bg-emerald-500" : "bg-muted"}`} />
                    )}
                    <div>
                      <p className="font-medium">
                        {payment.method ? payment.method.replace(/_/g, " ") : "Payment"}
                        {payment.reference_number ? ` · #${payment.reference_number}` : ""}
                      </p>
                      <p className="text-xs text-muted-foreground">
                        {payment.payment_date ? format(parseISO(payment.payment_date), "MMM d, yyyy") : "—"}
                        {aliasName(payment.payer_alias_id) ? ` · ${aliasName(payment.payer_alias_id)}` : ""}
                      </p>
                    </div>
                  </div>
                  <span className={`font-semibold ${isActive ? "text-emerald-700" : "text-muted-foreground"}`}>
                    ${amount.toFixed(2)}
                  </span>
                </div>
              );
            })}
          </div>

          {/* Summary */}
          <div className="flex justify-between items-center px-3 py-2 rounded-md text-sm font-medium border bg-emerald-50 border-emerald-200 text-emerald-700">
            <span>Will apply</span>
            <span>${willApply.toFixed(2)}</span>
          </div>
          {leftoverHeld > 0.005 && (
            <p className="text-xs text-muted-foreground">
              ${leftoverHeld.toFixed(2)} will remain as cash on account (the last payment is split).
            </p>
          )}
          {willApply > 0 && invoice && (
            <p className="text-xs text-muted-foreground">
              New invoice balance after applying: <span className="font-medium">${Math.max(0, invoiceBalance - willApply).toFixed(2)}</span>
            </p>
          )}
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button
            onClick={() => applyMutation.mutate()}
            disabled={!invoice || activePayments.length === 0 || invoiceBalance <= 0 || applyMutation.isPending}
            className={selectedMismatch ? "bg-amber-600 hover:bg-amber-700 text-white" : "bg-emerald-600 hover:bg-emerald-700 text-white"}
          >
            {applyMutation.isPending
              ? <><Loader2 className="w-3.5 h-3.5 mr-1.5 animate-spin" />Applying...</>
              : selectedMismatch ? `Apply $${willApply.toFixed(2)} (mismatch)` : `Apply $${willApply.toFixed(2)} Payment`}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
