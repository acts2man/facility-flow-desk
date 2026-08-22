import React, { useMemo, useState } from "react";
import { CopyPlus, Loader2, ArrowRight, SkipForward, AlertTriangle } from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useToast } from "@/components/ui/use-toast";
import { copyWeekScoped } from "@/lib/schedulingData";
import { isValidOverrideReason, MIN_REASON_LEN } from "@/lib/unavailabilityOverride";
import { reasonLabel } from "@/lib/unavailability";
import {
  COPY_RANGE,
  DEFAULT_COPY_RANGE,
  copyForwardWindows,
  formatDayISO,
  describeSkippedConflicts,
} from "@/lib/copyForwardRange";

/**
 * Copy forward. Copies work already scheduled BEFORE the period on the board
 * forward into it, scoped to the whole board, one LLC, or one home. This is how
 * the next period is scaffolded: the target is normally empty, so nothing is
 * skipped and every source shift is copied. The engine (copyWeekScoped) is
 * time-faithful (source shift times shifted by the copied span, preserving
 * 07:00 → next-day 06:59) and idempotent — its skip check compares against the
 * TARGET only, so a repeat click or a page refresh can never double-insert, and
 * shifts already scheduled in the target period are kept.
 *
 * TWO THINGS THIS SCREEN OWES THE SCHEDULER
 * -----------------------------------------
 * 1. It must not lie about what it copies. The button used to say "Copy last
 *    week" and copy fourteen days. The span is now an explicit choice made here
 *    — 7 days or the whole pay period — echoed in the arrow line, so the dialog
 *    always states the exact dates it is about to write.
 * 2. One caregiver's acknowledged day off must not be able to hold up a whole
 *    board copy, nor force the office to roster somebody onto a day it has
 *    already acknowledged. When copied shifts land on acknowledged
 *    unavailability the scheduler gets three outcomes, not two: SKIP those
 *    shifts (the default) and copy everyone else, override them with a recorded
 *    reason, or cancel.
 */
export default function CopyLastWeekDialog({
  open,
  onOpenChange,
  period,
  homes = [],
  llcOptions = [],
  staffById = {},
  caps = { canManage: false },
  onDone,
}) {
  const { toast } = useToast();
  const [range, setRange] = useState(DEFAULT_COPY_RANGE); // 'period' (14d, default) | 'week' (7d)
  const [scope, setScope] = useState("board"); // 'board' | 'llc' | 'home'
  const [llcId, setLlcId] = useState("");
  const [homeId, setHomeId] = useState("");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState(null); // { copied, skipped, found, skippedLines } | null
  // Acknowledged-unavailability conflicts surfaced before commit; nothing is written
  // until the scheduler chooses to skip them or supplies an override reason.
  const [conflicts, setConflicts] = useState(null); // array | null
  const [decision, setDecision] = useState("skip"); // 'skip' (default) | 'override'
  const [overrideReason, setOverrideReason] = useState("");

  // Source and target windows for the chosen span. period_end is inclusive, so a
  // 8/22–9/4 period is 14 days: 'period' copies 8/8–8/21 → 8/22–9/4, and 'week'
  // copies the most recent 7 days of that source period, 8/15–8/21 → 8/22–8/28.
  // The engine derives its day offset from sourceStart → targetStart, so times
  // land correctly for either span (and for a non-standard period length).
  const windows = useMemo(() => copyForwardWindows(period, range), [period, range]);

  // Facility-id filter for the chosen scope. null → entire board.
  const facilityIds = useMemo(() => {
    if (scope === "board") return null;
    if (scope === "llc") return homes.filter((h) => h.llc_id === llcId).map((h) => h.id);
    if (scope === "home") return homeId ? [homeId] : [];
    return null;
  }, [scope, llcId, homeId, homes]);

  const scopeReady =
    scope === "board" ||
    (scope === "llc" && !!llcId) ||
    (scope === "home" && !!homeId);

  const reset = () => {
    setResult(null);
    setBusy(false);
    setConflicts(null);
    setDecision("skip");
    setOverrideReason("");
  };

  // Any change to WHAT gets copied invalidates a conflict list built from the
  // previous plan — never let a stale list drive a write.
  const replan = () => {
    setResult(null);
    setConflicts(null);
    setDecision("skip");
    setOverrideReason("");
  };

  const scopeLabel =
    scope === "board"
      ? "the whole board"
      : scope === "llc"
      ? "the selected LLC"
      // Never echo an llc_id or a legal entity name on this screen — the LLC
      // branch stays generic; homes are named by their (hash-stripped) name.
      : (homes.find((h) => h.id === homeId)?.name || "the selected home");

  const rangeLabel = range === COPY_RANGE.WEEK ? "Last week (7 days)" : "Last pay period (14 days)";

  const staffName = (c) => (c.staff_id && staffById[c.staff_id]?.name) || c.source_name || "Caregiver";

  // "Siteri Senitirau — Aug 22, 23, 24 — acknowledged unavailable (Not available)"
  const linesFor = (list) => describeSkippedConflicts(list, staffName, reasonLabel);

  // Finish a copy that actually wrote rows: toast, refresh, clear conflicts.
  const finish = async (r, overrodeCount) => {
    const skippedLines = linesFor(r.skippedConflicts || []);
    setResult({ ...r, skippedLines });
    setConflicts(null);
    const found = r.found ?? r.copied + r.skipped;
    const skippedCount = (r.skippedConflicts || []).length;
    toast({
      title: found === 0 ? "Nothing to copy" : "Copy complete",
      description:
        `${r.copied} shift${r.copied === 1 ? "" : "s"} copied, ` +
        `${r.skipped} skipped (already scheduled), ` +
        `${found} source shift${found === 1 ? "" : "s"} found — ${scopeLabel}` +
        (overrodeCount ? ` · ${overrodeCount} scheduled over acknowledged unavailable days.` : ".") +
        // Named, not folded into "skipped": those shifts are genuinely unplaced
        // and somebody has to staff those days.
        (skippedCount
          ? ` ${skippedCount} shift${skippedCount === 1 ? "" : "s"} left off for acknowledged unavailability — ${skippedLines.join("; ")}.`
          : "") +
        // A notice acknowledged between the conflict scan and the insert.
        (r.blocked
          ? ` ${r.blocked} shift${r.blocked === 1 ? " was" : "s were"} left off — acknowledged time off. Place them from the board if they are still needed.`
          : "") +
        // Cancelled source shifts are closed work and are never resurrected by a
        // copy. Said out loud so the count is never a mystery.
        (r.skippedCancelled
          ? ` ${r.skippedCancelled} cancelled shift${r.skippedCancelled === 1 ? " was" : "s were"} not copied — a cancelled shift is closed.`
          : ""),
    });
    if (onDone) await onDone();
  };

  // Run the copy. `opts` carries the decision: {} on the first pass (which asks
  // rather than writes if anything conflicts), { skipConflicts: true } to leave
  // the conflicting shifts uncreated, { overrideReason } to write them anyway.
  const runCopy = async (opts, overrodeCount) => {
    if (!windows || !scopeReady || busy) return;
    setBusy(true);
    setResult(null);
    try {
      const r = await copyWeekScoped(
        windows.sourceStart, windows.sourceEnd, windows.targetStart, windows.targetEnd,
        facilityIds, opts,
      );
      if (r.needsOverride) { setConflicts(r.conflicts || []); setDecision("skip"); return; }
      await finish(r, overrodeCount);
    } catch (err) {
      console.error("[Scheduling] copy forward failed:", err);
      toast({ variant: "destructive", title: "Copy failed", description: err?.message || err?.details || String(err) });
    } finally {
      setBusy(false);
    }
  };

  // First pass: no decision. If any planned shift lands on an acknowledged unavailable day,
  // copyWeekScoped writes NOTHING and returns the conflict list to choose from.
  const run = () => { setConflicts(null); return runCopy({}, 0); };

  // "Skip the conflicts" — every non-conflicting shift copies; the conflicting
  // ones are never attempted, so they leave no row of any kind behind.
  const runSkippingConflicts = () => runCopy({ skipConflicts: true }, 0);

  // "Copy anyway" — commits everything, stamping the override + reason on the
  // conflicting rows. Unchanged: the reason is still required and still recorded.
  const runWithOverride = () => {
    // chk_unavailability_override_reason on schedule_assignment requires >= 10
    // trimmed characters, so the floor is the table's, not this dialog's.
    if (!isValidOverrideReason(overrideReason)) {
      toast({
        variant: "destructive",
        title: "Reason required",
        description: `A reason of at least ${MIN_REASON_LEN} characters is required to schedule over an acknowledged unavailable day.`,
      });
      return;
    }
    return runCopy({ overrideReason: overrideReason.trim() }, (conflicts || []).length);
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => { if (!busy) { onOpenChange(o); if (!o) reset(); } }}
    >
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <CopyPlus className="h-5 w-5" /> Copy forward
          </DialogTitle>
          <DialogDescription>
            Copies shifts from before this pay period forward into the period on
            the board, keeping each shift's time of day. Shifts already scheduled
            in the target period are kept — re-running only fills gaps.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-3">
          <div>
            <Label className="text-xs text-muted-foreground">Copy</Label>
            <Select value={range} onValueChange={(v) => { setRange(v); replan(); }} disabled={busy}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                {/* The 14-day option stays the default — nobody's muscle memory changes silently. */}
                <SelectItem value={COPY_RANGE.PERIOD}>Last pay period (14 days)</SelectItem>
                <SelectItem value={COPY_RANGE.WEEK}>Last week (7 days)</SelectItem>
              </SelectContent>
            </Select>
          </div>

          {/* The arrow line always echoes the SELECTED range, so the dialog states
              exactly what it is about to do and can never contradict its own button. */}
          {windows && (
            <div className="flex items-center justify-center gap-3 rounded-md bg-muted/60 p-2 text-sm">
              <span className="font-medium">
                {formatDayISO(windows.sourceStart)} – {formatDayISO(windows.sourceEnd)}
              </span>
              <ArrowRight className="h-4 w-4 text-muted-foreground" />
              <span className="font-medium">
                {formatDayISO(windows.targetStart)} – {formatDayISO(windows.targetEnd)}
              </span>
              <span className="text-xs text-muted-foreground">({windows.span} days)</span>
            </div>
          )}

          <div>
            <Label className="text-xs text-muted-foreground">Scope</Label>
            <Select value={scope} onValueChange={(v) => { setScope(v); replan(); }} disabled={busy}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="board">Entire board</SelectItem>
                <SelectItem value="llc">One LLC</SelectItem>
                <SelectItem value="home">One home</SelectItem>
              </SelectContent>
            </Select>
          </div>

          {scope === "llc" && (
            <div>
              <Label className="text-xs text-muted-foreground">LLC</Label>
              <Select value={llcId} onValueChange={(v) => { setLlcId(v); replan(); }} disabled={busy}>
                <SelectTrigger><SelectValue placeholder="Choose an LLC…" /></SelectTrigger>
                <SelectContent>
                  {llcOptions.map((o) => (
                    <SelectItem key={o.llc_id} value={o.llc_id}>{o.label}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          )}

          {scope === "home" && (
            <div>
              <Label className="text-xs text-muted-foreground">Home</Label>
              <Select value={homeId} onValueChange={(v) => { setHomeId(v); replan(); }} disabled={busy}>
                <SelectTrigger><SelectValue placeholder="Choose a home…" /></SelectTrigger>
                <SelectContent>
                  {homes.map((h) => (
                    <SelectItem key={h.id} value={h.id}>H{h.home_number} — {h.name}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          )}
        </div>

        {conflicts && !result && (
          <div className="rounded-md border border-amber-300 bg-amber-50 dark:bg-amber-950/40 dark:border-amber-800 p-3 text-sm">
            <div className="font-semibold text-amber-900 dark:text-amber-200 mb-1">
              {conflicts.length} shift{conflicts.length === 1 ? "" : "s"} would land on acknowledged unavailable days
            </div>
            <p className="text-xs text-amber-800 dark:text-amber-300 mb-2">
              Nothing has been copied yet. Choose what to do with these — the rest
              of the copy is unaffected either way.
            </p>
            <div className="max-h-40 overflow-y-auto rounded border border-amber-200 dark:border-amber-900 divide-y divide-amber-100 dark:divide-amber-950 bg-white/60 dark:bg-transparent mb-3">
              {conflicts.map((c, i) => (
                <div key={i} className="flex items-center justify-between gap-2 px-2 py-1 text-xs">
                  <span className="font-medium">{staffName(c)}</span>
                  <span className="text-muted-foreground text-right">
                    {formatDayISO(c.service_date)}{c.reason ? ` · ${reasonLabel(c.reason)}` : ""}
                  </span>
                </div>
              ))}
            </div>

            {/* Three outcomes, not two. Skip is the default: one caregiver's
                acknowledged day off must not hold up the whole board copy. */}
            <Label className="text-xs">What should happen to these?</Label>
            <div className="mt-1 space-y-2">
              <label className="flex items-start gap-2 rounded border border-amber-200 dark:border-amber-900 bg-white/60 dark:bg-transparent p-2 cursor-pointer">
                <input
                  type="radio"
                  name="copy-forward-conflict-decision"
                  className="mt-1"
                  checked={decision === "skip"}
                  onChange={() => setDecision("skip")}
                  disabled={busy}
                />
                <span className="text-xs">
                  <span className="font-medium">Skip the conflicts — copy everyone else</span>
                  <span className="block text-muted-foreground">
                    Those shifts are never created, so nothing is left behind. Their
                    days read as uncovered on the board until somebody staffs them.
                  </span>
                </span>
              </label>
              <label className="flex items-start gap-2 rounded border border-amber-200 dark:border-amber-900 bg-white/60 dark:bg-transparent p-2 cursor-pointer">
                <input
                  type="radio"
                  name="copy-forward-conflict-decision"
                  className="mt-1"
                  checked={decision === "override"}
                  onChange={() => setDecision("override")}
                  disabled={busy}
                />
                <span className="text-xs">
                  <span className="font-medium">Copy anyway — schedule over the acknowledged days</span>
                  <span className="block text-muted-foreground">
                    Requires a reason, recorded on each shift and on the override report.
                  </span>
                </span>
              </label>
            </div>

            {decision === "override" && (
              <div className="mt-2">
                <Label className="text-xs">Override reason (required)</Label>
                <Textarea
                  rows={2}
                  value={overrideReason}
                  onChange={(e) => setOverrideReason(e.target.value)}
                  placeholder="e.g. Coverage emergency — no other caregiver available"
                  disabled={busy}
                />
                <div className="mt-1 flex items-center justify-between text-[11px]">
                  <span className="text-muted-foreground">Recorded on each conflicting shift and on the override report.</span>
                  <span className={overrideReason.trim().length < MIN_REASON_LEN ? "text-muted-foreground" : "text-emerald-600"}>
                    {overrideReason.trim().length}/{MIN_REASON_LEN}
                  </span>
                </div>
              </div>
            )}
          </div>
        )}

        {result && (() => {
          const found = result.found ?? result.copied + result.skipped;
          const nothing = found === 0;
          const skippedLines = result.skippedLines || [];
          return (
            <div className="space-y-2">
              <div
                className={
                  nothing
                    ? "rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900"
                    : "rounded-md border border-emerald-300 bg-emerald-50 p-3 text-sm text-emerald-900"
                }
              >
                <span className="font-semibold">{result.copied}</span> shift
                {result.copied === 1 ? "" : "s"} copied,{" "}
                <span className="font-semibold">{result.skipped}</span> skipped
                (already scheduled),{" "}
                <span className="font-semibold">{found}</span> source shift
                {found === 1 ? "" : "s"} found.
                <span className="mt-1 block text-xs">
                  {rangeLabel}: {formatDayISO(windows?.sourceStart)} – {formatDayISO(windows?.sourceEnd)}
                  {" → "}
                  {formatDayISO(windows?.targetStart)} – {formatDayISO(windows?.targetEnd)}.
                </span>
                {nothing && (
                  <span className="mt-1 block text-xs">
                    Nothing was scheduled in that range for this scope, so there
                    was nothing to copy.
                  </span>
                )}
                {result.skippedCancelled > 0 && (
                  <span className="mt-1 block text-xs">
                    {result.skippedCancelled} cancelled shift
                    {result.skippedCancelled === 1 ? " was" : "s were"} not copied
                    — a cancelled shift is closed work and is never carried
                    forward as live.
                  </span>
                )}
              </div>

              {/* Named, not a bare count: somebody has to staff these days. */}
              {skippedLines.length > 0 && (
                <div className="rounded-md border border-amber-300 bg-amber-50 dark:bg-amber-950/40 dark:border-amber-800 p-3 text-sm">
                  <div className="flex items-center gap-2 font-semibold text-amber-900 dark:text-amber-200">
                    <SkipForward className="h-4 w-4" />
                    Left off — acknowledged unavailability
                  </div>
                  <ul className="mt-1 space-y-0.5 text-xs text-amber-900 dark:text-amber-200">
                    {skippedLines.map((line, i) => (<li key={i}>{line}</li>))}
                  </ul>
                  <p className="mt-1 text-[11px] text-amber-800 dark:text-amber-300">
                    Those shifts were not created — nothing was left behind. Their
                    days show as uncovered on the board.
                  </p>
                </div>
              )}

              {result.blocked > 0 && (
                <div className="rounded-md border border-amber-300 bg-amber-50 dark:bg-amber-950/40 dark:border-amber-800 p-3 text-xs text-amber-900 dark:text-amber-200">
                  <span className="inline-flex items-center gap-1.5 font-semibold">
                    <AlertTriangle className="h-3.5 w-3.5" />
                    {result.blocked} shift{result.blocked === 1 ? " was" : "s were"} left off — acknowledged time off
                  </span>
                  <span className="mt-0.5 block">
                    A notice was acknowledged while this copy was running. Place
                    those shifts from the board if they are still needed.
                  </span>
                </div>
              )}
            </div>
          );
        })()}

        <DialogFooter>
          <Button variant="outline" onClick={() => { onOpenChange(false); reset(); }} disabled={busy}>
            {result ? "Close" : "Cancel"}
          </Button>
          {conflicts && !result ? (
            decision === "override" ? (
              <Button
                className="bg-amber-600 hover:bg-amber-700 text-white"
                onClick={runWithOverride}
                disabled={!caps.canManage || busy || !isValidOverrideReason(overrideReason)}
              >
                {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                Copy anyway (override unavailability)
              </Button>
            ) : (
              <Button onClick={runSkippingConflicts} disabled={!caps.canManage || busy}>
                {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                Skip {conflicts.length} — copy the rest
              </Button>
            )
          ) : (
            <Button onClick={run} disabled={!caps.canManage || !scopeReady || busy || !windows}>
              {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              {result
                ? "Copy again"
                : windows
                ? `Copy ${windows.span} days forward`
                : "Copy forward"}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
