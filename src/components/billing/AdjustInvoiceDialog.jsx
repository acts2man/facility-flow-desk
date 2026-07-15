import React, { useState, useEffect } from "react";
import { base44 } from "@/api/base44Client";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { useToast } from "@/components/ui/use-toast";
import { logBillingAudit, displayActor, resolveCurrentActor } from "@/lib/billingAudit";
import { recomputeInvoiceBalance } from "@/lib/invoiceBalance";
import { Loader2 } from "lucide-react";

/**
 * AdjustInvoiceDialog
 * Directly reduces invoice balance. Does NOT create a separate credit memo document.
 * Logs as "Adjustment" in billing activity. Source of truth: invoice.balance.
 */
export default function AdjustInvoiceDialog({ open, onOpenChange, invoice, residentId }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [amount, setAmount] = useState("");
  const [notes, setNotes] = useState("");

  useEffect(() => {
    if (open) {
      setAmount("");
      setNotes("");
    }
  }, [open]);

  const adjustMutation = useMutation({
    mutationFn: async () => {
      const adj = parseFloat(amount);
      if (isNaN(adj) || adj <= 0) throw new Error("Enter a valid adjustment amount");

      const user = await resolveCurrentActor(base44);
      // A direct adjustment is an applied credit — it bumps credits_applied and
      // the balance is recomputed canonically from scratch (never delta-patched),
      // so it can never strand a prior payment or credit.
      const newCreditsApplied = (invoice?.credits_applied || 0) + adj;
      const { balance: newBalance, status: newStatus } = recomputeInvoiceBalance({
        ...invoice,
        credits_applied: newCreditsApplied,
      });

      await base44.entities.AccountingInvoice.update(invoice.id, {
        balance: newBalance,
        credits_applied: newCreditsApplied,
        status: newStatus,
      });

      await logBillingAudit({
        resident_id: residentId,
        entity_type: "Invoice",
        entity_id: invoice.id,
        action: "adjustment",
        notes: `Direct adjustment of $${adj.toFixed(2)} on invoice #${invoice.number}${notes ? ` — ${notes}` : ""}`,
        performed_by: displayActor(user),
      });
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["accounting-invoices"] });
      toast({ title: "Invoice adjusted" });
      onOpenChange(false);
    },
    onError: (err) => toast({ title: "Error", description: err.message, variant: "destructive" }),
  });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Adjust Invoice</DialogTitle>
        </DialogHeader>
        <div className="space-y-4">
          <p className="text-sm text-muted-foreground">
            Invoice #{invoice?.number} · Balance: ${(invoice?.balance || 0).toFixed(2)}
          </p>
          <div className="p-3 bg-blue-50 border border-blue-200 rounded-md text-xs text-blue-700">
            This directly reduces the invoice balance. No separate document is created. Logged as an adjustment in billing activity.
          </div>
          <div>
            <Label>Adjustment Amount *</Label>
            <div className="flex items-center gap-2 mt-2">
              <span className="text-sm">$</span>
              <input
                type="number"
                step="0.01"
                min="0"
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
                placeholder="0.00"
                className="flex h-9 w-full rounded-md border border-input bg-transparent px-3 py-1 text-sm shadow-sm placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
              />
            </div>
            {amount && (
              <p className="text-xs mt-1">
                {parseFloat(amount) > (invoice?.balance || 0)
                  ? <span className="text-amber-600">⚠ Exceeds balance — will zero out</span>
                  : <span className="text-emerald-600">✓ Valid</span>}
              </p>
            )}
          </div>
          <div>
            <Label>Notes (optional)</Label>
            <input
              type="text"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="Reason for adjustment..."
              className="mt-2 flex h-9 w-full rounded-md border border-input bg-transparent px-3 py-1 text-sm shadow-sm placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
            />
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button onClick={() => adjustMutation.mutate()} disabled={!amount || adjustMutation.isPending}>
            {adjustMutation.isPending ? <><Loader2 className="w-3.5 h-3.5 mr-1.5 animate-spin" />Processing...</> : "Apply Adjustment"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}