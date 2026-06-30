import React, { useState, useEffect } from "react";
import { base44 } from "@/api/base44Client";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/components/ui/use-toast";
import { logBillingAudit, displayActor, resolveCurrentActor } from "@/lib/billingAudit";
import { syncCollectionBalanceFromInvoices } from "@/lib/syncCollectionBalanceFromInvoices";
import { Loader2, Pencil, AlertCircle } from "lucide-react";

// Method options mirror PostPaymentDialog so the editable set matches what can
// be posted.
const METHOD_OPTIONS = [
  { value: "check", label: "Check" },
  { value: "ach", label: "ACH / Bank Transfer" },
  { value: "wire", label: "Wire Transfer" },
  { value: "credit_card", label: "Credit Card" },
  { value: "cash", label: "Cash" },
  { value: "cash_check_undeposited", label: "Cash/Check — Undeposited" },
  { value: "other", label: "Other" },
];

const AMOUNT_EPS = 0.005; // cent tolerance for "did the amount change?"

/**
 * EditPaymentDialog — payment editing.
 *
 *  - Non-amount fields (payment_date, reference_number, method, notes) are edited
 *    with a plain AccountingPayment.update() — they touch no balance.
 *  - AMOUNT is money-touching (Slice 2, sub-slice 1). It is NEVER raw-updated;
 *    it is routed through the atomic edit_payment_amount RPC, which voids the old
 *    row, reposts a new one, and recomputes the invoice balance FROM SUM inside
 *    one transaction. After a successful amount edit the caller re-syncs
 *    CollectionCase balances (the same non-atomic pattern every posting path uses).
 *
 * Amount editing is only available for a payment APPLIED to an invoice and NOT
 * matched to a reconciled bank deposit; the RPC enforces both and its refusal
 * message is surfaced as a toast.
 *
 * Props:
 *   open, onOpenChange
 *   payment    — the AccountingPayment row being edited (required)
 *   residentId — for the audit log + collections re-sync
 */
export default function EditPaymentDialog({ open, onOpenChange, payment, residentId }) {
  const qc = useQueryClient();
  const { toast } = useToast();

  const [amount, setAmount] = useState("");
  const [paymentDate, setPaymentDate] = useState("");
  const [referenceNumber, setReferenceNumber] = useState("");
  const [method, setMethod] = useState("");
  const [notes, setNotes] = useState("");
  const [amountReason, setAmountReason] = useState("");

  // Held cash-on-account (no invoice) can't have its amount edited in this
  // sub-slice — the RPC refuses it, so disable the field up front.
  const amountEditable = !!payment?.invoice_id;
  const originalAmount = payment?.amount ?? 0;
  const parsedAmount = parseFloat(amount);
  const amountChanged =
    amountEditable &&
    !isNaN(parsedAmount) &&
    Math.abs(parsedAmount - (originalAmount || 0)) > AMOUNT_EPS;

  // Reset the form to the payment's current values each time it opens.
  useEffect(() => {
    if (open && payment) {
      setAmount(payment.amount != null ? String(payment.amount) : "");
      setPaymentDate(payment.payment_date || "");
      setReferenceNumber(payment.reference_number || "");
      setMethod(payment.method || "");
      setNotes(payment.notes || "");
      setAmountReason("");
    }
  }, [open, payment]);

  const editMutation = useMutation({
    mutationFn: async () => {
      if (!method) throw new Error("Please select a payment method");
      if (!paymentDate) throw new Error("Payment date is required");
      if (amountChanged && (isNaN(parsedAmount) || parsedAmount <= 0)) {
        throw new Error("Amount must be greater than $0");
      }

      const user = await resolveCurrentActor(base44);

      const nonAmountChanged =
        (payment.payment_date || "") !== paymentDate ||
        (payment.reference_number || "") !== (referenceNumber || "") ||
        (payment.method || "") !== method ||
        (payment.notes || "") !== (notes || "");

      // 1. Non-amount fields → plain update of the four safe fields. When the
      //    amount is ALSO changing, do this FIRST so the RPC copies the fresh
      //    method/reference/date/notes into the new (reposted) row before it
      //    voids the old one.
      if (nonAmountChanged) {
        await base44.entities.AccountingPayment.update(payment.id, {
          payment_date: paymentDate,
          reference_number: referenceNumber || null,
          method,
          notes: notes || null,
        });
      }

      // 2. Amount change → atomic VOID + REPOST via the server RPC. Never a raw
      //    update. Business refusals come back as { ok:false, error } inside data.
      if (amountChanged) {
        const res = await base44.functions.invoke("editPaymentAmount", {
          payment_id: payment.id,
          new_amount: parsedAmount,
          reason: amountReason || null,
        });
        if (!res?.data?.ok) {
          throw new Error(res?.data?.error || "Amount edit failed.");
        }

        await logBillingAudit({
          resident_id: residentId,
          entity_type: "Payment",
          entity_id: res.data.payment_id,
          action: "payment_amount_edited",
          notes: `Payment amount edited $${Number(res.data.old_amount).toFixed(2)} → $${Number(res.data.new_amount).toFixed(2)} on invoice #${res.data.invoice_number}. New balance: $${Number(res.data.new_balance).toFixed(2)} (${res.data.new_status}).${amountReason ? ` Reason: ${amountReason}` : ""}`,
          performed_by: displayActor(user),
        });

        // Re-sync CollectionCase.balance_due from the now-correct invoice
        // balances. Wrapped — a sync failure never undoes the committed edit.
        try {
          await syncCollectionBalanceFromInvoices(residentId);
        } catch (syncErr) {
          console.warn("[EditPaymentDialog] collection balance sync failed:", syncErr?.message);
        }
        return { amountChanged: true };
      }

      // 3. Non-amount-only edit → audit the field changes (display-only).
      if (nonAmountChanged) {
        const changes = {};
        if ((payment.payment_date || "") !== paymentDate) changes.payment_date = { before: payment.payment_date || null, after: paymentDate };
        if ((payment.reference_number || "") !== (referenceNumber || "")) changes.reference_number = { before: payment.reference_number || null, after: referenceNumber || null };
        if ((payment.method || "") !== method) changes.method = { before: payment.method || null, after: method };
        if ((payment.notes || "") !== (notes || "")) changes.notes = { before: payment.notes || null, after: notes || null };

        await logBillingAudit({
          resident_id: residentId,
          entity_type: "Payment",
          entity_id: payment.id,
          action: "payment_edited",
          notes: `Payment of $${(payment.amount || 0).toFixed(2)} edited (non-amount fields).`,
          field_changes: Object.keys(changes).length ? changes : undefined,
          performed_by: displayActor(user),
        });
      }
      return { amountChanged: false };
    },
    onSuccess: ({ amountChanged: didAmount } = {}) => {
      qc.invalidateQueries({ queryKey: ["accounting-payments"] });
      if (didAmount) {
        qc.invalidateQueries({ queryKey: ["accounting-invoices"] });
        qc.invalidateQueries({ queryKey: ["collection-cases"] });
      }
      toast({ title: didAmount ? "Payment amount updated" : "Payment updated" });
      onOpenChange(false);
    },
    onError: (err) => toast({ title: "Error updating payment", description: err.message, variant: "destructive" }),
  });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Pencil className="w-4 h-4 text-emerald-600" />
            Edit Payment
          </DialogTitle>
        </DialogHeader>

        <div className="space-y-4">
          {/* Amount */}
          <div>
            <Label>Payment Amount *</Label>
            <div className="flex items-center gap-2 mt-1.5">
              <span className="text-sm text-muted-foreground">$</span>
              <Input
                type="number"
                step="0.01"
                min="0.01"
                value={amount}
                onChange={e => setAmount(e.target.value)}
                placeholder="0.00"
                disabled={!amountEditable}
                className={`flex-1 ${!amountEditable ? "bg-muted/50 cursor-not-allowed" : ""}`}
              />
            </div>
            {!amountEditable ? (
              <p className="text-xs text-muted-foreground mt-1">
                Amount editing isn’t available for unapplied / cash-on-account payments yet.
              </p>
            ) : amountChanged && (
              <div className="flex gap-2 mt-2 p-2.5 bg-amber-50 border border-amber-200 rounded-md">
                <AlertCircle className="w-3.5 h-3.5 text-amber-600 flex-shrink-0 mt-0.5" />
                <p className="text-xs text-amber-800">
                  Changing the amount voids this payment and reposts it at ${parsedAmount.toFixed(2)} (was ${Number(originalAmount).toFixed(2)}), then recomputes the invoice balance. Bank-matched payments are refused — un-reconcile the deposit first.
                </p>
              </div>
            )}
          </div>

          {/* Reason — only relevant when the amount is actually changing. */}
          {amountChanged && (
            <div>
              <Label>Reason for amount change (optional)</Label>
              <Input
                value={amountReason}
                onChange={e => setAmountReason(e.target.value)}
                placeholder="e.g. keyed wrong amount, partial NSF..."
                className="mt-1.5"
              />
            </div>
          )}

          {/* Payment Date */}
          <div>
            <Label>Payment Date *</Label>
            <Input
              type="date"
              value={paymentDate}
              onChange={e => setPaymentDate(e.target.value)}
              className="mt-1.5"
            />
          </div>

          {/* Method */}
          <div>
            <Label>Payment Method *</Label>
            <Select value={method} onValueChange={setMethod}>
              <SelectTrigger className="mt-1.5">
                <SelectValue placeholder="Select method..." />
              </SelectTrigger>
              <SelectContent>
                {METHOD_OPTIONS.map(m => (
                  <SelectItem key={m.value} value={m.value}>{m.label}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          {/* Reference Number */}
          <div>
            <Label>Reference / Check Number</Label>
            <Input
              value={referenceNumber}
              onChange={e => setReferenceNumber(e.target.value)}
              placeholder="e.g. Check #1042, ACH trace 123456..."
              className="mt-1.5"
            />
          </div>

          {/* Notes */}
          <div>
            <Label>Notes</Label>
            <Textarea
              value={notes}
              onChange={e => setNotes(e.target.value)}
              placeholder="Optional notes..."
              className="mt-1.5 h-20"
            />
          </div>
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button
            onClick={() => editMutation.mutate()}
            disabled={!paymentDate || !method || editMutation.isPending}
            className="bg-emerald-600 hover:bg-emerald-700 text-white"
          >
            {editMutation.isPending
              ? <><Loader2 className="w-3.5 h-3.5 mr-1.5 animate-spin" />Saving...</>
              : "Save Changes"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
