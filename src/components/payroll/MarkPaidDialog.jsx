import React, { useMemo, useState } from "react";
import { Loader2, AlertTriangle } from "lucide-react";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useToast } from "@/components/ui/use-toast";
import { useMarkPayoutRunPaid } from "@/hooks/usePayoutMutations";
import { PAYMENT_METHODS, PAYMENT_STATUSES, defaultMethodForEntry } from "@/lib/payoutRunState";
import { methodConfig, referenceRequiredFor, entryWarnings, REGISTER_METHOD } from "@/lib/payoutRun";
import { todayLA } from "@/lib/dateLA";

const money = (v) =>
  `$${(Number(v) || 0).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/**
 * Record a payment against the selected workers on a payout run.
 *
 * Two shapes, one dialog:
 *   • the direct-deposit group, passed in with presetMethod, goes out together
 *     under one date and one reference (the ACH batch trace);
 *   • one worker at a time for anything else, because each live check carries
 *     its own number and a shared reference would be a lie.
 *
 * The reference is REQUIRED for a live check. A check with no number recorded
 * is precisely the gap this whole feature exists to close.
 *
 * Every write goes through payout_run_mark_paid, which is what settles the
 * timecards (status AND disbursement_batch_id) in the same operation.
 */
export default function MarkPaidDialog({
  batchId, companyName, entries, presetMethod, onClose, onRecorded,
}) {
  const { toast } = useToast();
  // The write. Its onSuccess refreshes every who-is-owed screen by prefix
  // (src/lib/payoutQueries.js) — the parent does no invalidating of its own.
  const markM = useMarkPayoutRunPaid();
  const [method, setMethod] = useState(
    presetMethod || (entries.length === 1 ? defaultMethodForEntry(entries[0]) : "") || "",
  );
  const [paidDate, setPaidDate] = useState(() => todayLA());
  const [reference, setReference] = useState("");
  const [paymentStatus, setPaymentStatus] = useState("sent");
  const [note, setNote] = useState("");
  const [submitting, setSubmitting] = useState(false);

  const total = useMemo(
    () => entries.reduce((a, e) => a + (Number(e.net_disbursement) || 0), 0),
    [entries],
  );

  // A live check without its number is not a recorded payment. Every other
  // method may go in without one — see METHOD_REFERENCE in payoutRun.js.
  const referenceRequired = referenceRequiredFor(method);
  const refLabel = methodConfig(method).referenceLabel;

  // What the operator should know BEFORE the money moves: a payment with no
  // vendor row or no resolved bank account is still recorded, but it will not
  // reconcile. Collected per worker so a 30-person batch names who.
  const warnings = useMemo(
    () => entries
      .map((e) => ({ worker: e.staff_name, list: entryWarnings(e) }))
      .filter((w) => w.list.length > 0),
    [entries],
  );
  const canSave =
    !!method && !!paidDate && entries.length > 0 && !submitting &&
    (!referenceRequired || reference.trim().length > 0);

  async function handleSave() {
    if (!canSave) return;
    setSubmitting(true);
    try {
      // Resolves after the hook's onSuccess has refetched every who-is-owed
      // query, so the run's table already shows these workers as paid when
      // the toast appears — a row still reading "pending" is a bug, not a
      // failed save.
      const result = await markM.mutateAsync({
        batchId,
        entryIds: entries.map((e) => e.entry_id),
        method,
        paidDate,
        reference: reference.trim(),
        paymentStatus,
        note: note.trim(),
      });
      const paidCount = result?.entries_paid ?? entries.length;
      toast({
        title: entries.length === 1
          ? `Recorded. ${entries[0].staff_name} has been removed from the to-pay list.`
          : `Recorded. ${paidCount} workers have been removed from the to-pay list.`,
        description:
          `${paidCount} payment${paidCount === 1 ? "" : "s"} · ` +
          `${result?.payments?.length ?? 0} check-register row(s) written · ` +
          `${result?.timecards_settled ?? 0} time report day(s) settled to this run` +
          (result?.entries_awaiting_payment
            ? ` · ${result.entries_awaiting_payment} worker(s) still to pay`
            : " · every worker on this run is now paid"),
      });
      await onRecorded?.(result);
    } catch (err) {
      toast({
        title: "Couldn't record the payment",
        description: err?.message || String(err),
        variant: "destructive",
      });
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose?.(); }}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>
            Record payment · {companyName}
          </DialogTitle>
        </DialogHeader>

        <div className="space-y-4">
          <div className="rounded-md border border-border bg-muted/40 p-3 text-sm">
            <div className="font-semibold">
              {entries.length} contractor{entries.length === 1 ? "" : "s"} · {money(total)}
            </div>
            <div className="mt-1 text-xs text-muted-foreground">
              Recording this writes each worker&apos;s check-register row
              {method ? ` as ${REGISTER_METHOD[method] || method}` : ""} and their
              1099 ledger row, and settles their time reports to this run.
            </div>
            <div className="mt-1 max-h-32 overflow-y-auto text-muted-foreground">
              {entries.map((e) => (
                <div key={e.entry_id} className="flex justify-between gap-3">
                  <span>{e.staff_name}</span>
                  <span className="tabular-nums">{money(e.net_disbursement)}</span>
                </div>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <Label className="text-xs">Method</Label>
              <Select value={method} onValueChange={setMethod}>
                <SelectTrigger><SelectValue placeholder="Choose a method" /></SelectTrigger>
                <SelectContent>
                  {PAYMENT_METHODS.map((m) => (
                    <SelectItem key={m.value} value={m.value}>{m.label}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <p className="mt-1 text-xs text-muted-foreground">
                Defaults from the worker's file; override it when the money went out another way.
              </p>
            </div>
            <div>
              <Label className="text-xs">Date paid</Label>
              <Input type="date" value={paidDate} onChange={(e) => setPaidDate(e.target.value)} />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <Label className="text-xs">
                {refLabel} {referenceRequired && <span className="text-red-600">*</span>}
              </Label>
              <Input
                value={reference}
                onChange={(e) => setReference(e.target.value)}
                placeholder={refLabel}
              />
              {referenceRequired && reference.trim().length === 0 && (
                <p className="mt-1 text-xs text-red-600">A live check needs its check number.</p>
              )}
              {!referenceRequired && entries.length > 1 && (
                <p className="mt-1 text-xs text-muted-foreground">
                  One reference covers the whole group — an ACH batch trace is shared
                  by every worker in it.
                </p>
              )}
            </div>
            <div>
              <Label className="text-xs">Status</Label>
              <Select value={paymentStatus} onValueChange={setPaymentStatus}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  {PAYMENT_STATUSES.map((s) => (
                    <SelectItem key={s.value} value={s.value}>{s.label}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>

          <div>
            <Label className="text-xs">Note (optional)</Label>
            <Textarea value={note} onChange={(e) => setNote(e.target.value)} rows={2} />
          </div>

          {/* Warnings, never blocks. A payout that cannot reconcile is still a
              payout that happened; refusing to record it would put the CRM
              further from the truth, not closer. */}
          {warnings.length > 0 && (
            <div className="rounded-md border border-amber-400 bg-amber-50 p-3 text-xs text-amber-900 dark:bg-amber-950/40 dark:text-amber-200">
              <div className="flex items-center gap-1.5 font-semibold">
                <AlertTriangle className="h-3.5 w-3.5" /> This will still be recorded, but:
              </div>
              <ul className="mt-1 list-disc pl-5">
                {warnings.map((w) => (
                  <li key={w.worker}>
                    <span className="font-medium">{w.worker}</span> — {w.list.join("; ")}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={submitting}>Cancel</Button>
          <Button onClick={handleSave} disabled={!canSave}>
            {submitting && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
            Record payment
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
