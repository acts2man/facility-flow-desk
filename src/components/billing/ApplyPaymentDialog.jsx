import React, { useState, useMemo, useEffect } from "react";
import { base44 } from "@/api/base44Client";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useToast } from "@/components/ui/use-toast";
import { format, parseISO } from "date-fns";
import { logBillingAudit, displayActor, resolveCurrentActor } from "@/lib/billingAudit";
import { deriveInvoiceStatus } from "@/lib/invoiceStatus";
import { Loader2, ChevronDown, ChevronUp } from "lucide-react";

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

  // Default the target invoice to the oldest open invoice.
  const sortedInvoices = useMemo(
    () => [...openInvoices].sort((a, b) => new Date(a.date) - new Date(b.date)),
    [openInvoices]
  );
  useEffect(() => {
    if (open) {
      setAdvanced(false);
      setSelectedIds([]);
      setInvoiceId(sortedInvoices[0]?.id || "");
    }
  }, [open, sortedInvoices]);

  const invoice = useMemo(() => openInvoices.find(i => i.id === invoiceId) || null, [openInvoices, invoiceId]);
  const invoiceBalance = invoice?.balance || 0;

  // FIFO-sorted held payments (oldest first).
  const sortedPayments = useMemo(
    () => [...heldPayments].sort((a, b) => new Date(a.payment_date || a.created_date || 0) - new Date(b.payment_date || b.created_date || 0)),
    [heldPayments]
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

  const applyMutation = useMutation({
    mutationFn: async () => {
      if (!invoice) throw new Error("Select an invoice to apply to");
      if (activePayments.length === 0) throw new Error("No payments selected");
      if (invoiceBalance <= 0) throw new Error("This invoice has no open balance");

      const user = await resolveCurrentActor(base44);
      let remainingBalance = invoiceBalance;
      let totalApplied = 0;
      let splitCount = 0;

      for (const payment of activePayments) {
        if (remainingBalance <= 0) break;
        const amt = Math.abs(payment.amount || 0);

        if (amt <= remainingBalance) {
          // Fully applied — link to the invoice and stamp invoice attribution.
          await base44.entities.AccountingPayment.update(payment.id, {
            invoice_id: invoice.id,
            facility_id: invoice.facility_id,
            llc_id: invoice.llc_id,
            customer_id: invoice.customer_id,
            payer_alias_id: invoice.payer_alias_id || payment.payer_alias_id,
            notes: `${payment.notes ? `${payment.notes} ` : ""}Applied to invoice #${invoice.number}.`,
          });
          totalApplied += amt;
          remainingBalance -= amt;
        } else {
          // Partially applied — split: shrink this row to the applied portion,
          // and create a new held payment for the leftover.
          const appliedPortion = remainingBalance;
          const leftoverPortion = amt - appliedPortion;

          await base44.entities.AccountingPayment.update(payment.id, {
            invoice_id: invoice.id,
            facility_id: invoice.facility_id,
            llc_id: invoice.llc_id,
            customer_id: invoice.customer_id,
            payer_alias_id: invoice.payer_alias_id || payment.payer_alias_id,
            amount: appliedPortion,
            notes: `Split from cash on account — applied $${appliedPortion.toFixed(2)} to invoice #${invoice.number}.`,
          });

          await base44.entities.AccountingPayment.create({
            invoice_id: null,
            status: "completed",
            resident_id: payment.resident_id || residentId,
            amount: leftoverPortion,
            payment_date: payment.payment_date,
            method: payment.method,
            reference_number: payment.reference_number || undefined,
            notes: `Remainder from split payment — $${leftoverPortion.toFixed(2)} held as cash on account.`,
            posted_by_email: user?.email,
            customer_id: payment.customer_id,
            payer_alias_id: payment.payer_alias_id,
            // Keep the held remainder attributed so it stays visible in
            // facility-filtered statements / LLC-scoped reports.
            llc_id: payment.llc_id,
            facility_id: payment.facility_id,
          });

          totalApplied += appliedPortion;
          remainingBalance = 0;
          splitCount++;
        }
      }

      // Update the target invoice with PAYMENT math (not credits_applied).
      const newBalance = Math.max(0, invoiceBalance - totalApplied);
      const newStatus = deriveInvoiceStatus(newBalance, "payment", null, invoice.status);
      await base44.entities.AccountingInvoice.update(invoice.id, {
        amount_paid: (invoice.amount_paid || 0) + totalApplied,
        balance: newBalance,
        status: newStatus,
      });

      await logBillingAudit({
        resident_id: residentId,
        entity_type: "Payment",
        entity_id: invoice.id,
        action: "payment_applied",
        notes: `Applied $${totalApplied.toFixed(2)} of cash on account to invoice #${invoice.number} (${activePayments.length} payment(s)${splitCount > 0 ? `, ${splitCount} split` : ""}). New balance: $${newBalance.toFixed(2)}.`,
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
    if (!isOpen) { setAdvanced(false); setSelectedIds([]); }
    onOpenChange(isOpen);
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
            <p className="text-sm font-medium mb-1.5">Apply to invoice</p>
            <Select value={invoiceId} onValueChange={setInvoiceId}>
              <SelectTrigger>
                <SelectValue placeholder="Select an open invoice..." />
              </SelectTrigger>
              <SelectContent>
                {sortedInvoices.map(inv => (
                  <SelectItem key={inv.id} value={inv.id}>
                    #{inv.number || "—"} · ${(inv.balance || 0).toFixed(2)} due{inv.date ? ` · ${format(parseISO(inv.date), "MMM d, yyyy")}` : ""}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {invoice && (
              <p className="text-xs text-muted-foreground mt-1">
                Balance: <span className="font-semibold text-orange-600">${invoiceBalance.toFixed(2)}</span>
              </p>
            )}
          </div>

          {sortedInvoices.length === 0 && (
            <p className="text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded px-3 py-2">
              No open invoices to apply to.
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
            className="bg-emerald-600 hover:bg-emerald-700 text-white"
          >
            {applyMutation.isPending
              ? <><Loader2 className="w-3.5 h-3.5 mr-1.5 animate-spin" />Applying...</>
              : `Apply $${willApply.toFixed(2)} Payment`}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
