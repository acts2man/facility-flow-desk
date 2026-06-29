import React, { useState, useEffect } from "react";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Loader2, Trash2, AlertCircle } from "lucide-react";

/**
 * VoidPaymentDialog — Slice 1, Part B confirmation.
 *
 * Replaces the old window.confirm on the delete button. Captures an OPTIONAL
 * void reason, then hands it to the parent's void mutation (which performs the
 * soft-delete flip + the identical balance reversal the hard-delete used to do).
 *
 * Props:
 *   open, onOpenChange
 *   payment    — the AccountingPayment being voided (for display)
 *   onConfirm  — (reason: string) => void; runs the void mutation
 *   isPending  — disables the button while the mutation runs
 */
export default function VoidPaymentDialog({ open, onOpenChange, payment, onConfirm, isPending }) {
  const [reason, setReason] = useState("");

  useEffect(() => {
    if (open) setReason("");
  }, [open]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Trash2 className="w-4 h-4 text-destructive" />
            Void Payment
          </DialogTitle>
        </DialogHeader>

        <div className="space-y-4">
          <div className="flex gap-2.5 p-3 bg-amber-50 border border-amber-200 rounded-md">
            <AlertCircle className="w-4 h-4 text-amber-600 flex-shrink-0 mt-0.5" />
            <p className="text-xs text-amber-800">
              Voiding this payment of{" "}
              <span className="font-semibold">
                ${(payment?.amount || 0).toLocaleString("en-US", { minimumFractionDigits: 2 })}
              </span>{" "}
              reverses the invoice balance and removes it from the payment list.
              The record is retained for audit (soft-voided, not deleted).
            </p>
          </div>

          <div>
            <Label>Void Reason (optional)</Label>
            <Textarea
              value={reason}
              onChange={e => setReason(e.target.value)}
              placeholder="e.g. Posted to wrong resident, duplicate entry..."
              className="mt-1.5 h-20"
            />
          </div>
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button
            variant="destructive"
            onClick={() => onConfirm(reason.trim())}
            disabled={isPending}
          >
            {isPending
              ? <><Loader2 className="w-3.5 h-3.5 mr-1.5 animate-spin" />Voiding...</>
              : "Void Payment"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
