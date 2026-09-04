import React, { useState } from "react";
import { Loader2, AlertTriangle, Undo2 } from "lucide-react";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/components/ui/use-toast";
import { revertUnbackedPaid } from "@/lib/paymentsData";

const money = (v) =>
  `$${(Number(v) || 0).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

const fmtDate = (iso) => {
  if (!iso) return "—";
  const [y, m, d] = String(iso).split("-");
  return `${m}/${d}/${y}`;
};

/**
 * Send a group of unbacked paid days back to 'approved'.
 *
 * This is the honest correction when the payment cannot be found in the bank
 * statement: nobody was paid, so the days stop claiming they were and reappear
 * as genuinely owed on the Outstanding tab and in the payout preview. That is
 * the whole point — a caregiver went five weeks unpaid because days marked
 * 'paid' are invisible to every screen that shows what is owed.
 *
 * The reason is REQUIRED by the RPC, not merely by this form, and is appended
 * to each timecard's notes. It is the only record of why the days went back.
 *
 * The RPC refuses any day that HAS a payment behind it: undoing a real payment
 * is a void, which also has to reverse the ledger row, the check register, the
 * adjustments and the loan installment. VoidContractorPaymentDialog does that.
 */
export default function RevertToApprovedDialog({ group, onClose, onDone }) {
  const { toast } = useToast();
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [preview, setPreview] = useState(null);

  const ids = group?.timecard_ids || [];

  // What the revert WOULD change, from Postgres rather than from arithmetic
  // here. The count on the confirm step is the count the write will make.
  async function runDryRun() {
    const text = reason.trim();
    if (!text) return;
    setBusy(true); setError(null);
    try {
      const res = await revertUnbackedPaid(ids, text, { dryRun: true });
      if (res?.ok) setPreview(res);
      else setError(res?.error || "The revert could not be checked.");
    } catch (e) {
      setError(e?.message || String(e));
    } finally { setBusy(false); }
  }

  async function handleRevert() {
    const text = reason.trim();
    if (!text) return;
    setBusy(true); setError(null);
    try {
      const res = await revertUnbackedPaid(ids, text, { dryRun: false });
      if (!res?.ok) { setError(res?.error || "The days could not be reverted."); return; }
      toast({
        title: `${res.days_reverted} day${res.days_reverted === 1 ? "" : "s"} back to approved`,
        description: `${group.worker} at ${group.llc_name} now shows as owed again.`,
      });
      await onDone?.(res);
      onClose?.();
    } catch (e) {
      setError(e?.message || String(e));
    } finally { setBusy(false); }
  }

  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose?.(); }}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Undo2 className="h-4 w-4" />
            Revert to approved
          </DialogTitle>
        </DialogHeader>

        <div className="space-y-4 text-sm">
          <div className="rounded-md border border-border bg-muted/40 p-3">
            <div className="font-semibold">{group.worker}</div>
            <div className="text-muted-foreground">
              {group.llc_name} · {fmtDate(group.period_start)} – {fmtDate(group.period_end)}
            </div>
            <div className="mt-1">
              {group.days_count} day{group.days_count === 1 ? "" : "s"} ·{" "}
              <span className="font-semibold">{money(group.estimated)}</span> estimated
            </div>
          </div>

          <p className="text-muted-foreground">
            These days are marked paid but no payment was ever recorded against them.
            Reverting them says nobody was paid: they go back to <strong>approved</strong> and
            show as owed again on the Outstanding tab and in the payout preview.
          </p>
          <p className="text-muted-foreground">
            If the money <em>did</em> go out, close this and use{" "}
            <strong>Record the payment</strong> instead, so the days end up backed by the
            payment that settled them.
          </p>

          <div>
            <Label className="text-xs">Why are these days going back? (required)</Label>
            <Textarea
              value={reason}
              onChange={(e) => { setReason(e.target.value); setPreview(null); }}
              placeholder="e.g. Not present in the August bank statement — no check, ACH or Zelle for this period."
              rows={3}
            />
            <p className="mt-1 text-xs text-muted-foreground">
              Appended to every one of these timecards. It is the only record of why.
            </p>
          </div>

          {error && (
            <div className="flex items-start gap-2 rounded-md border border-red-300 bg-red-50 p-2 text-red-800 dark:border-red-900 dark:bg-red-950/50 dark:text-red-200">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          {preview?.ok && (
            <div className="rounded-md border border-amber-300 bg-amber-50 p-2 text-amber-900 dark:border-amber-900 dark:bg-amber-950/50 dark:text-amber-200">
              {preview.days_reverted} of {preview.selected} selected day
              {preview.selected === 1 ? "" : "s"} will go back to approved
              ({preview.pay_days} pay day{Number(preview.pay_days) === 1 ? "" : "s"}).
              Nothing has been changed yet.
            </div>
          )}
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={busy}>Cancel</Button>
          {!preview?.ok ? (
            <Button onClick={runDryRun} disabled={busy || !reason.trim()}>
              {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              Check what changes
            </Button>
          ) : (
            <Button variant="destructive" onClick={handleRevert} disabled={busy}>
              {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              Revert {preview.days_reverted} day{preview.days_reverted === 1 ? "" : "s"}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
