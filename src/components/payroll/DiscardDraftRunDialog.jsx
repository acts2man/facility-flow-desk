import React, { useEffect, useState } from "react";
import { Loader2, AlertTriangle, Trash2 } from "lucide-react";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/components/ui/use-toast";
import { discardPayoutRun } from "@/lib/payoutRunsData";

const money = (v) =>
  `$${(Number(v) || 0).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/**
 * Throw away a draft payout run.
 *
 * Building a draft used to have no undo. The Vita Bella draft for 08/22–09/04
 * was built under the broken LLC grouping, was visibly wrong on screen, and had
 * to be deleted with hand-written SQL — the exact operation this whole feature
 * exists to stop being necessary.
 *
 * ── WHAT THE OPERATOR SEES BEFORE THEY COMMIT ───────────────────────────────
 * The numbers on this dialog come from payout_run_discard's own DRY RUN, not
 * from the table behind it: the same function that will do the deleting says
 * first what it would delete. If it refuses — not a draft, or somebody on it
 * has already been paid — the refusal appears here instead of a count, and
 * there is nothing to confirm.
 *
 * Only ever offered on a DRAFT. An approved, paid or closed run shows the void
 * path instead, which is the one that knows how to unwind a ledger row.
 */
export default function DiscardDraftRunDialog({ batchId, companyName, onClose, onDiscarded }) {
  const { toast } = useToast();
  const [reason, setReason] = useState("");
  const [plan, setPlan] = useState(null);     // the dry-run result
  const [error, setError] = useState(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);

  // The dry run needs a reason of its own — the RPC requires one on every call,
  // dry or not, because a discard is a decision somebody owns. This placeholder
  // is never written anywhere: the dry run writes nothing at all.
  useEffect(() => {
    let live = true;
    (async () => {
      try {
        const res = await discardPayoutRun({
          batchId, reason: "(checking what would be discarded)", dryRun: true,
        });
        if (live) setPlan(res);
      } catch (e) {
        if (live) setError(e?.message || String(e));
      } finally {
        if (live) setLoading(false);
      }
    })();
    return () => { live = false; };
  }, [batchId]);

  const workers = Array.isArray(plan?.workers) ? plan.workers : [];
  const handBack = Number(plan?.adjustments_to_hand_back) || 0;
  const canDiscard = !!plan && reason.trim().length > 0 && !busy;

  async function commit() {
    setBusy(true);
    setError(null);
    try {
      const res = await discardPayoutRun({ batchId, reason: reason.trim(), dryRun: false });
      toast({
        title: `Draft discarded · ${companyName}`,
        description:
          `${res?.entries_deleted ?? 0} line(s) removed · ${money(res?.total_net)}`
          + (Number(res?.adjustments_handed_back) > 0
            ? ` · ${res.adjustments_handed_back} adjustment(s) payable again`
            : "")
          + ` · ${res?.approved_timecards_unchanged ?? 0} approved time report(s) untouched`,
      });
      await onDiscarded?.(res);
    } catch (e) {
      setError(e?.message || String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose?.(); }}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>Discard this draft · {companyName}</DialogTitle>
        </DialogHeader>

        {loading ? (
          <div className="flex items-center gap-2 p-6 text-sm text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" /> Checking what would be discarded…
          </div>
        ) : (
          <div className="space-y-4">
            {plan && (
              <>
                <div className="rounded-md border border-border bg-muted/40 p-3 text-sm">
                  <div className="font-semibold">
                    {plan.entry_count} line{plan.entry_count === 1 ? "" : "s"} · {money(plan.total_net)}
                  </div>
                  <div className="mt-1 text-xs text-muted-foreground">
                    {plan.period_start} – {plan.period_end}
                  </div>
                  {workers.length > 0 && (
                    <div className="mt-2 max-h-40 overflow-y-auto text-muted-foreground">
                      {workers.map((w, i) => (
                        <div key={w.entry_id || `${w.worker}-${i}`} className="flex justify-between gap-3">
                          <span>{w.worker}</span>
                          <span className="tabular-nums">{money(w.net)}</span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                {/* The sentence that decides whether this is frightening or
                    routine. It is routine, and it should read that way. */}
                <div className="rounded-md border border-border p-3 text-sm">
                  <p>
                    Discarding a draft deletes only the draft. Nobody has been paid, no day has
                    been marked paid, and the run can be rebuilt.
                  </p>
                  <ul className="mt-2 list-disc space-y-0.5 pl-5 text-xs text-muted-foreground">
                    <li>No time report is touched — the {plan.timecards_touched === 0 ? "count is" : "counts are"} checked before and after.</li>
                    <li>No advance installment is touched.</li>
                    <li>No check-register or 1099 ledger row exists yet to touch.</li>
                    {handBack > 0 && (
                      <li className="text-foreground">
                        {handBack} payroll adjustment{handBack === 1 ? "" : "s"} that building this
                        draft consumed {handBack === 1 ? "is" : "are"} handed back and become
                        payable again on the rebuilt run.
                      </li>
                    )}
                  </ul>
                </div>

                <div>
                  <Label className="text-xs">
                    Why is this being discarded? <span className="text-red-600">*</span>
                  </Label>
                  <Textarea
                    value={reason}
                    onChange={(e) => setReason(e.target.value)}
                    rows={2}
                    placeholder="e.g. built before the paying-company override was applied"
                  />
                  <p className="mt-1 text-xs text-muted-foreground">
                    Recorded in the audit trail. The run itself will be gone, so this is the only
                    thing left that says why.
                  </p>
                </div>
              </>
            )}

            {error && (
              <div className="rounded-md border border-red-300 bg-red-50 p-3 text-sm text-red-800 dark:bg-red-950/40 dark:text-red-200">
                <div className="flex items-center gap-1.5 font-semibold">
                  <AlertTriangle className="h-3.5 w-3.5" /> This draft cannot be discarded
                </div>
                <p className="mt-1">{error}</p>
              </div>
            )}
          </div>
        )}

        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={busy}>Cancel</Button>
          <Button variant="destructive" onClick={commit} disabled={!canDiscard}>
            {busy ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Trash2 className="mr-2 h-4 w-4" />}
            Discard draft
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
