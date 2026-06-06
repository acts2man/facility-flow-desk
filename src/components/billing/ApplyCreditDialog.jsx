import React, { useState, useMemo } from "react";
import { base44 } from "@/api/base44Client";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { useToast } from "@/components/ui/use-toast";
import { format, parseISO } from "date-fns";
import { logBillingAudit, displayActor, resolveCurrentActor } from "@/lib/billingAudit";
import { deriveInvoiceStatus } from "@/lib/invoiceStatus";
import { Loader2, ChevronDown, ChevronUp } from "lucide-react";

export default function ApplyCreditDialog({ open, onOpenChange, invoice, unappliedCredits, residentId }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [advanced, setAdvanced] = useState(false);
  const [selectedIds, setSelectedIds] = useState([]);

  const invoiceBalance = invoice?.balance || 0;

  // FIFO-sorted credits (oldest first)
  const sortedCredits = useMemo(() =>
    [...unappliedCredits].sort((a, b) => new Date(a.date) - new Date(b.date)),
    [unappliedCredits]
  );

  // FIFO auto-selection: greedily pick credits until balance is met
  const fifoSelection = useMemo(() => {
    let remaining = invoiceBalance;
    const selected = [];
    for (const c of sortedCredits) {
      if (remaining <= 0) break;
      selected.push(c);
      remaining -= Math.abs(c.total || 0);
    }
    return selected;
  }, [sortedCredits, invoiceBalance]);

  // Active credits = fifo or manual selection
  const activeCredits = advanced
    ? sortedCredits.filter(c => selectedIds.includes(c.id))
    : fifoSelection;

  const totalApplying = activeCredits.reduce((s, c) => s + Math.abs(c.total || 0), 0);
  const exceedsBalance = totalApplying > invoiceBalance;

  const toggleCredit = (id) => {
    setSelectedIds(prev =>
      prev.includes(id) ? prev.filter(x => x !== id) : [...prev, id]
    );
  };

  const applyMutation = useMutation({
    mutationFn: async () => {
      if (activeCredits.length === 0) throw new Error("No credits selected");
      if (exceedsBalance) throw new Error(`Total credit ($${totalApplying.toFixed(2)}) exceeds invoice balance ($${invoiceBalance.toFixed(2)})`);

      const user = await resolveCurrentActor(base44);
      let remainingBalance = invoiceBalance;
      let totalActuallyApplied = 0;
      let splitCount = 0;

      for (const credit of activeCredits) {
        if (remainingBalance <= 0) break;
        const creditAmount = Math.abs(credit.total || 0);

        if (creditAmount <= remainingBalance) {
          // Fully consumed — mark as applied, no split needed
          await base44.entities.AccountingInvoice.update(credit.id, {
            applied_to_invoice_id: invoice.id,
          });
          totalActuallyApplied += creditAmount;
          remainingBalance -= creditAmount;
        } else {
          // Partially consumed — split required
          const appliedPortion = remainingBalance;
          const leftoverPortion = creditAmount - appliedPortion;

          // Shrink original credit to applied portion only
          await base44.entities.AccountingInvoice.update(credit.id, {
            applied_to_invoice_id: invoice.id,
            total: -appliedPortion,
            subtotal: -appliedPortion,
            balance: -appliedPortion,
            notes: `Split from credit memo — applied $${appliedPortion.toFixed(2)} to invoice #${invoice.number}`,
          });

          // Create new unapplied credit for the remainder
          await base44.entities.AccountingInvoice.create({
            llc_id: credit.llc_id,
            facility_id: credit.facility_id,
            customer_id: credit.customer_id,
            resident_id: credit.resident_id,
            billing_profile_id: credit.billing_profile_id,
            payer_alias_id: credit.payer_alias_id,
            date: credit.date,
            total: -leftoverPortion,
            subtotal: -leftoverPortion,
            balance: -leftoverPortion,
            status: "credit_memo",
            invoice_type: "credit_memo",
            credit_reason: credit.credit_reason,
            delivery_status: "not_sent",
            applied_to_invoice_id: null,
            notes: `Remainder from split credit memo #${credit.number} — $${leftoverPortion.toFixed(2)} unapplied`,
            created_by_email: user?.email,
          });

          totalActuallyApplied += appliedPortion;
          remainingBalance = 0;
          splitCount++;
        }
      }

      // Reduce invoice balance
      const newCreditsApplied = (invoice.credits_applied || 0) + totalActuallyApplied;
      const newBalance = Math.max(0, invoiceBalance - totalActuallyApplied);
      const newStatus = deriveInvoiceStatus(newBalance, "credit_memo", null, invoice.status);
      await base44.entities.AccountingInvoice.update(invoice.id, {
        balance: newBalance,
        credits_applied: newCreditsApplied,
        status: newStatus,
      });

      await logBillingAudit({
        resident_id: residentId,
        entity_type: "Invoice",
        entity_id: invoice.id,
        action: "credit_applied",
        notes: `Applied $${totalActuallyApplied.toFixed(2)} credit to invoice #${invoice.number} (${activeCredits.length} memo(s)${splitCount > 0 ? `, ${splitCount} split` : ""})`,
        performed_by: displayActor(user),
      });
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["accounting-invoices"] });
      toast({ title: "Credit applied", description: `$${totalApplying.toFixed(2)} applied to invoice #${invoice?.number}` });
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
          <DialogTitle>Apply Available Credit</DialogTitle>
        </DialogHeader>

        <div className="space-y-4">
          <div className="text-sm text-muted-foreground">
            Invoice <span className="font-medium text-foreground">#{invoice?.number}</span>
            {" · "}Balance: <span className="font-semibold text-orange-600">${invoiceBalance.toFixed(2)}</span>
          </div>

          {/* Mode toggle */}
          <div className="flex items-center justify-between">
            <p className="text-sm font-medium">
              {advanced ? "Select credits to apply" : "Auto-selected (FIFO — oldest first)"}
            </p>
            <button
              onClick={() => { setAdvanced(v => !v); setSelectedIds(fifoSelection.map(c => c.id)); }}
              className="text-xs text-primary flex items-center gap-1 hover:underline"
            >
              {advanced ? <><ChevronUp className="w-3 h-3" />Simple</> : <><ChevronDown className="w-3 h-3" />Advanced</>}
            </button>
          </div>

          {/* Credit list */}
          <div className="border rounded-md divide-y max-h-60 overflow-y-auto">
            {sortedCredits.map(credit => {
              const amount = Math.abs(credit.total || 0);
              const isActive = activeCredits.some(c => c.id === credit.id);
              return (
                <div
                  key={credit.id}
                  onClick={() => advanced && toggleCredit(credit.id)}
                  className={`flex items-center justify-between px-3 py-2.5 text-sm transition-colors
                    ${advanced ? "cursor-pointer hover:bg-muted/40" : ""}
                    ${isActive ? "bg-purple-50" : ""}
                  `}
                >
                  <div className="flex items-center gap-2">
                    {advanced && (
                      <input
                        type="checkbox"
                        checked={isActive}
                        onChange={() => toggleCredit(credit.id)}
                        onClick={e => e.stopPropagation()}
                        className="rounded"
                      />
                    )}
                    {!advanced && (
                      <span className={`w-2 h-2 rounded-full ${isActive ? "bg-purple-500" : "bg-muted"}`} />
                    )}
                    <div>
                      <p className="font-medium">{credit.number}</p>
                      <p className="text-xs text-muted-foreground">
                        {credit.date ? format(parseISO(credit.date), "MMM d, yyyy") : "—"}
                        {credit.credit_reason && ` · ${credit.credit_reason.replace(/_/g, " ")}`}
                      </p>
                    </div>
                  </div>
                  <span className={`font-semibold ${isActive ? "text-purple-700" : "text-muted-foreground"}`}>
                    ${amount.toFixed(2)}
                  </span>
                </div>
              );
            })}
          </div>

          {/* Summary */}
          <div className={`flex justify-between items-center px-3 py-2 rounded-md text-sm font-medium border
            ${exceedsBalance ? "bg-red-50 border-red-200 text-red-700" : "bg-purple-50 border-purple-200 text-purple-700"}`}>
            <span>Total applying</span>
            <span>${totalApplying.toFixed(2)}</span>
          </div>
          {exceedsBalance && (
            <p className="text-xs text-red-600">⚠ Exceeds invoice balance. Deselect some credits or use FIFO mode.</p>
          )}
          {!exceedsBalance && totalApplying > 0 && (
            <p className="text-xs text-muted-foreground">
              New invoice balance after applying: <span className="font-medium">${Math.max(0, invoiceBalance - totalApplying).toFixed(2)}</span>
            </p>
          )}
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button
            onClick={() => applyMutation.mutate()}
            disabled={activeCredits.length === 0 || exceedsBalance || applyMutation.isPending}
            className="bg-purple-600 hover:bg-purple-700 text-white"
          >
            {applyMutation.isPending
              ? <><Loader2 className="w-3.5 h-3.5 mr-1.5 animate-spin" />Applying...</>
              : `Apply $${totalApplying.toFixed(2)} Credit`}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}