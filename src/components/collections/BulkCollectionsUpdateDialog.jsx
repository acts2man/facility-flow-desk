import React, { useState, useEffect, useMemo } from "react";
import { base44 } from "@/api/base44Client";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { AlertTriangle, CalendarClock } from "lucide-react";
import { useToast } from "@/components/ui/use-toast";
import { resolveCurrentActor, displayActor } from "@/lib/billingAudit";
import { resolveLoggedEffort } from "@/lib/collectionEffort";
import { todayLA } from "@/lib/dateLA";

/**
 * BulkCollectionsUpdateDialog — the ONLY way a case gets an update from the
 * worklist, whether one case is selected or sixty-two.
 *
 * WHY THERE IS NO SINGLE-CASE VARIANT
 * A separate "just defer this one" path is how a case ends up pushed a week out
 * with no note attached, and the next person to open it has no idea why. So
 * this dialog is the single path, and it is not satisfiable without a reason:
 * follow-up date, who told us, and what they said are ALL required. There is no
 * bare defer anywhere in the worklist.
 *
 * WHAT IT WRITES, PER SELECTED CASE
 * One call to the `log_collection_effort` RPC (via the logCollectionEffort
 * route), committed with dry_run:false. The RPC inserts the collection_effort
 * row AND updates the case in the same statement — attempt_count,
 * last_attempt_date, last_attempt_method, last_activity_at and
 * next_follow_up_date. That is what makes the confirmation line true: the note
 * is logged and the case is held until the chosen date, because
 * `next_follow_up_date` outranks the cadence ladder (see lib/collectionsCadence).
 *
 * contact_method is 'other' and outcome is 'spoke_to_rp' on purpose. The dialog
 * deliberately does not ask HOW the update reached us — a MasterCare batch
 * update read off a remittance and a returned phone call are the same event
 * here — so claiming 'phone' would be a fabrication. 'spoke_to_rp' records that
 * somebody told us something; it is the one outcome the RPC does not use to
 * change case status, which is correct: an update is not a promise and not an
 * escalation.
 *
 * PARTIAL FAILURE IS REPORTED, NEVER SWALLOWED
 * Sixty-two RPC calls can't be one transaction from the browser. They run in
 * small concurrent batches and every failure is collected; the dialog stays
 * open and names the cases that did NOT take. "58 of 62 updated" is the truth
 * and it is what the operator sees.
 */

/** Concurrent RPC calls in flight. Enough to be quick, low enough to be polite. */
const BATCH_SIZE = 5;

async function runBatched(items, worker, batchSize = BATCH_SIZE) {
  const results = [];
  for (let i = 0; i < items.length; i += batchSize) {
    const slice = items.slice(i, i + batchSize);
    const settled = await Promise.allSettled(slice.map(worker));
    settled.forEach((r, idx) => results.push({ item: slice[idx], ...r }));
  }
  return results;
}

export default function BulkCollectionsUpdateDialog({
  open,
  onOpenChange,
  /** Worklist items to update. One entry or sixty-two — same dialog. */
  selectedItems = [],
  /** Human-readable summary of HOW the selection was made (scope selector). */
  scopeLabel = "",
  onApplied,
}) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const today = todayLA();

  const [followUpDate, setFollowUpDate] = useState("");
  const [toldToUsBy, setToldToUsBy] = useState("");
  const [whatTheySaid, setWhatTheySaid] = useState("");
  const [failures, setFailures] = useState([]);
  const [submitError, setSubmitError] = useState(null);

  useEffect(() => {
    if (open) {
      setFollowUpDate("");
      setToldToUsBy("");
      setWhatTheySaid("");
      setFailures([]);
      setSubmitError(null);
    }
  }, [open]);

  const count = selectedItems.length;

  const residentNameOf = (item) => item?.residentName || "Unknown resident";

  const totalBalance = useMemo(
    () => selectedItems.reduce((s, i) => s + (Number(i.amount) || 0), 0),
    [selectedItems]
  );

  const canSubmit =
    count > 0 &&
    !!followUpDate &&
    toldToUsBy.trim().length > 0 &&
    whatTheySaid.trim().length > 0;

  // After a partial failure, a retry must re-attempt ONLY what failed. Re-running
  // the whole selection would log a second contact note on every case that
  // already took — inflating attempt_count and putting two notes on the timeline
  // for one conversation.
  const failedIds = useMemo(() => new Set(failures.map((f) => f.id)), [failures]);
  const targets = useMemo(
    () => (failedIds.size > 0 ? selectedItems.filter((i) => failedIds.has(i.id)) : selectedItems),
    [selectedItems, failedIds]
  );

  const mutation = useMutation({
    mutationFn: async () => {
      setSubmitError(null);
      const attempting = targets;
      setFailures([]);

      const actor = await resolveCurrentActor(base44);
      const performedBy = displayActor(actor);

      const results = await runBatched(attempting, async (item) => {
        const resp = await base44.functions.invoke("logCollectionEffort", {
          // The worklist row's id is the WORKLIST row, not the case. The effort
          // is written against the case the row points at.
          collection_case_id: item.caseId,
          contact_method: "other",
          outcome: "spoke_to_rp",
          contact_name: toldToUsBy.trim(),
          notes: whatTheySaid.trim(),
          follow_up_date: followUpDate,
          performed_by: performedBy,
          contact_date: today,
          // Commit, not preview. Without this the RPC defaults to a dry run and
          // writes nothing while still answering ok:true.
          dry_run: false,
        });
        // Throws unless a row was actually inserted — a stray dry-run or an
        // error payload becomes a counted failure rather than a silent no-op.
        return resolveLoggedEffort(resp);
      });

      const failed = results
        .filter((r) => r.status === "rejected")
        .map((r) => ({
          id: r.item.id,
          name: residentNameOf(r.item),
          reason: r.reason?.message || String(r.reason),
        }));
      // The items that actually took, so the caller can close out the worklist
      // rows they came from. A failure must NOT close its row.
      const succeededItems = results.filter((r) => r.status === "fulfilled").map((r) => r.item);

      return { succeeded: succeededItems.length, succeededItems, failed };
    },
    onSuccess: ({ succeeded, succeededItems, failed }) => {
      qc.invalidateQueries({ queryKey: ["collection-cases"] });
      qc.invalidateQueries({ queryKey: ["all-ptps"] });
      qc.invalidateQueries({ queryKey: ["accounting-invoices"] });
      // Prefix match — refreshes both the case timeline and the worklist row's
      // "last contact" note, which key off ["case-efforts", caseId, …].
      qc.invalidateQueries({ queryKey: ["case-efforts"] });
      qc.invalidateQueries({ queryKey: ["collections-worklist"] });

      if (failed.length > 0) {
        // Keep the dialog open: some cases were NOT updated and the operator
        // needs to see which ones.
        setFailures(failed);
        toast({
          title: `${succeeded} of ${succeeded + failed.length} cases updated`,
          description: `${failed.length} failed — see the dialog for which.`,
          variant: "destructive",
        });
        onApplied?.({ succeeded, succeededItems, failed });
        return;
      }

      toast({
        title: succeeded === 1 ? "Case updated" : `${succeeded} cases updated`,
        description: `Held until ${followUpDate}.`,
      });
      onApplied?.({ succeeded, succeededItems, failed });
      onOpenChange(false);
    },
    onError: (err) => setSubmitError(err.message || String(err)),
  });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Apply update{count === 1 ? "" : ` — ${count} cases`}</DialogTitle>
        </DialogHeader>

        <div className="space-y-3 py-1">
          {/* Scope — read-only. Says exactly what is about to be written to. */}
          <div className="rounded-md border bg-muted/30 p-3 space-y-1">
            <p className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">Scope</p>
            <p className="text-sm font-medium">
              {count} case{count === 1 ? "" : "s"}
              {scopeLabel ? ` · ${scopeLabel}` : ""}
            </p>
            <p className="text-xs text-muted-foreground">
              ${totalBalance.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} in
              open balance
            </p>
            {count > 0 && count <= 6 && (
              <p className="text-xs text-muted-foreground">
                {selectedItems.map(residentNameOf).join(", ")}
              </p>
            )}
            {count > 6 && (
              <p className="text-xs text-muted-foreground">
                {selectedItems.slice(0, 5).map(residentNameOf).join(", ")} +{count - 5} more
              </p>
            )}
          </div>

          <div>
            <Label className="text-sm">
              Follow-up date <span className="text-red-500">*</span>
            </Label>
            <Input
              type="date"
              className="mt-1 w-48"
              value={followUpDate}
              min={today}
              onChange={(e) => setFollowUpDate(e.target.value)}
            />
          </div>

          <div>
            <Label className="text-sm">
              Told to us by <span className="text-red-500">*</span>
            </Label>
            <Input
              className="mt-1"
              value={toldToUsBy}
              onChange={(e) => setToldToUsBy(e.target.value)}
              placeholder="Name and role — e.g. Maria Sandoval, MasterCare AP"
            />
          </div>

          <div>
            <Label className="text-sm">
              What they said <span className="text-red-500">*</span>
            </Label>
            <Textarea
              rows={4}
              className="mt-1"
              value={whatTheySaid}
              onChange={(e) => setWhatTheySaid(e.target.value)}
              placeholder="The actual answer — what is holding payment, what happens next, and when."
            />
          </div>

          {/* Confirmation line — states both effects in one sentence. */}
          <div className="flex items-start gap-2 rounded-md border border-blue-200 bg-blue-50 p-3 text-sm text-blue-900">
            <CalendarClock className="w-4 h-4 mt-0.5 shrink-0" />
            <span>
              Logs a contact note on all {count} case{count === 1 ? "" : "s"} and holds{" "}
              {count === 1 ? "it" : "them"} until {followUpDate || "…"}.
            </span>
          </div>

          {failures.length > 0 && (
            <div className="rounded-md border border-red-200 bg-red-50 p-3 text-sm text-red-800 space-y-1">
              <p className="font-medium">
                {failures.length} case{failures.length === 1 ? "" : "s"} were NOT updated:
              </p>
              <ul className="list-disc pl-5 space-y-0.5 text-xs">
                {failures.map((f) => (
                  <li key={f.id}>
                    {f.name} — {f.reason}
                  </li>
                ))}
              </ul>
              <p className="text-xs">Everything else was saved. Retry to re-attempt only these.</p>
            </div>
          )}

          {submitError && (
            <div className="flex items-start gap-2 p-3 bg-red-50 border border-red-200 rounded text-sm text-red-800">
              <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" />
              <span>{submitError}</span>
            </div>
          )}
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            {failures.length > 0 ? "Close" : "Cancel"}
          </Button>
          <Button onClick={() => mutation.mutate()} disabled={!canSubmit || mutation.isPending}>
            {mutation.isPending
              ? `Applying… (${targets.length})`
              : failures.length > 0
                ? `Retry ${failures.length} failed`
                : `Apply to ${count} case${count === 1 ? "" : "s"}`}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
