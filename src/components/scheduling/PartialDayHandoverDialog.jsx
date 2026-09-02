import React, { useEffect, useMemo, useState } from "react";
import { ArrowRightLeft, AlertTriangle, Loader2, Coffee, Lock, FileCheck2, MailWarning } from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useToast } from "@/components/ui/use-toast";
import { applyPartialDayHandover, getHandoverBlockers } from "@/lib/schedulingData";
import { sendLinkNow, linkSkipMessage } from "@/lib/timesheetLinkSend";
import { staffHasLiveLink } from "@/lib/schedulingIssues";
import { breakCollisions } from "@/lib/breakStagger";
import {
  handoverPlan, proposeBreaks, validateBreaks, validateHandoverTime, fmt12,
} from "@/lib/partialDayHandover";

// A stored instant → Pacific "HH:MM" for the time inputs / window maths.
const laHM = (ts) => {
  if (!ts) return "";
  const s = String(ts);
  const d = new Date(/[Zz]$|[+-]\d\d:?\d\d$/.test(s) ? s : `${s}Z`);
  if (isNaN(d.getTime())) return "";
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: "America/Los_Angeles", hour: "2-digit", minute: "2-digit", hour12: false,
  }).format(d);
};
const instantMs = (ts) => {
  if (!ts) return null;
  const s = String(ts);
  const t = new Date(/[Zz]$|[+-]\d\d:?\d\d$/.test(s) ? s : `${s}Z`).getTime();
  return isNaN(t) ? null : t;
};

// One editable break row set, always shown inside the caregiver's real window.
function BreakEditor({ title, windowLabel, breaks, onChange, disabled }) {
  const set = (i, key, value) => {
    const next = breaks.map((b, idx) => (idx === i ? { ...b, [key]: value } : b));
    onChange(next);
  };
  return (
    <div className="rounded-md border border-violet-200 bg-violet-50/50 p-2 dark:border-violet-500/30 dark:bg-violet-500/5">
      <div className="mb-1.5 flex items-center gap-1.5 text-xs font-medium">
        <Coffee className="h-3.5 w-3.5 text-amber-700" />
        {title}
        <span className="font-normal text-muted-foreground">· inside {windowLabel}</span>
      </div>
      {breaks.length === 0 && (
        <div className="text-xs text-muted-foreground">
          This leg is too short for a break. Add one below if the caregiver took one.
        </div>
      )}
      {breaks.map((b, i) => (
        <div key={i} className="mb-1 flex items-center gap-1">
          <span className="w-3 text-xs text-muted-foreground">{i + 1}</span>
          <Input type="time" className="w-[120px]" value={b.start || ""} disabled={disabled}
            onChange={(e) => set(i, "start", e.target.value)} />
          <span className="text-xs">–</span>
          <Input type="time" className="w-[120px]" value={b.end || ""} disabled={disabled}
            onChange={(e) => set(i, "end", e.target.value)} />
          <Button type="button" size="sm" variant="ghost" className="h-7 px-2 text-xs text-muted-foreground"
            disabled={disabled} onClick={() => onChange(breaks.filter((_, idx) => idx !== i))}>
            Remove
          </Button>
        </div>
      ))}
      {breaks.length < 3 && (
        <Button type="button" size="sm" variant="outline" className="mt-1 h-7 px-2 text-xs"
          disabled={disabled} onClick={() => onChange([...breaks, { start: "", end: "" }])}>
          Add a break
        </Button>
      )}
    </div>
  );
}

/**
 * PARTIAL DAY / HANDOVER — two caregivers split ONE day at ONE home.
 *
 * This is NOT the split-shift feature. That one is ONE caregiver across TWO
 * homes and explicitly refuses this case; it is untouched. This is the other
 * shape of the problem, and until now there was no way to record it: on Sat
 * Aug 1 2026 at Home 10, Merelisoni worked 7:00 AM–5:00 PM and Gabriela was
 * brought in urgently at 5:00 PM to cover 5:00 PM–6:59 AM, and the board showed
 * BOTH as full 7:00 AM–6:59 AM shifts. Two people on paper for the same hours is
 * wrong in an audit and wrong on the document each of them signs. It had to be
 * corrected by hand in SQL.
 *
 * PAY IS NOT AFFECTED. Both caregivers are paid a FULL DAY at their flat daily
 * rate no matter how the hours divide. Nothing in this dialog touches pay.
 *
 * The dialog asks ONE thing — what time the handover happened — then:
 *   • sets each caregiver's real hours either side of that moment;
 *   • requires a REASON, written onto both notes as the audit trail;
 *   • re-proposes breaks INSIDE each caregiver's own hours (a caregiver working
 *     5 PM–7 AM is never shown a 9:00 AM break) and pins them breaks_manual so
 *     the auto-stagger trigger cannot put the day pattern back;
 *   • offers to issue a caregiver link for anyone who has none yet — which is
 *     exactly the person this happens to, since they were added after the
 *     issuing window had already passed.
 *
 * It REFUSES, with the reason on screen, when either caregiver has already
 * submitted their hours or the pay period is locked.
 */
export default function PartialDayHandoverDialog({
  open,
  onOpenChange,
  home,
  day,
  rows = [],
  staffById = {},
  initialRowId = null,
  timesheetLinks = null,
  docNoun = "Timesheet",
  userId,
  onSaved,
}) {
  const { toast } = useToast();
  const [firstId, setFirstId] = useState("");
  const [secondId, setSecondId] = useState("");
  const [handoverTime, setHandoverTime] = useState("17:00");
  const [reason, setReason] = useState("");
  const [firstBreaks, setFirstBreaks] = useState([]);
  const [secondBreaks, setSecondBreaks] = useState([]);
  const [sendLinks, setSendLinks] = useState({});
  const [busy, setBusy] = useState(false);
  const [blockers, setBlockers] = useState(null); // null = still checking
  const [touchedBreaks, setTouchedBreaks] = useState(false);

  const nameOf = (row) =>
    (row?.staff_id && staffById[row.staff_id]?.name) || row?.source_name || "Unassigned";

  // Only rows with a real caregiver can hand over to one another — an empty slot
  // has nobody to divide the day between.
  const candidates = useMemo(
    () => (rows || []).filter((r) => r.staff_id).sort((a, b) => (a.slot || 0) - (b.slot || 0)),
    [rows],
  );

  const firstRow = candidates.find((r) => r.id === firstId) || null;
  const secondRow = candidates.find((r) => r.id === secondId) || null;

  // The day's normal window, read off the shifts themselves (earliest start,
  // latest end) rather than assumed — a home on a non-standard schedule divides
  // its own day correctly.
  const dayStartHM = useMemo(() => {
    const starts = candidates.map((r) => r.shift_start).filter(Boolean);
    if (!starts.length) return "07:00";
    return laHM(starts.slice().sort((a, b) => (instantMs(a) ?? 0) - (instantMs(b) ?? 0))[0]) || "07:00";
  }, [candidates]);
  const dayEndHM = useMemo(() => {
    const ends = candidates.map((r) => r.shift_end).filter(Boolean);
    if (!ends.length) return "06:59";
    return laHM(ends.slice().sort((a, b) => (instantMs(b) ?? 0) - (instantMs(a) ?? 0))[0]) || "06:59";
  }, [candidates]);

  const maxBreaks = Number.isFinite(home?.break_count) ? home.break_count : 3;
  const timeError = validateHandoverTime(handoverTime, dayStartHM, dayEndHM);
  // MEMOISED deliberately: the plan feeds an effect's dependency list, and a
  // fresh object on every render would re-seed the breaks on every render.
  const plan = useMemo(
    () => (validateHandoverTime(handoverTime, dayStartHM, dayEndHM)
      ? null
      : handoverPlan({ dayStartHM, dayEndHM, handoverHM: handoverTime, maxBreaks })),
    [handoverTime, dayStartHM, dayEndHM, maxBreaks],
  );

  // Seed the form each time the dialog opens on a cell. The clicked chip becomes
  // the FIRST caregiver when the order isn't otherwise obvious; slot order is the
  // default, and the user can swap either side.
  useEffect(() => {
    if (!open) return;
    if (candidates.length < 2) return;
    const seedFirst = candidates.find((r) => r.id === initialRowId) || candidates[0];
    const seedSecond = candidates.find((r) => r.id !== seedFirst.id);
    setFirstId(seedFirst.id);
    setSecondId(seedSecond ? seedSecond.id : "");
    setHandoverTime("17:00");
    setReason("");
    setSendLinks({});
    setTouchedBreaks(false);
    setBlockers(null);
  }, [open, candidates, initialRowId]);

  // Re-propose breaks whenever the window moves, until the user edits them by
  // hand — then their values are left alone.
  useEffect(() => {
    if (!open || !plan || touchedBreaks) return;
    setFirstBreaks(proposeBreaks(plan.first.startHM, plan.first.endHM, maxBreaks));
    setSecondBreaks(proposeBreaks(plan.second.startHM, plan.second.endHM, maxBreaks));
  }, [open, handoverTime, dayStartHM, dayEndHM, maxBreaks, touchedBreaks, plan]);

  // Guard check against the live database: a submitted timecard or a locked pay
  // period. Runs when the dialog opens so the reason is on screen BEFORE anyone
  // types a word, rather than surfacing as a failed save.
  useEffect(() => {
    if (!open || !firstRow || !secondRow) return;
    let cancelled = false;
    setBlockers(null);
    getHandoverBlockers({
      rows: [firstRow, secondRow],
      serviceDate: day?.iso,
      nameFor: nameOf,
    })
      .then((res) => { if (!cancelled) setBlockers(res.blockers); })
      .catch((err) => {
        console.error("[Scheduling] handover guard check failed:", err);
        if (!cancelled) setBlockers([{ kind: "check_failed", message: `Couldn't confirm this day is safe to change (${err?.message || err}). Refresh and try again.` }]);
      });
    return () => { cancelled = true; };
  }, [open, firstRow?.id, secondRow?.id, day?.iso]);

  const firstBreakError = plan ? validateBreaks(firstBreaks, plan.first.startHM, plan.first.endHM) : null;
  const secondBreakError = plan ? validateBreaks(secondBreaks, plan.second.startHM, plan.second.endHM) : null;

  // A third caregiver on the day is still governed by the collision rule (a 1-3
  // caregiver home must never read as unattended). The two handing over are not
  // on site at the same time, so their windows are compared only against OTHERS.
  const collisionWarning = useMemo(() => {
    if (!plan) return null;
    const others = (rows || []).filter((r) => r.id !== firstId && r.id !== secondId);
    if (!others.length) return null;
    const hits = [
      ...breakCollisions(firstBreaks, others, staffById),
      ...breakCollisions(secondBreaks, others, staffById),
    ];
    if (!hits.length) return null;
    const h = hits[0];
    return `${h.window} overlaps ${h.name}'s break (${h.otherWindow}). Check the home is still covered.`;
  }, [plan, rows, firstId, secondId, firstBreaks, secondBreaks, staffById]);

  // Who has no live caregiver link yet. Gabriela had none — she was added after
  // the issuing window, which is precisely when this feature gets used.
  // Scoped to the caregiver ON the row, not to the shift: a live link left behind
  // by whoever previously held this shift is not theirs, and treating it as theirs
  // is exactly the gap this dialog is used to close. See timesheetLinkKey.
  const missingLink = (row) => {
    if (!row?.staff_id || !timesheetLinks) return false;
    return !staffHasLiveLink(timesheetLinks, row);
  };

  const hardBlocked = !!(blockers && blockers.length);
  const canSave =
    candidates.length >= 2 && firstRow && secondRow && firstRow.id !== secondRow.id
    && !timeError && !firstBreakError && !secondBreakError
    && reason.trim().length > 0 && !hardBlocked && blockers !== null && !busy;

  const save = async () => {
    if (!canSave) return;
    setBusy(true);
    try {
      await applyPartialDayHandover({
        serviceDate: day.iso,
        first: firstRow,
        second: secondRow,
        handoverTime,
        reason,
        firstBreaks,
        secondBreaks,
        userId,
        nameFor: nameOf,
      });
      toast({
        title: "Partial day recorded",
        description: `${nameOf(firstRow)} ${plan.first.label} · ${nameOf(secondRow)} ${plan.second.label}`,
      });

      // Links are issued AFTER the times are written, so the grace trigger stamps
      // valid_until from the caregiver's REAL shift end.
      for (const row of [firstRow, secondRow]) {
        if (!sendLinks[row.id]) continue;
        try {
          const res = await sendLinkNow(row.id);
          if ((res?.sent ?? 0) >= 1) {
            toast({ title: `${docNoun} link sent`, description: `Sent to ${nameOf(row)}.` });
          } else {
            toast({ title: `${docNoun} link not sent`, description: linkSkipMessage(res?.reason ?? res?.results?.[0]?.skipped, docNoun) });
          }
        } catch (err) {
          console.error("[Scheduling] handover link send failed:", err);
          toast({ variant: "destructive", title: `Couldn't send ${nameOf(row)}'s ${docNoun} link`, description: err?.message || String(err) });
        }
      }

      if (onSaved) await onSaved();
      onOpenChange(false);
    } catch (err) {
      console.error("[Scheduling] partial day handover failed:", err);
      toast({
        variant: "destructive",
        title: err?.code === "TIMECARD_EXISTS" ? "Hours already submitted"
          : err?.code === "PERIOD_LOCKED" ? "Pay period is locked"
          : "Couldn't record the handover",
        description: err?.message || err?.details || String(err),
      });
    } finally {
      setBusy(false);
    }
  };

  if (!home || !day) return null;

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!busy) onOpenChange(o); }}>
      <DialogContent className="flex max-h-[85dvh] max-w-lg flex-col overflow-hidden">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <ArrowRightLeft className="h-4 w-4 text-indigo-600" /> Partial day / handover
          </DialogTitle>
          <DialogDescription>
            H{home.home_number} {home.name} · {day.dow} {day.label}
          </DialogDescription>
        </DialogHeader>

        <div className="-mr-2 min-h-0 flex-1 space-y-3 overflow-y-auto pr-2">
          {candidates.length < 2 ? (
            <div className="rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-800">
              A handover needs <strong>two</strong> caregivers assigned to this home on this day. Assign
              the second caregiver first, then record the handover.
            </div>
          ) : (
            <>
              {/* Pay reassurance — stated first, because this is the question the
                  office asks every time and the answer is always the same. */}
              <div className="rounded-md bg-indigo-50 p-2.5 text-xs text-indigo-900 dark:bg-indigo-500/10 dark:text-indigo-200">
                Both caregivers are still paid a <strong>full day</strong> at their normal daily rate,
                however the hours divide. This records <strong>what actually happened</strong> — it does
                not change anyone's pay.
              </div>

              {/* Hard blocks — say why, never fail silently. */}
              {hardBlocked && blockers.map((b, i) => (
                <div key={i} className="flex items-start gap-1.5 rounded-md border border-red-300 bg-red-50 p-2 text-xs text-red-800 dark:border-red-500/40 dark:bg-red-500/10 dark:text-red-200">
                  {b.kind === "period_locked" ? <Lock className="mt-0.5 h-3.5 w-3.5 shrink-0" /> : <FileCheck2 className="mt-0.5 h-3.5 w-3.5 shrink-0" />}
                  <span>{b.message}</span>
                </div>
              ))}
              {blockers === null && (
                <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
                  <Loader2 className="h-3 w-3 animate-spin" /> Checking this day can still be changed…
                </div>
              )}

              {/* Who worked which half */}
              <div className="grid gap-3 sm:grid-cols-2">
                <div>
                  <Label className="text-xs text-muted-foreground">Started the day</Label>
                  <Select value={firstId} disabled={busy || hardBlocked}
                    onValueChange={(v) => { setFirstId(v); if (v === secondId) setSecondId(""); }}>
                    <SelectTrigger><SelectValue placeholder="First caregiver" /></SelectTrigger>
                    <SelectContent>
                      {candidates.map((r) => (<SelectItem key={r.id} value={r.id}>{nameOf(r)}</SelectItem>))}
                    </SelectContent>
                  </Select>
                </div>
                <div>
                  <Label className="text-xs text-muted-foreground">Took over</Label>
                  <Select value={secondId} disabled={busy || hardBlocked} onValueChange={setSecondId}>
                    <SelectTrigger><SelectValue placeholder="Second caregiver" /></SelectTrigger>
                    <SelectContent>
                      {candidates.filter((r) => r.id !== firstId).map((r) => (
                        <SelectItem key={r.id} value={r.id}>{nameOf(r)}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              </div>

              {/* The one question this dialog asks */}
              <div>
                <Label className="text-xs text-muted-foreground">What time did the handover happen?</Label>
                <div className="flex items-center gap-2">
                  <Input type="time" className="w-[130px]" value={handoverTime} disabled={busy || hardBlocked}
                    onChange={(e) => { setHandoverTime(e.target.value); setTouchedBreaks(false); }} />
                  <span className="text-xs text-muted-foreground">
                    the day runs {fmt12(dayStartHM)} – {fmt12(dayEndHM)}
                  </span>
                </div>
              </div>

              {timeError && (
                <div className="flex items-start gap-1.5 rounded-md border border-red-300 bg-red-50 p-2 text-xs text-red-700">
                  <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  <span>{timeError}</span>
                </div>
              )}

              {/* The resulting hours, spelled out */}
              {plan && firstRow && secondRow && (
                <div className="rounded-md border border-border bg-muted/40 p-2 text-xs">
                  <div className="flex items-center justify-between gap-2 py-0.5">
                    <span className="font-medium">{nameOf(firstRow)}</span>
                    <span className="tabular-nums">{plan.first.label}</span>
                  </div>
                  <div className="flex items-center justify-between gap-2 py-0.5">
                    <span className="font-medium">{nameOf(secondRow)}</span>
                    <span className="tabular-nums">{plan.second.label}</span>
                  </div>
                </div>
              )}

              {/* The audit trail — required */}
              <div>
                <Label className="text-xs text-muted-foreground">Why did the day get divided? (required)</Label>
                <Textarea rows={2} className="min-h-[38px]" value={reason} disabled={busy || hardBlocked}
                  placeholder="e.g. brought in urgently at 5:00 PM — nobody else was available"
                  onChange={(e) => setReason(e.target.value)} />
                <p className="mt-1 text-[11px] text-muted-foreground">
                  Recorded on both shifts as “PARTIAL DAY / HANDOVER at {fmt12(handoverTime) || "—"} — …”.
                  This is the audit record.
                </p>
              </div>

              {/* Breaks, inside each caregiver's real hours */}
              {plan && firstRow && secondRow && (
                <div className="space-y-2">
                  <BreakEditor
                    title={nameOf(firstRow)}
                    windowLabel={plan.first.label}
                    breaks={firstBreaks}
                    disabled={busy || hardBlocked}
                    onChange={(b) => { setTouchedBreaks(true); setFirstBreaks(b); }}
                  />
                  {firstBreakError && (
                    <div className="text-xs text-red-700">{firstBreakError}</div>
                  )}
                  <BreakEditor
                    title={nameOf(secondRow)}
                    windowLabel={plan.second.label}
                    breaks={secondBreaks}
                    disabled={busy || hardBlocked}
                    onChange={(b) => { setTouchedBreaks(true); setSecondBreaks(b); }}
                  />
                  {secondBreakError && (
                    <div className="text-xs text-red-700">{secondBreakError}</div>
                  )}
                  {collisionWarning && (
                    <div className="flex items-start gap-1.5 rounded border border-amber-300 bg-amber-50 p-1.5 text-[11px] text-amber-800">
                      <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                      <span>{collisionWarning}</span>
                    </div>
                  )}
                  <p className="text-[11px] text-muted-foreground">
                    These are saved as hand-set breaks so the automatic stagger cannot move them back
                    into hours the caregiver did not work.
                  </p>
                </div>
              )}

              {/* Links — the person this happens to usually has none yet */}
              {[firstRow, secondRow].filter(Boolean).filter(missingLink).length > 0 && !hardBlocked && (
                <div className="rounded-md border border-dashed border-amber-300 bg-amber-50/60 p-2 dark:border-amber-500/30 dark:bg-amber-500/5">
                  <div className="mb-1 flex items-center gap-1.5 text-xs font-medium">
                    <MailWarning className="h-3.5 w-3.5 text-amber-700" />
                    No {docNoun.toLowerCase()} link issued yet
                  </div>
                  {[firstRow, secondRow].filter(Boolean).filter(missingLink).map((row) => (
                    <label key={row.id} className="flex items-start gap-1.5 text-xs">
                      <input
                        type="checkbox"
                        className="mt-0.5"
                        checked={!!sendLinks[row.id]}
                        disabled={busy}
                        onChange={(e) => setSendLinks({ ...sendLinks, [row.id]: e.target.checked })}
                      />
                      <span>Send {nameOf(row)} their {docNoun.toLowerCase()} link once this is saved.</span>
                    </label>
                  ))}
                  <p className="mt-1 text-[11px] text-muted-foreground">
                    Sent after the hours are saved, so the link covers the shift they actually worked.
                  </p>
                </div>
              )}
            </>
          )}
        </div>

        <DialogFooter className="gap-2">
          <Button type="button" variant="outline" disabled={busy} onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          {candidates.length >= 2 && (
            <Button type="button" disabled={!canSave} onClick={save}>
              {busy && <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" />}
              Record partial day
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
