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
import { Loader2, Pencil } from "lucide-react";

// Method options mirror PostPaymentDialog so the editable set matches what can
// be posted. amount and invoice_id are deliberately NOT editable here — those
// touch invoice balance + reconciliation state and belong to Slice 2.
const METHOD_OPTIONS = [
  { value: "check", label: "Check" },
  { value: "ach", label: "ACH / Bank Transfer" },
  { value: "wire", label: "Wire Transfer" },
  { value: "credit_card", label: "Credit Card" },
  { value: "cash", label: "Cash" },
  { value: "cash_check_undeposited", label: "Cash/Check — Undeposited" },
  { value: "other", label: "Other" },
];

/**
 * EditPaymentDialog — Slice 1, Part A.
 *
 * Edits ONLY the non-amount, non-allocation fields of an AccountingPayment:
 * payment_date, reference_number, method, notes. These touch NO invoice balance
 * and NO reconciliation state, so the save is a plain AccountingPayment.update()
 * of exactly those four fields — no balance math, no deposit handling.
 *
 * Editing amount or re-applying to a different invoice is explicitly OUT of
 * scope here (Slice 2 / the money slice). This dialog is safe on bank-matched
 * payments because it never touches amount.
 *
 * Props:
 *   open, onOpenChange
 *   payment    — the AccountingPayment row being edited (required)
 *   residentId — for the audit log
 */
export default function EditPaymentDialog({ open, onOpenChange, payment, residentId }) {
  const qc = useQueryClient();
  const { toast } = useToast();

  const [paymentDate, setPaymentDate] = useState("");
  const [referenceNumber, setReferenceNumber] = useState("");
  const [method, setMethod] = useState("");
  const [notes, setNotes] = useState("");

  // Reset the form to the payment's current values each time it opens.
  useEffect(() => {
    if (open && payment) {
      setPaymentDate(payment.payment_date || "");
      setReferenceNumber(payment.reference_number || "");
      setMethod(payment.method || "");
      setNotes(payment.notes || "");
    }
  }, [open, payment]);

  const editMutation = useMutation({
    mutationFn: async () => {
      if (!method) throw new Error("Please select a payment method");
      if (!paymentDate) throw new Error("Payment date is required");

      const user = await resolveCurrentActor(base44);

      // Plain update of ONLY the four safe fields. No amount, no invoice_id —
      // those touch no balance and no reconciliation state, so a raw update is
      // correct and sufficient here.
      await base44.entities.AccountingPayment.update(payment.id, {
        payment_date: paymentDate,
        reference_number: referenceNumber || null,
        method,
        notes: notes || null,
      });

      // Record which fields changed for the audit trail (display-only; the
      // update above is the source of truth).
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
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["accounting-payments"] });
      toast({ title: "Payment updated" });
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
          {/* Read-only context: amount + invoice are NOT editable here. */}
          <div className="bg-muted/40 rounded-lg px-4 py-3 text-sm">
            <p className="font-medium">
              ${(payment?.amount || 0).toLocaleString("en-US", { minimumFractionDigits: 2 })}
            </p>
            <p className="text-muted-foreground text-xs mt-0.5">
              Amount and invoice allocation are not editable here.
            </p>
          </div>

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
