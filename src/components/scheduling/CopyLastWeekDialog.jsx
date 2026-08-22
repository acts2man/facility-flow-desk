import React, { useMemo, useState } from "react";
import { CopyPlus, Loader2, ArrowRight, SkipForward, AlertTriangle, Users } from "lucide-react";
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
import { describeSkippedDoubleBookings, describeSplitDays } from "@/lib/doubleBooking";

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
 * 3. It must not silently reproduce a double-booking. The copy does not create
 *    them — it faithfully carries forward whatever is on the source board, and
 *    that is how 60 double-booked shifts across 15 caregivers arrived in
 *    8/22–9/4 from a source period that held exactly the same 60. A caregiver is
 *    paid ONE DAY RATE PER DAY, so each duplicate has already cost real money:
 *    phantom missing timesheets, shifts cancelled by hand, and one caregiver
 *    with two paid timecards for the same day.
 *
 *    So the same three outcomes are offered for double-bookings, on the same
 *    terms — and the two cases are told APART BY TIME, never by counting rows:
 *      OVERLAPPING  identical or intersecting times at two homes. Physically
 *                   impossible. Default: do not copy the duplicate.
 *      SPLIT DAY    non-overlapping times — a caregiver handing over mid-day.
 *                   Legitimate. Copied, mentioned, never blocked.
 *    Two rows on one date is not itself an error and never triggers a warning.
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
  // Double-bookings surfaced before commit — the SECOND, independent decision.
  // Kept in its own state (never folded into `conflicts`) because it is a
  // different fact with a different remedy: an unavailability conflict means the
  // caregiver is off, this means the caregiver is in two places at once.
  const [doubleBookings, setDoubleBookings] = useState(null); // array | null
  const [splitDays, setSplitDays] = useState([]); // legitimate; informational only
  const [dbDecision, setDbDecision] = useState("skip"); // 'skip' (default) | 'copy'
  const [dbReason, setDbReason] = useState("");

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

  const clearDecisions = () => {
    setConflicts(null);
    setDecision("skip");
    setOverrideReason("");
    setDoubleBookings(null);
    setSplitDays([]);
    setDbDecision("skip");
    setDbReason("");
  };

  const reset = () => {
    setResult(null);
    setBusy(false);
    clearDecisions();
  };

  // Any change to WHAT gets copied invalidates a conflict list built from the
  // previous plan — never let a stale list drive a write.
  const replan = () => {
    setResult(null);
    clearDecisions();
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

  // Homes are named the way the board names them (the stored name already
  // carries its "#NN" label). Never an llc_id, never a legal entity.
  const homeName = (id) => homes.find((h) => h.id === id)?.name || "another home";
  // "Jone Tunidau — Aug 22 — #10 Golden Residence Senior Care II skipped,
  //  already at #11 Loving Legacy Senior Care II"
  const dbLinesFor = (list) => describeSkippedDoubleBookings(list, staffName, homeName);
  const splitLinesFor = (list) => describeSplitDays(list, staffName, homeName);

  // Finish a copy that actually wrote rows: toast, refresh, clear conflicts.
  const finish = async (r, overrodeCount) => {
    const skippedLines = linesFor(r.skippedConflicts || []);
    const skippedDoubleLines = dbLinesFor(r.skippedDoubleBookings || []);
    const splitLines = splitLinesFor(r.splitDays || []);
    setResult({ ...r, skippedLines, skippedDoubleLines, splitLines });
    clearDecisions();
    const found = r.found ?? r.copied + r.skipped;
    const skippedCount = (r.skippedConflicts || []).length;
    const skippedDoubleCount = (r.skippedDoubleBookings || []).length;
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
        // Named for the same reason: a skipped duplicate may leave one of the two
        // homes short, and a human has to decide which one they are actually at.
        (skippedDoubleCount
          ? ` ${skippedDoubleCount} duplicate${skippedDoubleCount === 1 ? "" : "s"} left off — ${skippedDoubleLines.join("; ")}.`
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

  // Run the copy. `opts` carries the decisions: {} on the first pass (which asks
  // rather than writes if anything conflicts), { skipConflicts: true } /
  // { overrideReason } for acknowledged unavailability, and the parallel
  // { skipDoubleBookings: true } / { doubleBookingReason } for double-bookings.
  const runCopy = async (opts, overrodeCount) => {
    if (!windows || !scopeReady || busy) return;
    setBusy(true);
    setResult(null);
    try {
      const r = await copyWeekScoped(
        windows.sourceStart, windows.sourceEnd, windows.targetStart, windows.targetEnd,
        facilityIds, opts,
      );
      // Either guard still undecided → the engine wrote nothing. Show BOTH
      // panels at once (they can co-occur) so the scheduler answers everything
      // before a single row is created, rather than being asked twice.
      if (r.needsOverride || r.needsDoubleBookingDecision) {
        if (r.needsOverride) { setConflicts(r.conflicts || []); setDecision("skip"); }
        if (r.needsDoubleBookingDecision) { setDoubleBookings(r.doubleBookings || []); setDbDecision("skip"); }
        setSplitDays(r.splitDays || []);
        return;
      }
      await finish(r, overrodeCount);
    } catch (err) {
      console.error("[Scheduling] copy forward failed:", err);
      toast({ variant: "destructive", title: "Copy failed", description: err?.message || err?.details || String(err) });
    } finally {
      setBusy(false);
    }
  };

  // First pass: no decision. If any planned shift lands on an acknowledged
  // unavailable day, or would put a caregiver at two homes at overlapping times,
  // copyWeekScoped writes NOTHING and hands back the lists to choose from.
  const run = () => { clearDecisions(); return runCopy({}, 0); };

  // The unavailability half of the decision, exactly as before.
  const unavailOpts = () => {
    if (!conflicts?.length) return {};
    if (decision !== "override") return { skipConflicts: true };
    // chk_unavailability_override_reason on schedule_assignment requires >= 10
    // trimmed characters, so the floor is the table's, not this dialog's.
    if (!isValidOverrideReason(overrideReason)) {
      toast({
        variant: "destructive",
        title: "Reason required",
        description: `A reason of at least ${MIN_REASON_LEN} characters is required to schedule over an acknowledged unavailable day.`,
      });
      return null;
    }
    return { overrideReason: overrideReason.trim() };
  };

  // The double-booking half. Skip is the default: 57 of the 59 conflicting days
  // are the same caregiver on two homes with IDENTICAL live-in hours, which
  // cannot happen, and the duplicate is the thing that should never have been
  // written. Copying anyway is available and costs a recorded reason.
  const doubleOpts = () => {
    if (!doubleBookings?.length) return {};
    if (dbDecision !== "copy") return { skipDoubleBookings: true };
    if (!isValidOverrideReason(dbReason)) {
      toast({
        variant: "destructive",
        title: "Reason required",
        description: `A reason of at least ${MIN_REASON_LEN} characters is required to copy a double-booking forward.`,
      });
      return null;
    }
    return { doubleBookingReason: dbReason.trim() };
  };

  // Commit with whatever was chosen for each guard. A missing/short required
  // reason aborts before anything is written.
  const runWithDecisions = () => {
    const a = unavailOpts();
    if (a === null) return;
    const b = doubleOpts();
    if (b === null) return;
    const overrodeCount = a.overrideReason ? (conflicts || []).length : 0;
    return runCopy({ ...a, ...b }, overrodeCount);
  };

  // ── Footer state ────────────────────────────────────────────────────────────
  // One commit button covers BOTH guards, because both panels can be on screen
  // at once and asking twice would let half a decision be written. Its wording
  // states exactly what the click will do, and it turns amber the moment either
  // decision is "copy it anyway".
  const unavailCount = conflicts?.length || 0;
  const doubleCount = doubleBookings?.length || 0;
  const pendingDecision = unavailCount > 0 || doubleCount > 0;
  const overridingUnavail = unavailCount > 0 && decision === "override";
  const overridingDouble = doubleCount > 0 && dbDecision === "copy";
  const overriding = overridingUnavail || overridingDouble;
  const overrideReasonsOk =
    (!overridingUnavail || isValidOverrideReason(overrideReason)) &&
    (!overridingDouble || isValidOverrideReason(dbReason));
  const skipTotal =
    (unavailCount > 0 && decision === "skip" ? unavailCount : 0) +
    (doubleCount > 0 && dbDecision === "skip" ? doubleCount : 0);
  const commitLabel = overriding
    ? (skipTotal ? `Copy anyway — skip ${skipTotal}` : "Copy anyway")
    : `Skip ${skipTotal} — copy the rest`;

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

        {doubleBookings && !result && (
          <div className="rounded-md border border-red-300 bg-red-50 dark:bg-red-950/40 dark:border-red-800 p-3 text-sm">
            <div className="font-semibold text-red-900 dark:text-red-200 mb-1">
              {doubleBookings.length} shift{doubleBookings.length === 1 ? "" : "s"} would double-book a caregiver
            </div>
            <p className="text-xs text-red-800 dark:text-red-300 mb-2">
              These put the same caregiver at two homes at OVERLAPPING times — they
              cannot be in both. Nothing has been copied yet. A caregiver is paid
              one day rate per day, so a duplicate becomes a phantom missing
              timesheet or a second paid timecard for the same day.
            </p>
            <div className="max-h-40 overflow-y-auto rounded border border-red-200 dark:border-red-900 divide-y divide-red-100 dark:divide-red-950 bg-white/60 dark:bg-transparent mb-3">
              {doubleBookings.map((c, i) => (
                <div key={i} className="px-2 py-1 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-medium">{staffName(c)}</span>
                    <span className="text-muted-foreground">{formatDayISO(c.service_date)}</span>
                  </div>
                  {/* Both homes, always named — the whole decision is WHICH one
                      they are actually at, and it cannot be made from one name. */}
                  <div className="text-muted-foreground">
                    {homeName(c.facility_id)} · already at {(c.againstFacilityIds || []).map(homeName).join(", ")}
                  </div>
                </div>
              ))}
            </div>

            <Label className="text-xs">What should happen to these?</Label>
            <div className="mt-1 space-y-2">
              <label className="flex items-start gap-2 rounded border border-red-200 dark:border-red-900 bg-white/60 dark:bg-transparent p-2 cursor-pointer">
                <input
                  type="radio"
                  name="copy-forward-double-booking-decision"
                  className="mt-1"
                  checked={dbDecision === "skip"}
                  onChange={() => setDbDecision("skip")}
                  disabled={busy}
                />
                <span className="text-xs">
                  <span className="font-medium">Skip the duplicates — copy everything else</span>
                  <span className="block text-muted-foreground">
                    The duplicate is never created, so nothing is left behind and it
                    can never become a missing timesheet. The caregiver keeps the
                    shift they already hold that day.
                  </span>
                </span>
              </label>
              <label className="flex items-start gap-2 rounded border border-red-200 dark:border-red-900 bg-white/60 dark:bg-transparent p-2 cursor-pointer">
                <input
                  type="radio"
                  name="copy-forward-double-booking-decision"
                  className="mt-1"
                  checked={dbDecision === "copy"}
                  onChange={() => setDbDecision("copy")}
                  disabled={busy}
                />
                <span className="text-xs">
                  <span className="font-medium">Copy anyway — keep both shifts</span>
                  <span className="block text-muted-foreground">
                    Requires a reason, recorded on each duplicated shift.
                  </span>
                </span>
              </label>
            </div>

            {dbDecision === "copy" && (
              <div className="mt-2">
                <Label className="text-xs">Reason (required)</Label>
                <Textarea
                  rows={2}
                  value={dbReason}
                  onChange={(e) => setDbReason(e.target.value)}
                  placeholder="e.g. Confirmed with both homes — the second is a relief shift, hours to be corrected"
                  disabled={busy}
                />
                <div className="mt-1 flex items-center justify-between text-[11px]">
                  <span className="text-muted-foreground">Recorded on each duplicated shift.</span>
                  <span className={dbReason.trim().length < MIN_REASON_LEN ? "text-muted-foreground" : "text-emerald-600"}>
                    {dbReason.trim().length}/{MIN_REASON_LEN}
                  </span>
                </div>
              </div>
            )}
          </div>
        )}

        {/* Split days are NOT a conflict and never block. They are stated so the
            scheduler can see the copy understood the difference — a caregiver
            handing over mid-day (e.g. 7:00–13:00 at one home, 13:33–06:59 at the
            next) is ordinary operations and copies untouched. */}
        {splitDays.length > 0 && !result && (
          <div className="rounded-md border border-border bg-muted/50 p-2 text-xs">
            <span className="inline-flex items-center gap-1.5 font-medium">
              <Users className="h-3.5 w-3.5" />
              {splitDays.length} split day{splitDays.length === 1 ? "" : "s"} will be copied as-is
            </span>
            <span className="mt-0.5 block text-muted-foreground">
              Two homes, non-overlapping times — a legitimate mid-day handover, not
              a double-booking.
            </span>
          </div>
        )}

        {result && (() => {
          const found = result.found ?? result.copied + result.skipped;
          const nothing = found === 0;
          const skippedLines = result.skippedLines || [];
          const skippedDoubleLines = result.skippedDoubleLines || [];
          const splitLines = result.splitLines || [];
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

              {/* Named, one line per duplicate, both homes stated. A bare count
                  would leave the office guessing which home is now short. */}
              {skippedDoubleLines.length > 0 && (
                <div className="rounded-md border border-red-300 bg-red-50 dark:bg-red-950/40 dark:border-red-800 p-3 text-sm">
                  <div className="flex items-center gap-2 font-semibold text-red-900 dark:text-red-200">
                    <SkipForward className="h-4 w-4" />
                    Left off — would have double-booked
                  </div>
                  <ul className="mt-1 space-y-0.5 text-xs text-red-900 dark:text-red-200">
                    {skippedDoubleLines.map((line, i) => (<li key={i}>{line}</li>))}
                  </ul>
                  <p className="mt-1 text-[11px] text-red-800 dark:text-red-300">
                    Those shifts were not created — nothing was left behind, so none
                    of them can become a missing timesheet. Check which home each
                    caregiver is actually at before either day is worked.
                  </p>
                </div>
              )}

              {splitLines.length > 0 && (
                <div className="rounded-md border border-border bg-muted/50 p-2 text-xs">
                  <span className="inline-flex items-center gap-1.5 font-medium">
                    <Users className="h-3.5 w-3.5" />
                    {splitLines.length} split day{splitLines.length === 1 ? "" : "s"} copied as-is
                  </span>
                  <ul className="mt-1 space-y-0.5 text-muted-foreground">
                    {splitLines.map((line, i) => (<li key={i}>{line}</li>))}
                  </ul>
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
          {pendingDecision && !result ? (
            overriding ? (
              <Button
                className="bg-amber-600 hover:bg-amber-700 text-white"
                onClick={runWithDecisions}
                disabled={!caps.canManage || busy || !overrideReasonsOk}
              >
                {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                {commitLabel}
              </Button>
            ) : (
              <Button onClick={runWithDecisions} disabled={!caps.canManage || busy}>
                {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                {commitLabel}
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
