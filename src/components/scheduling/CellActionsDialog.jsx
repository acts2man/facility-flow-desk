import { getLlcTrainingStatus, shouldAskIsTraining } from "@/lib/staffOnboardingApi";
import React, { useEffect, useState } from "react";
import { Check, Lock, LockOpen, Trash2, AlertTriangle, Plus, Loader2, PhoneOff, Clock, UserX, X, Split, Coffee, Pin, RotateCcw, GraduationCap, ArrowRightLeft } from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { useToast } from "@/components/ui/use-toast";
import StaffPicker from "@/components/scheduling/StaffPicker";
import {
  createAssignment,
  reassignCellStaff,
  setLeadNote,
  setCellConfirmed,
  setCellLocked,
  setCellAck,
  setCellBreaksManual,
  clearCellBreaksManual,
  setCellTrainee,
  setTraineeForRemainingShifts,
  plannedShiftWindow,
} from "@/lib/schedulingData";
import { breakCollisions } from "@/lib/breakStagger";
import { evaluateShiftHours, siblingCoverage, isCancelledShift } from "@/lib/schedulingIssues";
import { MAX_SLOTS } from "@/lib/schedulingConstants";

// Returned by a writer that deliberately wrote nothing — today, one whose
// approved-unavailability override the user declined. onWrite treats it as "no
// change, already explained": no success toast, no refetch, no error.
const SKIPPED = Symbol("write-skipped");

// Postgres `time` comes back "HH:MM:SS"; <input type=time> wants "HH:MM".
const toTimeInput = (v) => (v ? String(v).slice(0, 5) : "");
const fromTimeInput = (v) => (v && v.trim() ? v.trim() : null);
// A stored `time` value ("HH:MM:SS" | "HH:MM") as compact "H:MM".
const fmtBreak = (v) => { const [h, m] = String(v).split(":"); return `${Number(h)}:${m}`; };
// Compact "Jul 25, 3:12 PM" for the override audit line.
const fmtWhen = (ts) => { if (!ts) return ""; const s = String(ts).endsWith("Z") || String(ts).includes("+") ? ts : ts + "Z"; const d = new Date(s); return isNaN(d) ? "" : d.toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }); };

// Current attendance state of a cell, as a small badge.
function ackBadge(row) {
  if (row.exception_type === "no_call_no_show")
    return { cls: "bg-red-600 text-white", label: "No-call-no-show (office)" };
  switch (row.ack_status) {
    case "confirmed":
      return { cls: "bg-emerald-100 text-emerald-800", label: "Confirmed" };
    case "late":
      return {
        cls: "bg-yellow-100 text-yellow-800",
        label: `Late${row.expected_arrival ? ` — expected ${toTimeInput(row.expected_arrival)}` : ""}`,
      };
    case "absent":
      return { cls: "bg-amber-100 text-amber-800", label: `Absent${row.absence_reason ? ` — ${row.absence_reason}` : ""}` };
    default:
      return { cls: "bg-slate-100 text-slate-600", label: "No response yet" };
  }
}

// Office attendance recorder (BUILD 2). Writes the SAME ack fields a caregiver's
// emailed link writes, via setCellAck. Late needs an expected arrival; Absent /
// No-show take an optional reason. All writes go through the parent onWrite so
// errors toast and the grid refreshes.
function AttendancePanel({ row, editable, busy, onWrite }) {
  const [mode, setMode] = useState(null); // null | 'late' | 'absent' | 'no_show'
  const [arrival, setArrival] = useState(toTimeInput(row.expected_arrival) || "07:00");
  const [reason, setReason] = useState("");

  const write = (payload, msg) =>
    onWrite(() => setCellAck(row.id, payload), msg).then(() => { setMode(null); setReason(""); });

  const badge = ackBadge(row);

  return (
    <div className="mt-2 rounded-md border border-dashed border-border p-2">
      <div className="mb-2 flex items-center justify-between gap-2">
        <Label className="text-xs text-muted-foreground">Attendance</Label>
        <span className={`rounded px-1.5 py-0.5 text-xs ${badge.cls}`}>{badge.label}</span>
      </div>

      {editable && (
        <>
          <div className="flex flex-wrap gap-1.5">
            <Button type="button" size="sm" variant="outline" disabled={busy}
              onClick={() => write({ ack_status: "confirmed" }, "Marked confirmed")}>
              <Check className="mr-1 h-3.5 w-3.5" /> Confirmed
            </Button>
            <Button type="button" size="sm" variant={mode === "late" ? "secondary" : "outline"} disabled={busy}
              onClick={() => setMode(mode === "late" ? null : "late")}>
              <Clock className="mr-1 h-3.5 w-3.5" /> Late
            </Button>
            <Button type="button" size="sm" variant={mode === "absent" ? "secondary" : "outline"} disabled={busy}
              onClick={() => setMode(mode === "absent" ? null : "absent")}>
              <UserX className="mr-1 h-3.5 w-3.5" /> Absent
            </Button>
            <Button type="button" size="sm" variant={mode === "no_show" ? "secondary" : "outline"}
              className="text-red-700" disabled={busy}
              onClick={() => setMode(mode === "no_show" ? null : "no_show")}>
              <PhoneOff className="mr-1 h-3.5 w-3.5" /> No-call-no-show
            </Button>
            {(row.ack_status || row.exception_type === "no_call_no_show") && (
              <Button type="button" size="sm" variant="ghost" className="text-muted-foreground" disabled={busy}
                onClick={() => write({ ack_status: null }, "Attendance cleared")}>
                <X className="mr-1 h-3.5 w-3.5" /> Clear
              </Button>
            )}
          </div>

          {mode === "late" && (
            <div className="mt-2 flex items-center gap-2">
              <Label className="text-xs text-muted-foreground">Expected arrival</Label>
              <Input type="time" className="w-[120px]" value={arrival}
                onChange={(e) => setArrival(e.target.value)} />
              <Button type="button" size="sm" disabled={busy || !arrival}
                onClick={() => write({ ack_status: "late", expected_arrival: fromTimeInput(arrival) }, "Marked late")}>
                Save
              </Button>
            </div>
          )}

          {(mode === "absent" || mode === "no_show") && (
            <div className="mt-2 flex items-center gap-2">
              <Input
                placeholder={mode === "absent" ? "Reason for absence…" : "Note (optional)…"}
                value={reason}
                onChange={(e) => setReason(e.target.value)}
              />
              <Button type="button" size="sm" disabled={busy || (mode === "absent" && !reason.trim())}
                onClick={() =>
                  write(
                    { ack_status: mode, absence_reason: reason },
                    mode === "absent" ? "Marked absent" : "Marked no-call-no-show",
                  )
                }>
                Save
              </Button>
            </div>
          )}
        </>
      )}
    </div>
  );
}

// Lowest unused slot 1..MAX_SLOTS for this cell, or 0 when full.
function nextFreeSlot(rows) {
  const used = new Set(rows.map((r) => r.slot));
  for (let s = 1; s <= MAX_SLOTS; s++) if (!used.has(s)) return s;
  return 0;
}

function AssignmentRow({ row, staffList, staffById, caps, userEmail, userId, siblings = [], warned, onWrite, busy, onMarkSplit, onMarkHandover, periodEnd, onChanged, withUnavailabilityOverride, confirmNotDoubleBooked, confirmSwap, onRequestRemove }) {
  // Removing a shift is destructive with no undo, and the confirmation that
  // gates it belongs to the PAGE (RemoveShiftConfirmDialog), not to this
  // dialog. There used to be a second, inline confirmation here with its own
  // wording and its own idea of what a removal costs — and it asked neither
  // whether the caregiver's document should be cancelled nor whether they had
  // already submitted. Two removal paths meant two answers to the same
  // question; the trash button now opens the one dialog.
  const { toast } = useToast();

  // ── Trainee toggle (per shift) ──────────────────────────────────────────────
  // Optimistic: the pill flips immediately and reverts if the write fails.
  // is_trainee is a visual/operational marker only — never wired to pay/rates.
  const [traineeOn, setTraineeOn] = useState(!!row.is_trainee);
  useEffect(() => { setTraineeOn(!!row.is_trainee); }, [row.is_trainee]);
  const [applyRemaining, setApplyRemaining] = useState(false);
  const [traineeBusy, setTraineeBusy] = useState(false);
  // "Is this a training?": asked when this person has never worked at this company and has not finished
  // the initial 40 hours there. Read-only lookup; any refusal or unknown answer shows nothing.
  const [llcStatus, setLlcStatus] = useState(null);
  useEffect(() => {
    let live = true;
    if (!row.staff_id || !row.facility_id) { setLlcStatus(null); return undefined; }
    getLlcTrainingStatus(row.staff_id, row.facility_id).then((r) => { if (live) setLlcStatus(r.ok ? r.data : null); });
    return () => { live = false; };
  }, [row.staff_id, row.facility_id]);

  const toggleTrainee = async () => {
    if (traineeBusy) return;
    const next = !traineeOn;
    setTraineeOn(next); // optimistic
    setTraineeBusy(true);
    try {
      // "Apply to remaining shifts" bulk-writes (staff_id, facility_id) from this
      // shift's date through the pay period end. Only valid when the shift falls
      // on/inside the period; otherwise fall back to a single-row write so the
      // clicked shift always flips.
      const canBulk = applyRemaining && periodEnd && row.service_date <= periodEnd;
      if (canBulk) {
        const n = await setTraineeForRemainingShifts({
          staff_id: row.staff_id,
          facility_id: row.facility_id,
          fromDateISO: row.service_date,
          periodEndISO: periodEnd,
          isTrainee: next,
        });
        toast({ title: next ? `Marked trainee — ${n} shift${n === 1 ? "" : "s"}` : `Trainee cleared — ${n} shift${n === 1 ? "" : "s"}` });
      } else {
        await setCellTrainee(row.id, next);
        toast({ title: next ? "Marked as trainee" : "Trainee cleared" });
      }
      if (onChanged) await onChanged();
    } catch (err) {
      console.error("[Scheduling] trainee toggle failed:", err);
      setTraineeOn(!next); // revert on error
      toast({ variant: "destructive", title: "Couldn’t update trainee", description: err?.message || err?.details || String(err) });
    } finally {
      setTraineeBusy(false);
    }
  };
  const [leadNote, setLeadNoteVal] = useState(row.lead_note || "");
  // Breaks auto-stagger by slot; a scheduler can PIN one person's window with a
  // reason (breaks_manual=true) so the trigger stops overwriting it.
  const isManual = !!row.breaks_manual;
  const breakWins = [
    [row.break_1_start, row.break_1_end],
    [row.break_2_start, row.break_2_end],
    [row.break_3_start, row.break_3_end],
  ]
    .map(([s, e]) => (s && e ? `${fmtBreak(s)}–${fmtBreak(e)}` : null))
    .filter(Boolean);

  // A CANCELLED shift is read-only here, for everyone. It is not work: there is
  // nothing to confirm, lock, reassign, mark as a trainee, split, hand over,
  // break-plan or send a link for. The row stays in the dialog so its note — who
  // cancelled it and why — is readable. Status itself is never written from this
  // screen; nothing about how a shift comes to be cancelled changes.
  const cancelled = isCancelledShift(row);
  const lockedOut = row.locked && !caps.isAdmin; // locked & not admin → read-only
  const editable = caps.canManage && !lockedOut && !cancelled;

  // ── Manual break override editor ──────────────────────────────────────────
  const [editBreaks, setEditBreaks] = useState(false);
  const [bw, setBw] = useState({
    b1s: toTimeInput(row.break_1_start), b1e: toTimeInput(row.break_1_end),
    b2s: toTimeInput(row.break_2_start), b2e: toTimeInput(row.break_2_end),
    b3s: toTimeInput(row.break_3_start), b3e: toTimeInput(row.break_3_end),
  });
  const [breakReason, setBreakReason] = useState(row.breaks_manual_reason || "");
  const [pendingWarn, setPendingWarn] = useState(null); // 4+ overlap message awaiting "Save anyway"
  const dayCount = siblings.length + 1; // caregivers on this home-day, incl. this row
  const overrideBy = row.breaks_manual_by && userId && row.breaks_manual_by === userId ? (userEmail || "you") : (row.breaks_manual_by ? "office" : "");

  const saveBreaks = (force = false) => {
    const proposed = [
      { start: bw.b1s, end: bw.b1e },
      { start: bw.b2s, end: bw.b2e },
      { start: bw.b3s, end: bw.b3e },
    ].filter((w) => w.start && w.end);
    if (!proposed.length) { toast({ variant: "destructive", title: "Enter at least one break", description: "Set a start and end time for each break you want to pin." }); return; }
    if (proposed.some((w) => w.end <= w.start)) { toast({ variant: "destructive", title: "Check the times", description: "Each break's end must be after its start." }); return; }
    if (!breakReason.trim()) { toast({ variant: "destructive", title: "Reason required", description: "Say why this break is hand-set (e.g. medical appointment)." }); return; }
    // COLLISION CHECK — never leave a 1-3 caregiver home unattended on paper.
    const hits = breakCollisions(proposed, siblings, staffById);
    if (hits.length) {
      const h = hits[0];
      if (dayCount <= 3) {
        toast({ variant: "destructive", title: "Break overlaps coverage",
          description: `${h.window} overlaps ${h.name}'s break (${h.otherWindow}). At a ${dayCount}-caregiver home the day can't be left uncovered — pick a non-overlapping time.` });
        return;
      }
      if (!force) { setPendingWarn(`${h.window} overlaps ${h.name}'s break (${h.otherWindow}). Sharing is allowed at a ${dayCount}-caregiver home because coverage still holds.`); return; }
    }
    onWrite(() => setCellBreaksManual(row.id, {
      breaks: {
        break_1_start: fromTimeInput(bw.b1s), break_1_end: fromTimeInput(bw.b1e),
        break_2_start: fromTimeInput(bw.b2s), break_2_end: fromTimeInput(bw.b2e),
        break_3_start: fromTimeInput(bw.b3s), break_3_end: fromTimeInput(bw.b3e),
      },
      reason: breakReason.trim(),
      userId,
    }), "Break override saved");
    setEditBreaks(false); setPendingWarn(null);
  };
  const confirmed = !!row.confirmed_at;
  const staff = row.staff_id ? staffById[row.staff_id] : null;
  const label = staff ? staff.name : row.source_name || "Unassigned";
  // Non-standard hours (late start / early end) — the exact window, in red, so
  // the detail view shows what the board chip flagged. null for standard shifts.
  // Judged WITH the cell's other rows, so a partial-day handover reads as a
  // divided day (indigo) rather than as a hole in the roster (red).
  // Non-standard hours is a detector output and a cancelled shift is excluded
  // from the detectors, so the badge is suppressed here too.
  const hrs = cancelled ? null : evaluateShiftHours(row, siblingCoverage(row, siblings));

  return (
    <div
      className={`rounded-md border p-3 ${
        cancelled
          ? "border-dashed border-slate-300 bg-muted/40 dark:border-slate-600"
          : warned ? "border-red-300 bg-red-50" : "border-border"
      }`}
    >
      {cancelled && (
        <div className="mb-2 rounded-md border-l-4 border-slate-400 bg-muted px-3 py-2">
          <p className="text-sm font-semibold">Cancelled — this shift is closed</p>
          <p className="mt-0.5 text-xs text-muted-foreground">
            It is not counted in any issue, coverage figure or total, and no
            timesheet link will be issued for it. Nothing can be changed here.
          </p>
          {row.note && (
            <p className="mt-1.5 whitespace-pre-wrap text-xs text-foreground">{row.note}</p>
          )}
        </div>
      )}
      <div className="mb-2 flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-sm font-medium">
          <span className="rounded bg-muted px-1.5 py-0.5 text-xs">Slot {row.slot}</span>
          {cancelled && (
            <span className="rounded bg-slate-500 px-1.5 py-0.5 text-[10px] font-bold uppercase leading-none text-white dark:bg-slate-600">
              Cancelled
            </span>
          )}
          {confirmed && (
            <span className="flex items-center gap-1 text-xs text-emerald-700">
              <Check className="h-3 w-3" /> Confirmed
              {row.confirmed_by ? ` · ${row.confirmed_by}` : ""}
            </span>
          )}
          {row.locked && (
            <span className="flex items-center gap-1 text-xs text-muted-foreground">
              <Lock className="h-3 w-3" /> Locked
            </span>
          )}
          {row.split_group_id && (
            <span className="flex items-center gap-1 rounded bg-purple-100 px-1.5 py-0.5 text-xs text-purple-700 dark:bg-purple-500/15 dark:text-purple-300">
              <Split className="h-3 w-3" /> Split{row.is_pay_home ? " · pay home" : ""}
            </span>
          )}
          {hrs && (hrs.handover ? (
            <span
              title={`Partial day / handover — this caregiver worked ${hrs.timesLabel}. Another caregiver on this cell covers the rest of the day.`}
              className="flex items-center gap-1 rounded bg-indigo-100 px-1.5 py-0.5 text-xs font-medium text-indigo-800 dark:bg-indigo-500/15 dark:text-indigo-300"
            >
              <ArrowRightLeft className="h-3 w-3" /> {hrs.timesLabel}
            </span>
          ) : (
            <span
              title={`Standard live-in shift is 7:00 AM–6:59 AM next day.${hrs.coverageGap ? ` This shift leaves the ${hrs.coverageGap}.` : ""}`}
              className="flex items-center gap-1 rounded bg-red-100 px-1.5 py-0.5 text-xs font-medium text-red-700 dark:bg-red-500/15 dark:text-red-300"
            >
              <Clock className="h-3 w-3" /> {hrs.timesLabel}
            </span>
          ))}
        </div>
        <div className="flex items-center gap-1">
          {editable && row.staff_id && onMarkSplit && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="text-purple-700 hover:text-purple-800 dark:text-purple-300"
              disabled={busy}
              title="Mark this caregiver's day as a split across two homes"
              onClick={() => onMarkSplit(row)}
            >
              <Split className="mr-1 h-3.5 w-3.5" />
              {row.split_group_id ? "Edit split" : "Split"}
            </Button>
          )}
          {/* PARTIAL DAY / HANDOVER — a different problem from the Split beside
              it. Split = ONE caregiver across TWO homes. This = TWO caregivers
              dividing ONE day at THIS home, which is why it only appears once
              somebody else is on the cell. Never affects pay. */}
          {editable && row.staff_id && onMarkHandover && siblings.some((s) => s.staff_id) && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="text-indigo-700 hover:text-indigo-800 dark:text-indigo-300"
              disabled={busy}
              title="Two caregivers split this day at this home — record the handover time"
              onClick={() => onMarkHandover(row)}
            >
              <ArrowRightLeft className="mr-1 h-3.5 w-3.5" />
              Handover
            </Button>
          )}
          {editable && (
            <>
              <Button
                type="button"
                size="sm"
                variant={confirmed ? "secondary" : "outline"}
                disabled={busy}
                onClick={() =>
                  onWrite(
                    () =>
                      setCellConfirmed(row.id, {
                        confirmed: !confirmed,
                        confirmed_by: userEmail,
                      }),
                    confirmed ? "Shift un-confirmed" : "Shift confirmed",
                  )
                }
              >
                <Check className="mr-1 h-3.5 w-3.5" />
                {confirmed ? "Unconfirm" : "Confirm"}
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={busy}
                onClick={() =>
                  onWrite(
                    () => setCellLocked(row.id, !row.locked),
                    row.locked ? "Cell unlocked" : "Cell locked",
                  )
                }
              >
                {row.locked ? (
                  <LockOpen className="h-3.5 w-3.5" />
                ) : (
                  <Lock className="h-3.5 w-3.5" />
                )}
              </Button>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                className="text-red-600 hover:text-red-700"
                disabled={busy}
                title="Remove from this shift"
                onClick={() => onRequestRemove?.(row)}
              >
                <Trash2 className="h-3.5 w-3.5" />
              </Button>
            </>
          )}
        </div>
      </div>

      {warned && (
        <div className="mb-2 flex items-center gap-1 text-xs text-red-700">
          <AlertTriangle className="h-3.5 w-3.5" />
          Double-booked in the same LLC on this day — review to avoid double-pay.
        </div>
      )}

      {/* Trainee toggle — per shift, optimistic. Only for a linked caregiver
          (the bulk "remaining shifts" option keys on staff_id). Marker only:
          never affects pay, rates, or payout. */}
      {editable && row.staff_id && (
        <div className="mb-2 rounded-md border border-dashed border-amber-300 bg-amber-50/60 p-2 dark:border-amber-500/30 dark:bg-amber-500/5">
          <div className="flex items-center justify-between gap-2">
            <span className="flex items-center gap-1.5 text-sm font-medium">
              <GraduationCap className="h-4 w-4 text-orange-600" /> Trainee
              {traineeOn && (
                <span className="rounded bg-orange-500 px-1.5 py-0.5 text-[10px] font-bold uppercase leading-none text-white">
                  Trainee
                </span>
              )}
            </span>
            <button
              type="button"
              role="switch"
              aria-checked={traineeOn}
              aria-label="Mark this shift as a trainee shift"
              disabled={busy || traineeBusy}
              onClick={toggleTrainee}
              className={[
                "relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors focus:outline-none focus:ring-2 focus:ring-orange-400 focus:ring-offset-1 disabled:opacity-50",
                traineeOn ? "bg-orange-500" : "bg-muted-foreground/30",
              ].join(" ")}
            >
              <span
                className={[
                  "inline-block h-4 w-4 transform rounded-full bg-white shadow transition-transform",
                  traineeOn ? "translate-x-4" : "translate-x-0.5",
                ].join(" ")}
              />
            </button>
          </div>
          {!traineeOn && shouldAskIsTraining(llcStatus) && (
            <div className="mt-1.5 rounded border border-amber-300 bg-white p-1.5 text-xs" data-testid="is-training-prompt">
              <p>
                This person has not worked at this company before ({Number(llcStatus.initial_hours || 0)} of 40 training hours recorded).
                <strong> Is this a training?</strong>
              </p>
              <button type="button" className="mt-1 rounded bg-orange-500 px-2 py-0.5 font-medium text-white disabled:opacity-50"
                disabled={busy || traineeBusy} onClick={toggleTrainee}>
                Yes, mark as trainee
              </button>
            </div>
          )}
          <label className="mt-1.5 flex items-start gap-1.5 text-xs text-muted-foreground">
            <input
              type="checkbox"
              className="mt-0.5"
              checked={applyRemaining}
              disabled={busy || traineeBusy}
              onChange={(e) => setApplyRemaining(e.target.checked)}
            />
            <span>Apply to this person’s remaining shifts at this home through the end of the pay period.</span>
          </label>
        </div>
      )}

      {/* Reassign. trg_block_schedule_unavailability fires on UPDATE OF staff_id,
          so pointing an existing shift at someone who is on approved time off is
          refused exactly like creating one — this path was previously the only
          way onto the board that never asked. */}
      <div className="mb-2">
        <Label className="text-xs text-muted-foreground">Staff</Label>
        {editable ? (
          <StaffPicker
            staffList={staffList}
            value={row.staff_id}
            onSelect={(s) =>
              onWrite(
                async () => {
                  const run = (override) => reassignCellStaff(row.id, {
                    staff_id: s?.id || null,
                    source_name: s?.name || row.source_name,
                    ...override,
                  });
                  // CONFIRMATION 4 — changing WHO is on a shift. The scheduler is
                  // told plainly that the outgoing caregiver's document link stops
                  // working and a new one goes to the incoming one (the trigger
                  // does both; nothing here writes to timesheet_link). A shift the
                  // outgoing caregiver has ALREADY submitted against is refused,
                  // naming them: that submission may be approved already and on
                  // the wrong company, and it is not a scheduler's call to make.
                  if (confirmSwap) {
                    const maySwap = await confirmSwap({
                      row, incomingStaffId: s?.id || null, incomingName: s?.name || null,
                    });
                    if (!maySwap) return SKIPPED;
                  }
                  // Putting a DIFFERENT caregiver on an existing shift is a
                  // creation as far as double-booking goes: the hours are this
                  // row's own, and the question is whether the incoming person is
                  // already working them somewhere else. The row itself is
                  // excluded — it is the one being rewritten.
                  if (s && confirmNotDoubleBooked) {
                    const ok = await confirmNotDoubleBooked({
                      staffId: s.id, staffName: s.name, serviceDate: row.service_date,
                      facilityId: row.facility_id,
                      shift_start: row.shift_start, shift_end: row.shift_end,
                      excludeId: row.id,
                    });
                    if (!ok) return SKIPPED;
                  }
                  // Unassigning (s == null) can never trip the guard — there is
                  // nobody to be unavailable — so it goes straight through.
                  if (!s || !withUnavailabilityOverride) return run({});
                  const r = await withUnavailabilityOverride(s.id, s.name, row.service_date, run);
                  // Backing out of the override is a decision, not a failure:
                  // signal onWrite to stay quiet rather than toast a success.
                  return r.ok ? r.data : SKIPPED;
                },
                s ? `Reassigned to ${s.name}` : "Unassigned",
              )
            }
          />
        ) : (
          <div className="text-sm">{label}</div>
        )}
      </div>

      {/* Attendance (office-recorded ack — BUILD 2). Only meaningful for an
          assigned caregiver; an empty slot has nobody to hold accountable. */}
      {row.staff_id && !cancelled && (
        <AttendancePanel row={row} editable={editable} busy={busy} onWrite={onWrite} />
      )}

      {/* Existing spreadsheet/import note (read-only display). A cancelled row's
          note is already shown, in full, in the banner at the top. */}
      {row.note && !cancelled && (
        <div className="mb-2 rounded bg-muted/60 px-2 py-1 text-xs text-muted-foreground">
          Note: {row.note}
        </div>
      )}

      {/* Lead note */}
      <div className="mb-2">
        <Label className="text-xs text-muted-foreground">Lead note</Label>
        {editable ? (
          <div className="flex gap-2">
            <Textarea
              value={leadNote}
              onChange={(e) => setLeadNoteVal(e.target.value)}
              rows={1}
              placeholder="Add a note for this cell…"
              className="min-h-[36px]"
            />
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={busy || leadNote === (row.lead_note || "")}
              onClick={() => onWrite(() => setLeadNote(row.id, leadNote), "Lead note saved")}
            >
              Save
            </Button>
          </div>
        ) : (
          row.lead_note && <div className="text-sm">{row.lead_note}</div>
        )}
      </div>

      {/* Break windows — auto-staggered by slot, with an optional manual pin. */}
      <div>
        <div className="flex items-center justify-between">
          <Label className="text-xs text-muted-foreground">
            {isManual ? "Breaks · manually set" : "Breaks · auto-staggered by slot"}
          </Label>
          {editable && !editBreaks && (
            <Button type="button" variant="ghost" size="sm" className="h-6 px-2 text-xs" disabled={busy}
              onClick={() => { setBw({
                b1s: toTimeInput(row.break_1_start), b1e: toTimeInput(row.break_1_end),
                b2s: toTimeInput(row.break_2_start), b2e: toTimeInput(row.break_2_end),
                b3s: toTimeInput(row.break_3_start), b3e: toTimeInput(row.break_3_end),
              }); setBreakReason(row.breaks_manual_reason || ""); setPendingWarn(null); setEditBreaks(true); }}>
              {isManual ? "Edit override" : "Move a break"}
            </Button>
          )}
        </div>

        {!editBreaks ? (
          <>
            {breakWins.length ? (
              <div className="mt-1 flex flex-wrap gap-1.5">
                {breakWins.map((w, i) => (
                  <span key={i}
                    className={`inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-xs tabular-nums ${isManual ? "border-violet-300 bg-violet-50 text-violet-800 dark:border-violet-500/40 dark:bg-violet-500/10 dark:text-violet-200" : "border-border bg-muted/40"}`}>
                    {isManual ? <Pin className="h-3 w-3" /> : <Coffee className="h-3 w-3 text-amber-700" />}
                    {w}
                  </span>
                ))}
              </div>
            ) : (
              <div className="mt-1 text-xs text-muted-foreground">
                No breaks staged yet — they stagger automatically from the schedule (slot {row.slot} of the day).
              </div>
            )}
            {isManual && (
              <div className="mt-1.5 flex items-start justify-between gap-2">
                <div className="text-[11px] leading-tight text-violet-700 dark:text-violet-300">
                  <span className="font-semibold">Manual override.</span>{" "}
                  {row.breaks_manual_reason || "No reason recorded"}
                  {row.breaks_manual_at ? ` · set ${fmtWhen(row.breaks_manual_at)}` : ""}
                  {overrideBy ? ` · by ${overrideBy}` : ""}
                </div>
                {editable && (
                  <Button type="button" variant="outline" size="sm" className="h-6 shrink-0 px-2 text-xs" disabled={busy}
                    onClick={() => onWrite(() => clearCellBreaksManual(row.id), "Reset to auto-staggered breaks")}>
                    <RotateCcw className="mr-1 h-3 w-3" /> Reset to auto
                  </Button>
                )}
              </div>
            )}
          </>
        ) : (
          <div className="mt-2 space-y-2 rounded-md border border-violet-200 bg-violet-50/50 p-2 dark:border-violet-500/30 dark:bg-violet-500/5">
            {[["b1s", "b1e", "1"], ["b2s", "b2e", "2"], ["b3s", "b3e", "3"]].map(([sk, ek, n]) => (
              <div key={n} className="flex items-center gap-1">
                <span className="w-3 text-xs text-muted-foreground">{n}</span>
                <Input type="time" className="w-[120px]" value={bw[sk]} disabled={busy}
                  onChange={(e) => setBw({ ...bw, [sk]: e.target.value })} />
                <span className="text-xs">–</span>
                <Input type="time" className="w-[120px]" value={bw[ek]} disabled={busy}
                  onChange={(e) => setBw({ ...bw, [ek]: e.target.value })} />
              </div>
            ))}
            <div>
              <Label className="text-xs text-muted-foreground">Reason (required)</Label>
              <Textarea rows={2} value={breakReason} disabled={busy} className="min-h-[38px]"
                placeholder="Why is this break hand-set? (medical appointment, resident crisis, shift swap…)"
                onChange={(e) => { setBreakReason(e.target.value); setPendingWarn(null); }} />
            </div>
            {pendingWarn && (
              <div className="flex items-start gap-1.5 rounded border border-amber-300 bg-amber-50 p-1.5 text-[11px] text-amber-800">
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                <span>{pendingWarn}</span>
              </div>
            )}
            <div className="flex items-center gap-2">
              <Button type="button" size="sm" disabled={busy} onClick={() => saveBreaks(false)}>
                <Pin className="mr-1 h-3.5 w-3.5" /> Save override
              </Button>
              {pendingWarn && (
                <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => saveBreaks(true)}>
                  Save anyway
                </Button>
              )}
              <Button type="button" size="sm" variant="ghost" disabled={busy}
                onClick={() => { setEditBreaks(false); setPendingWarn(null); }}>
                Cancel
              </Button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

/**
 * Cell actions dialog (steps 3 & 5, warnings from step 4). All writes go
 * through onWrite, which try/catches, toasts the real Supabase error, and
 * refreshes the grid via onChanged.
 */
export default function CellActionsDialog({
  open,
  onOpenChange,
  home,
  day,
  rows = [],
  // Ids (of `rows`) that represent real work — supplied by the page from the same
  // shiftIsWork rule detectIssues uses. Omitted → every row counts, exactly as
  // before. READ ONLY: nothing here writes schedule_assignment.status.
  liveRowIds = null,
  staffList = [],
  staffById = {},
  caps = { canManage: false, isAdmin: false },
  periodEnd,
  userEmail,
  userId,
  warnedStaffIds,
  // (staffId, staffName, serviceDateISO, run) => Promise<{ok, data}>. Supplied by
  // the page, which owns the override dialog. Wraps any write that the
  // approved-unavailability trigger can refuse.
  withUnavailabilityOverride,
  // ({ staffId, staffName, serviceDate, facilityId, shift_start, shift_end,
  //    excludeId }) => Promise<boolean>. Supplied by the page, which owns the
  // warning dialog. Resolves false when the scheduler backs out; a split day
  // (non-overlapping hours at a second home) resolves true without asking.
  confirmNotDoubleBooked,
  // ({ row, incomingStaffId, incomingName }) => Promise<boolean>. Supplied by the
  // page, which owns the dialog and the point read behind it. Resolves false
  // when the scheduler backs out AND when the swap is refused because the
  // outgoing caregiver has already submitted.
  confirmSwap,
  // (row) => void. Opens the page's single removal confirmation, which asks
  // what to do with the caregiver's document and refuses a shift that has
  // already been submitted against.
  onRequestRemove,
  onChanged,
  onMarkSplit,
  onMarkHandover,
  onCreated,
}) {
  const { toast } = useToast();
  const [busy, setBusy] = useState(false);

  const onWrite = async (fn, successMsg) => {
    setBusy(true);
    try {
      const result = await fn();
      // A writer that returns SKIPPED chose not to write (the user backed out of
      // an override) and has already explained itself. Nothing changed, so there
      // is nothing to announce and nothing to refetch.
      if (result === SKIPPED) return;
      if (successMsg) toast({ title: successMsg });
      if (onChanged) await onChanged();
    } catch (err) {
      console.error("[Scheduling] write failed:", err);
      const timecard = err?.code === "TIMECARD_EXISTS";
      toast({
        variant: "destructive",
        title: timecard ? "Timesheet already submitted" : "Save failed",
        description: err?.message || err?.details || String(err),
      });
    } finally {
      setBusy(false);
    }
  };

  if (!home || !day) return null;

  const freeSlot = nextFreeSlot(rows);
  const isWarned = (staffId) => !!(warnedStaffIds && staffId && warnedStaffIds.has(staffId));

  // Add to a free slot AND surface the created row so the page can offer the
  // same-day timesheet prompt (BUILD 5) when the shift starts inside 15 hours.
  const handleAdd = async (s) => {
    if (!s || !freeSlot) return;
    setBusy(true);
    try {
      // Warn before the write when this caregiver already holds an OVERLAPPING
      // shift at another home that day. The times are the ones createAssignment
      // will store (plannedShiftWindow), so the check and the write agree.
      if (confirmNotDoubleBooked) {
        const ok = await confirmNotDoubleBooked({
          staffId: s.id, staffName: s.name, serviceDate: day.iso, facilityId: home.id,
          ...plannedShiftWindow({ service_date: day.iso }),
        });
        if (!ok) return; // backed out — nothing written, nothing announced
      }
      // The database decides whether this caregiver may be rostered on this day.
      // withUnavailabilityOverride attempts the insert, and on a block opens the
      // override dialog owned by the page and retries. When the page hasn't
      // supplied it, the plain insert still runs and any block surfaces as a
      // normal error — the guard is never silently skipped.
      const run = (override) => createAssignment({
        facility_id: home.id, service_date: day.iso, slot: freeSlot, staff_id: s.id, source_name: s.name, ...override,
      });
      const created = withUnavailabilityOverride
        ? (await withUnavailabilityOverride(s.id, s.name, day.iso, run)).data
        : await run({});
      if (!created) return; // blocked and not overridden — already explained
      toast({ title: `Assigned ${s.name} to slot ${freeSlot}` });
      if (onChanged) await onChanged();
      if (onCreated) onCreated(created);
    } catch (err) {
      console.error("[Scheduling] assign failed:", err);
      toast({ variant: "destructive", title: "Save failed", description: err?.message || err?.details || String(err) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[85dvh] max-w-2xl flex-col overflow-hidden">
        <DialogHeader>
          <DialogTitle>
            H{home.home_number} — {home.name}
          </DialogTitle>
          <DialogDescription>
            {day.dow} {day.label} · {home.llc_label}
            {busy && (
              <span className="ml-2 inline-flex items-center gap-1 text-xs">
                <Loader2 className="h-3 w-3 animate-spin" /> saving…
              </span>
            )}
          </DialogDescription>
        </DialogHeader>

        {!caps.canManage && (
          <div className="rounded-md border border-amber-300 bg-amber-50 p-2 text-xs text-amber-800">
            You have read-only access to the schedule.
          </div>
        )}

        {/* Own scroll region so the whole dialog body — including the break
            editor at the very bottom of the last AssignmentRow — stays reachable
            on a narrow / short (phone) viewport. The header above stays pinned. */}
        <div className="-mr-2 min-h-0 flex-1 space-y-3 overflow-y-auto pr-2 pb-1">
          {rows.length === 0 && (
            <div className="text-sm text-muted-foreground">No staff assigned to this cell yet.</div>
          )}
          {rows.map((row) => (
            <AssignmentRow
              key={row.id}
              row={row}
              staffList={staffList}
              staffById={staffById}
              caps={caps}
              userEmail={userEmail}
              userId={userId}
              // LIVE siblings only: a cancelled shift covers no part of the
              // day, so it can neither justify a handover nor collide on breaks.
              siblings={rows.filter((r) => r.id !== row.id && (!liveRowIds || liveRowIds.has(r.id)))}
              warned={isWarned(row.staff_id)}
              onWrite={onWrite}
              busy={busy}
              onMarkSplit={onMarkSplit}
              onMarkHandover={onMarkHandover}
              periodEnd={periodEnd}
              onChanged={onChanged}
              withUnavailabilityOverride={withUnavailabilityOverride}
              confirmNotDoubleBooked={confirmNotDoubleBooked}
              confirmSwap={confirmSwap}
              onRequestRemove={onRequestRemove}
            />
          ))}

          {/* Add to next free slot */}
          {caps.canManage && (
            freeSlot ? (
              <div className="rounded-md border border-dashed border-border p-3">
                <Label className="text-xs text-muted-foreground">
                  <Plus className="mr-1 inline h-3.5 w-3.5" />
                  Assign to slot {freeSlot}
                </Label>
                <StaffPicker
                  staffList={staffList}
                  value={null}
                  allowUnassign={false}
                  placeholder="Pick staff to assign…"
                  disabled={busy}
                  onSelect={handleAdd}
                />
              </div>
            ) : (
              <div className="rounded-md border border-dashed border-border p-3 text-center text-xs text-muted-foreground">
                All {MAX_SLOTS} slots are filled for this cell.
                {rows.some((r) => isCancelledShift(r)) && (
                  <> A cancelled shift still holds its slot — delete one to free it up.</>
                )}
              </div>
            )
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
