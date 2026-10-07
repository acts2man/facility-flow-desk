import React, { useState } from "react";
import { Loader2, AlertTriangle } from "lucide-react";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/components/ui/use-toast";
import { voidContractorPayment, methodLabel } from "@/lib/paymentsData";

const money = (v) =>
  `$${(Number(v) || 0).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/**
 * Void one recorded contractor payment.
 *
 * The reason is REQUIRED, and by the RPC rather than only by this form — it is
 * the only record of why the money moved back, and a blank one leaves the
 * reversal unexplainable at year end.
 *
 * The void is not cosmetic. void_contractor_payment reverts the exact timecards
 * this payment settled, un-applies the exact adjustments it applied and
 * reverses the loan installment it wrote, using the id arrays the payment
 * stored. A split payout's sibling check is untouched.
 */
export default function VoidContractorPaymentDialog({ payment, onClose, onDone }) {
  const { toast } = useToast();
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [preview, setPreview] = useState(null); // the dry-run result

  // What a void WOULD unwind, from Postgres rather than from a guess here. The
  // counts on the confirm step are the counts the reversal will actually make.
  async function runDryRun() {
    const text = reason.trim();
    if (!text) return;
    setBusy(true); setError(null);
    try {
      const res = await voidContractorPayment(payment.id, text, { dryRun: true });
      if (res?.ok) setPreview(res);
      else setError(res?.error || "The void could not be checked.");
    } catch (e) {
      setError(e?.message || String(e));
    } finally { setBusy(false); }
  }

  async function handleVoid() {
    const text = reason.trim();
    if (!text) return;
    setBusy(true); setError(null);
    try {
      const res = await voidContractorPayment(payment.id, text, { dryRun: false });
      if (!res?.ok) { setError(res?.error || "The payment could not be voided."); return; }
      toast({
        title: `Payment voided · ${money(res.net_reversed)}`,
        description:
          `${res.timecards_reverted} day${res.timecards_reverted === 1 ? "" : "s"} back to approved`
          + `, ${res.adjustments_unapplied} adjustment${res.adjustments_unapplied === 1 ? "" : "s"} payable again`
          + (res.loan_installment_reversed
            ? `, ${money(res.loan_amount_restored)} restored to the advance balance`
            : ""),
      });
      await onDone?.(res);
      onClose?.();
    } catch (e) {
      setError(e?.message || String(e));
    } finally { setBusy(false); }
  }

  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose?.(); }}>
      <DialogContent className="max-w-lg">
        <DialogHeader><DialogTitle>Void this payment</DialogTitle></DialogHeader>

        <div className="space-y-4">
          <div className="rounded-md border border-border bg-muted/40 p-3 text-sm">
            <div className="text-lg font-semibold tabular-nums">{money(payment.net_amount)}</div>
            <div className="text-muted-foreground">
              {payment.worker} · {payment.llcName} · {methodLabel(payment.method)}
              {payment.reference ? ` ${payment.reference}` : ""}
            </div>
          </div>

          <div className="rounded-md border border-amber-400 bg-amber-50 p-3 text-xs text-amber-900 dark:bg-amber-950/40 dark:text-amber-200">
            <div className="flex items-center gap-1.5 font-semibold">
              <AlertTriangle className="h-3.5 w-3.5" />
              {preview ? "Voiding this will:" : "Voiding this will also:"}
            </div>
            {preview ? (
              <ul className="mt-1 list-disc pl-5">
                <li>void the matching check-register row</li>
                <li>
                  put <span className="font-semibold">{preview.timecards_reverted}</span> day
                  {preview.timecards_reverted === 1 ? "" : "s"} back to approved, payable again
                </li>
                <li>
                  make <span className="font-semibold">{preview.adjustments_unapplied}</span> adjustment
                  {preview.adjustments_unapplied === 1 ? "" : "s"} available again
                </li>
                <li>
                  {preview.loan_installment_reversed
                    ? `restore ${money(preview.loan_amount_restored)} to the advance balance`
                    : "leave the advance balance alone — this payment took no installment"}
                </li>
              </ul>
            ) : (
              <ul className="mt-1 list-disc pl-5">
                <li>void the matching check-register row</li>
                <li>put the days this payment settled back to approved, payable again</li>
                <li>make the adjustments it applied available again</li>
                <li>reverse any advance installment it took and restore the balance</li>
              </ul>
            )}
            <p className="mt-1">
              Only what THIS payment touched. A second check covering the same period is untouched.
            </p>
          </div>

          <div>
            <Label className="text-xs">Reason <span className="text-red-600">*</span></Label>
            <Textarea
              value={reason}
              onChange={(e) => { setReason(e.target.value); setPreview(null); }}
              rows={3}
              placeholder="Why is this being voided?"
            />
            {reason.trim().length === 0 && (
              <p className="mt-1 text-xs text-muted-foreground">
                Required — it is the only record of why the money moved back.
              </p>
            )}
          </div>

          {error && (
            <div className="rounded-md border border-red-300 bg-red-50 p-3 text-sm text-red-800 dark:bg-red-950/40 dark:text-red-200">
              {error}
            </div>
          )}
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={busy}>Cancel</Button>
          {preview ? (
            <Button variant="destructive" onClick={handleVoid} disabled={busy || !reason.trim()}>
              {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              Void {money(preview.net_reversed)}
            </Button>
          ) : (
            <Button onClick={runDryRun} disabled={busy || !reason.trim()}>
              {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              Review
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
