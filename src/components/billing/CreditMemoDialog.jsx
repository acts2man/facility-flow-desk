import React, { useState, useEffect } from "react";
import { base44 } from "@/api/base44Client";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useToast } from "@/components/ui/use-toast";
import { format } from "date-fns";
import { logBillingAudit, displayActor, resolveCurrentActor } from "@/lib/billingAudit";
import { deriveInvoiceStatus } from "@/lib/invoiceStatus";
import { Loader2 } from "lucide-react";

// Bad debt is handled as a dedicated write_off invoice_type (NOT a credit memo)
const CREDIT_REASONS = [
  { value: "billing_adjustment", label: "Billing Adjustment" },
  { value: "courtesy_credit", label: "Courtesy Credit" },
  { value: "overpayment", label: "Overpayment" },
  { value: "other", label: "Other" },
];

export default function CreditMemoDialog({ open, onOpenChange, invoice, residentId, initialMode = "credit_memo" }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [reason, setReason] = useState("");
  const [amount, setAmount] = useState((invoice?.balance || 0).toString());
  const [mode, setMode] = useState(initialMode);
  // applyToInvoice: when true (default), credit is immediately applied to the invoice
  const [applyToInvoice, setApplyToInvoice] = useState(true);

  useEffect(() => {
    if (open) {
      setMode(initialMode);
      setReason("");
      setApplyToInvoice(true);
      setAmount((invoice?.balance || 0).toString());
    }
  }, [open, invoice?.balance, initialMode]);

  const isWriteOff = mode === "write_off";

  const createMutation = useMutation({
    mutationFn: async () => {
      if (!isWriteOff && !reason) throw new Error("Please select a reason");
      if (!amount) throw new Error("Please enter an amount");

      const creditAmount = parseFloat(amount);
      if (isNaN(creditAmount) || creditAmount <= 0) throw new Error("Amount must be greater than 0");

      const invoiceBalance = invoice?.balance || 0;
      if (applyToInvoice && creditAmount > invoiceBalance) {
        throw new Error(`Amount ($${creditAmount.toFixed(2)}) exceeds invoice balance ($${invoiceBalance.toFixed(2)}). Reduce the amount or uncheck "Apply to invoice".`);
      }
      if (isWriteOff && creditAmount > invoiceBalance) {
        throw new Error(`Write-off amount ($${creditAmount.toFixed(2)}) exceeds invoice balance ($${invoiceBalance.toFixed(2)}).`);
      }

      const user = await resolveCurrentActor(base44);

      // Claim invoice number — credit memos inherit context from the source invoice.
      // Do NOT pass billing_profile_id: credit memos must never be blocked by profile date validation.
      // facility_id, llc_id, and payer_alias_id are derived from the source invoice (historical integrity).
      const draftResp = await base44.functions.invoke("claimInvoiceNumber", {
        facility_id: invoice.facility_id,
        customer_id: invoice.customer_id,
        date: format(new Date(), "yyyy-MM-dd"),
        resident_id: residentId,
        payer_alias_id: invoice.payer_alias_id,
        // billing_profile_id intentionally omitted — no date-range validation for credit memos
      });

      const draftId = draftResp.data?.id || draftResp.id;
      const correctPayerAliasId = invoice.payer_alias_id;

      if (isWriteOff) {
        // Write-Off (Bad Debt): dedicated invoice_type = "write_off"
        await base44.entities.AccountingInvoice.update(draftId, {
          total: -creditAmount,
          subtotal: -creditAmount,
          balance: -creditAmount,
          status: "write_off",
          invoice_type: "write_off",
          credit_reason: "bad_debt_write_off",
          payer_alias_id: correctPayerAliasId,
          delivery_status: "not_sent",
          scheduled_send_at: null,
          notes: `Bad debt write-off for invoice #${invoice.number}`,
          created_by_email: user?.email,
        });

        // Update original invoice balance
        const newBalance = Math.max(0, (invoice.balance || 0) - creditAmount);
        const newStatus = deriveInvoiceStatus(newBalance, "write_off", null, invoice.status);
        await base44.entities.AccountingInvoice.update(invoice.id, { balance: newBalance, status: newStatus });

        // Close any associated collection cases
        const cases = await base44.entities.CollectionCase.filter({ resident_id: residentId, invoice_id: invoice.id });
        for (const c of (cases || [])) {
          await base44.entities.CollectionCase.update(c.id, { status: "closed", balance_due: 0 });
        }

        await logBillingAudit({
          resident_id: residentId,
          entity_type: "Invoice",
          entity_id: draftId,
          action: "write_off",
          notes: `Bad debt write-off of $${creditAmount} against invoice #${invoice.number}`,
          performed_by: displayActor(user),
        });
      } else {
        // Standard credit memo — mark whether applied or unapplied
        await base44.entities.AccountingInvoice.update(draftId, {
          total: -creditAmount,
          subtotal: -creditAmount,
          balance: -creditAmount,
          status: "credit_memo",
          invoice_type: "credit_memo",
          credit_reason: reason,
          payer_alias_id: correctPayerAliasId,
          delivery_status: "not_sent",
          scheduled_send_at: null,
          applied_to_invoice_id: applyToInvoice ? invoice.id : null,
          notes: applyToInvoice
            ? `Credit memo applied to invoice #${invoice.number}`
            : `Unapplied credit memo (${CREDIT_REASONS.find(r => r.value === reason)?.label})`,
          created_by_email: user?.email,
        });

        if (applyToInvoice) {
          // Immediately reduce invoice balance
          const newCreditsApplied = (invoice.credits_applied || 0) + creditAmount;
          const newBalance = Math.max(0, (invoice.balance || 0) - creditAmount);
          const newStatus = deriveInvoiceStatus(newBalance, "credit_memo", reason, invoice.status);
          await base44.entities.AccountingInvoice.update(invoice.id, {
            balance: newBalance,
            credits_applied: newCreditsApplied,
            status: newStatus,
          });
        }

        await logBillingAudit({
          resident_id: residentId,
          entity_type: "Invoice",
          entity_id: draftId,
          action: "credit_memo",
          notes: `Credit memo (${CREDIT_REASONS.find(r => r.value === reason)?.label}) for $${creditAmount} — ${applyToInvoice ? `applied to invoice #${invoice.number}` : "unapplied"}`,
          performed_by: displayActor(user),
        });
      }
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["accounting-invoices"] });
      qc.invalidateQueries({ queryKey: ["collection-cases"] });
      toast({ title: isWriteOff ? "Write-off recorded" : "Credit memo created" });
      onOpenChange(false);
    },
    onError: (err) => toast({ title: "Error", description: err.message, variant: "destructive" }),
  });

  const handleClose = (isOpen) => {
    if (!isOpen) { setReason(""); setAmount(""); setMode("credit_memo"); }
    onOpenChange(isOpen);
  };

  return (
    <Dialog open={open} onOpenChange={handleClose}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{isWriteOff ? "Bad Debt Write-Off" : "Create Credit Memo"}</DialogTitle>
        </DialogHeader>
        <div className="space-y-4">
          <p className="text-sm text-muted-foreground">
            Invoice #{invoice?.number} · Balance: ${(invoice?.balance || 0).toFixed(2)}
          </p>

          {/* Mode selector */}
          <div className="flex gap-2">
            <button
              onClick={() => setMode("credit_memo")}
              className={`flex-1 px-3 py-2 rounded-md border text-sm font-medium transition-colors ${mode === "credit_memo" ? "bg-purple-50 border-purple-300 text-purple-700" : "border-input text-muted-foreground hover:bg-muted"}`}
            >
              Credit Memo
            </button>
            <button
              onClick={() => { setMode("write_off"); setAmount((invoice?.balance || 0).toString()); }}
              className={`flex-1 px-3 py-2 rounded-md border text-sm font-medium transition-colors ${mode === "write_off" ? "bg-red-50 border-red-300 text-red-700" : "border-input text-muted-foreground hover:bg-muted"}`}
            >
              Bad Debt Write-Off
            </button>
          </div>

          {/* Apply to invoice toggle (credit memo only) */}
          {!isWriteOff && (
            <div className="flex items-center gap-3 p-3 bg-muted/30 rounded-md border">
              <span className="text-sm font-medium flex-1">Apply credit to this invoice?</span>
              <div className="flex gap-2">
                <button
                  onClick={() => setApplyToInvoice(true)}
                  className={`px-3 py-1 rounded text-xs font-medium border transition-colors ${applyToInvoice ? "bg-emerald-50 border-emerald-300 text-emerald-700" : "border-input text-muted-foreground hover:bg-muted"}`}
                >
                  ● Yes (default)
                </button>
                <button
                  onClick={() => setApplyToInvoice(false)}
                  className={`px-3 py-1 rounded text-xs font-medium border transition-colors ${!applyToInvoice ? "bg-amber-50 border-amber-300 text-amber-700" : "border-input text-muted-foreground hover:bg-muted"}`}
                >
                  ○ No (unapplied)
                </button>
              </div>
            </div>
          )}

          {!isWriteOff && !applyToInvoice && (
            <p className="text-xs text-amber-600 bg-amber-50 border border-amber-200 rounded p-2">
              ⚠ This credit will be stored as unapplied and can be applied to an invoice later.
            </p>
          )}

          {isWriteOff ? (
            <div className="p-3 bg-red-50 border border-red-200 rounded-md text-xs text-red-700">
              This will record a <strong>write-off</strong> against this invoice. The outstanding balance will be zeroed and the invoice will be marked as <strong>Write-Off</strong>. This is not a payment.
            </div>
          ) : (
            <div>
              <Label>Credit Reason *</Label>
              <Select value={reason} onValueChange={setReason}>
                <SelectTrigger className="mt-2">
                  <SelectValue placeholder="Select reason..." />
                </SelectTrigger>
                <SelectContent>
                  {CREDIT_REASONS.map(r => (
                    <SelectItem key={r.value} value={r.value}>{r.label}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          )}

          <div>
            <Label>{isWriteOff ? "Write-Off Amount *" : "Credit Amount *"}</Label>
            <div className="flex items-center gap-2 mt-2">
              <span className="text-sm">$</span>
              <input
                type="number"
                step="0.01"
                min="0"
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
                placeholder="0.00"
                className="flex h-9 w-full rounded-md border border-input bg-transparent px-3 py-1 text-sm shadow-sm transition-colors placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50"
              />
            </div>
            {amount && (
              <p className="text-xs text-muted-foreground mt-1">
                {parseFloat(amount) > (invoice?.balance || 0)
                  ? <span className="text-amber-600">⚠ Exceeds balance</span>
                  : <span className="text-emerald-600">✓ Valid</span>}
              </p>
            )}
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button
            onClick={() => createMutation.mutate()}
            disabled={(!isWriteOff && !reason) || createMutation.isPending}
            className={isWriteOff ? "bg-red-600 hover:bg-red-700 text-white" : ""}
          >
            {createMutation.isPending
              ? <><Loader2 className="w-3.5 h-3.5 mr-1.5 animate-spin" />Processing...</>
              : isWriteOff ? "Write Off Debt" : "Create Credit Memo"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}