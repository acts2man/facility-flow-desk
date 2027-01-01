import React, { useState, useEffect, useRef } from "react";
import { Check, Lock, StickyNote, MessageSquare, X, Split, Coffee, Pin, SlidersHorizontal } from "lucide-react";
import { topSeverity, evaluateShiftHours, siblingCoverage } from "@/lib/schedulingIssues";
import { MAX_SLOTS } from "@/lib/schedulingConstants";
import { ackChipBadge, attendanceEditable } from "@/lib/attendanceMenu";
import ChipAttendanceMenu from "@/components/scheduling/ChipAttendanceMenu";

// A chip carries several tiny affordances (break icon, remove ×) packed side by
// side. Any of them that has its own behaviour MUST swallow the event fully so
// it can never bubble up to the chip's select handler or the cell's click /
// keydown / delete behaviour. One stray click on a break icon deleted a shift in
// production (it bubbled to the cell); this helper makes that impossible.
const swallow = (e) => {
  e.stopPropagation();
  e.preventDefault();
};

// Compact "Jul 25" for a manual-override timestamp tooltip.
function fmtWhenShort(ts) {
  if (!ts) return "";
  const s = String(ts).endsWith("Z") || String(ts).includes("+") ? ts : ts + "Z";
  const d = new Date(s);
  return isNaN(d) ? "" : d.toLocaleDateString("en-US", { month: "short", day: "numeric" });
}
// "Jul 25, 3:12 PM" Pacific, for an audit stamp that names a moment somebody is
// accountable for. Unlike fmtWhenShort above (a bare date on a break pin) this
// one carries the time and pins the zone: an override is a decision on a
// timeline, and the office reads every timestamp in this app in Pacific.
function fmtWhenLong(ts) {
  if (!ts) return "";
  const s = String(ts).endsWith("Z") || String(ts).includes("+") ? ts : ts + "Z";
  const d = new Date(s);
  if (isNaN(d)) return "";
  return d.toLocaleString("en-US", {
    timeZone: "America/Los_Angeles",
    month: "short", day: "numeric", hour: "numeric", minute: "2-digit",
  });
}

// Tooltip for the OVERRIDE badge: what happened, why, and who is accountable.
// `overriderNames` maps unavailability_override_by (a user_profile id) to a
// display name; an id with no match degrades to the reason and the timestamp
// rather than printing a raw uuid at somebody.
function overrideTitle(row, overriderNames) {
  const reason = row.unavailability_override_reason || "no reason recorded";
  const parts = [`Scheduled on approved time off — ${reason}`];
  const who = row.unavailability_override_by ? overriderNames?.[row.unavailability_override_by] : null;
  const when = fmtWhenLong(row.unavailability_override_at);
  if (who && when) parts.push(`Overridden by ${who} · ${when}`);
  else if (who) parts.push(`Overridden by ${who}`);
  else if (when) parts.push(`Overridden ${when}`);
  return parts.join("\n");
}

// A stored `time` value ("HH:MM:SS" | "HH:MM" | null) as compact "H:MM".
function fmtBrk(t) {
  if (!t) return null;
  const [h, m] = String(t).split(":");
  return `${Number(h)}:${m}`;
}
// The caregiver's assigned (auto-staggered) break windows, e.g.
// ["7:30–8:30", "12:00–13:00", "16:00–17:00"]. Empty until the DB trigger has
// staged them (or on a guarded past/locked day with none).
export function breakWindows(row) {
  const pairs = [
    [row.break_1_start, row.break_1_end],
    [row.break_2_start, row.break_2_end],
    [row.break_3_start, row.break_3_end],
  ];
  const out = [];
  for (const [s, e] of pairs) {
    const a = fmtBrk(s), b = fmtBrk(e);
    if (a && b) out.push(`${a}–${b}`);
  }
  return out;
}

// Severity → colour token for the at-a-glance chip dot. The dot is the ONLY
// per-caregiver colour on a chip (BUILD 3); the chip body itself stays neutral.
const SEV_DOT = {
  blocking: "bg-red-500",
  payroll: "bg-amber-500",
  nonstandard: "bg-red-500",
  coverage: "bg-sky-500",
  advisory: "bg-slate-400",
  info: "bg-purple-500",
};

// Stable id so the Needs-attention panel can scrollIntoView + flash a cell.
export const cellDomId = (facilityId, iso) => `sched-cell-${facilityId}-${iso}`;

// Resolve the label shown on a slot chip: linked staff name wins, then the raw
// spreadsheet source_name, then "Unassigned" (never a bare blank).
function staffLabel(row, staffById) {
  const s = row.staff_id ? staffById[row.staff_id] : null;
  if (s) return s.name;
  // View-only overseer rows carry no source_name at all (schedule_assignment_overseer leaves it out): neutral label.
  if (row.name_hidden) return "Unassigned name";
  if (row.source_name) return row.source_name;
  return "Unassigned";
}

// Tooltip text for a slot chip: aka/notes/lock/confirm PLUS any issue messages
// affecting THIS caregiver in THIS cell, plus their day-count for the range.
function chipTitle(row, staffById, chipEntries, dayCount) {
  const parts = [];
  const s = row.staff_id ? staffById[row.staff_id] : null;
  if (s?.aka?.length) parts.push(`Also known as: ${s.aka.join(", ")}`);
  (chipEntries || []).forEach((e) => parts.push(`⚠ ${e.message}`));
  if (typeof dayCount === "number") parts.push(`${dayCount} day${dayCount === 1 ? "" : "s"} scheduled this range`);
  const wins = breakWindows(row);
  if (wins.length) parts.push(`${row.breaks_manual ? "Breaks (manual): " : "Breaks: "}${wins.join(", ")}`);
  if (row.breaks_manual) parts.push(`Manual break — ${row.breaks_manual_reason || "no reason recorded"}${row.breaks_manual_at ? ` · set ${fmtWhenShort(row.breaks_manual_at)}` : ""}`);
  if (row.unavailability_override) {
    parts.push(`Scheduled on approved time off — ${row.unavailability_override_reason || "no reason recorded"}`);
  }
  if (row.note) parts.push(`Note: ${row.note}`);
  if (row.lead_note) parts.push(`Lead note: ${row.lead_note}`);
  if (row.locked) parts.push("Locked");
  if (row.confirmed_at) parts.push("Confirmed");
  return parts.join("\n");
}

// The break-times affordance on a chip. Clicking it (or Enter/Space when
// focused) shows the caregiver's break windows in a small popover and does
// NOTHING else — it never selects the chip, opens the cell, or removes the
// shift. Every relevant event (mousedown, click, keydown, dragstart) is
// swallowed so it cannot reach the chip or cell handlers.
function BreakBadge({ brkWins, manual, manualReason, manualAt }) {
  const [open, setOpen] = useState(false);
  const ref = useRef(null);

  // Close when a click lands anywhere outside this badge.
  useEffect(() => {
    if (!open) return;
    const onDoc = (e) => { if (ref.current && !ref.current.contains(e.target)) setOpen(false); };
    document.addEventListener("mousedown", onDoc);
    return () => document.removeEventListener("mousedown", onDoc);
  }, [open]);

  const label = manual
    ? `Manual break — ${manualReason || "no reason recorded"} · ${brkWins.join(", ")}${manualAt ? ` · set ${fmtWhenShort(manualAt)}` : ""}`
    : `Breaks: ${brkWins.join(", ")}`;

  return (
    <span className="relative flex items-center" ref={ref}>
      <button
        type="button"
        title={label}
        aria-label={label}
        aria-expanded={open}
        aria-haspopup="dialog"
        draggable={false}
        onMouseDown={swallow}
        onDragStart={swallow}
        onClick={(e) => { swallow(e); setOpen((v) => !v); }}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " " || e.key === "Spacebar") { swallow(e); setOpen((v) => !v); }
          else if (e.key === "Escape") { setOpen(false); }
        }}
        className={[
          "flex items-center gap-0.5 rounded leading-none focus:outline-none focus:ring-1 focus:ring-primary",
          manual
            ? "bg-violet-100 px-1 text-[9px] font-semibold uppercase text-violet-700 dark:bg-violet-500/20 dark:text-violet-300"
            : "text-amber-700",
        ].join(" ")}
      >
        {manual ? (<><Pin className="h-3 w-3" />set</>) : (<Coffee className="h-3 w-3" />)}
      </button>
      {open && (
        <span
          role="dialog"
          onMouseDown={swallow}
          onClick={swallow}
          className="absolute right-0 top-full z-40 mt-1 w-max max-w-[200px] rounded-md border border-border bg-popover px-2 py-1.5 text-left text-[11px] normal-case leading-snug text-popover-foreground shadow-md"
        >
          <span className="block font-semibold">{manual ? "Breaks (manual)" : "Breaks"}</span>
          {brkWins.map((w) => (
            <span key={w} className="block tabular-nums">{w}</span>
          ))}
          {manual && (
            <span className="mt-1 block text-muted-foreground">
              {manualReason || "no reason recorded"}
              {manualAt ? ` · set ${fmtWhenShort(manualAt)}` : ""}
            </span>
          )}
        </span>
      )}
    </span>
  );
}

function SlotChip({ row, cellRows, staffById, chipEntries, dayCount, highlighted, draggable, cancelled, noTimesheet, onUnavailableDay, overriderNames, onChipClick, onChipRemove, onDragStartRow, canAttendance, onChipAttendance }) {
  const confirmed = !!row.confirmed_at;
  const staff = row.staff_id ? staffById[row.staff_id] : null;
  // DO NOT REHIRE — an EXISTING shift for a flagged staff member is never
  // auto-removed; it must be pulled by hand. Make it impossible to miss: a hard
  // red chip and a "NEEDS ATTENTION — DO NOT REHIRE" label. Takes precedence
  // over the plain inactive styling below.
  const doNotRehire = !!(staff && staff.do_not_rehire);
  // BUILD 7 — a linked caregiver whose directory record is inactive reads red
  // with an explicit "inactive" tag, on the chip as well as in the drag list.
  const inactive = !!(staff && staff.status && staff.status !== "active");
  // A CANCELLED shift offers no actions. It is not work: it cannot be dragged
  // to another cell, removed, or sent a timesheet link. It stays on the board
  // because its NOTE is the answer to "where did that shift go" — read only.
  const canRemove = !!onChipRemove && draggable && !cancelled;
  const sev = topSeverity(chipEntries);
  const overworked = typeof dayCount === "number" && dayCount >= 12;
  // Non-standard hours (late start / early end). The ACTUAL times ride on the
  // chip in red so a Home Director reads "11:00 AM start" at a glance without
  // opening anything. Standard 07:00→06:59 shifts return null here, so the vast
  // majority of chips stay clean (no times) — only the exceptions show.
  // A PARTIAL DAY / HANDOVER is judged against the cell's other rows, so a day
  // two caregivers divided reads as intentional (indigo, BOTH ends shown) rather
  // than as an uncovered home (red). Somebody scanning the week has to see that
  // Aug 1 was covered by two people at different times — hence real times on
  // BOTH chips, not a badge.
  // Non-standard hours is a DETECTOR output; a cancelled shift is excluded from
  // the detector, so its chip must not carry the badge either — the board and
  // the tiles have to tell the same story.
  const hrs = cancelled ? null : evaluateShiftHours(row, siblingCoverage(row, cellRows || []));
  // Auto-staggered break windows for this caregiver (coverage at a glance).
  const brkWins = breakWindows(row);
  // The single severity dot's own tooltip names the specific problem(s).
  const dotTitle = (chipEntries || []).map((e) => e.message).join("\n");
  const baseTitle = doNotRehire
    ? `NEEDS ATTENTION — DO NOT REHIRE. This shift must be removed manually.\n${chipTitle(row, staffById, chipEntries, dayCount)}`
    : chipTitle(row, staffById, chipEntries, dayCount);
  // The cancellation leads the tooltip, and the note comes with it: that note
  // records who cancelled the shift and why.
  const chipTitleText = cancelled
    ? `CANCELLED — this shift is closed. It is not counted in any issue, coverage figure or total.${row.note ? `\n${row.note}` : ""}\n${baseTitle}`
    : baseTitle;
  return (
    <div
      title={chipTitleText}
      draggable={draggable && !cancelled}
      onDragStart={draggable && !cancelled ? (e) => onDragStartRow(e, row) : undefined}
      onClick={onChipClick ? (e) => { e.stopPropagation(); onChipClick(row); } : undefined}
      // BUILD 3 — chips carry NO caregiver identity colour. They return to the
      // neutral default (white/muted); the confirmed state is the only body tint,
      // and severity is shown by the dot alone. Inactive staff are the one
      // exception (red), because that is a hard scheduling error, not identity.
      // DO NOT REHIRE is a HARDER red still (it must be cleaned up by hand).
      className={[
        "group/chip flex items-center gap-1 rounded border px-1.5 py-1 text-[11px] leading-tight",
        draggable && !cancelled ? "cursor-grab active:cursor-grabbing" : onChipClick ? "cursor-pointer" : "",
        highlighted ? "ring-2 ring-primary ring-offset-1" : "",
        // A cancelled shift reads as struck-through and greyed BEFORE any other
        // treatment — it is not a caregiver problem to solve, it is a closed row.
        cancelled ? "border-dashed border-slate-300 bg-muted/40 text-muted-foreground line-through decoration-slate-400 dark:border-slate-600" :
        doNotRehire
          ? "border-2 border-red-600 bg-red-100 text-red-900 ring-1 ring-red-600 dark:border-red-500 dark:bg-red-500/20 dark:text-red-200"
          : inactive
            ? "border-red-300 bg-red-50 text-red-700 dark:border-red-500/40 dark:bg-red-500/10 dark:text-red-300"
            : confirmed
              ? "border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-200"
              : "border-border bg-card text-foreground",
      ].join(" ")}
    >
      {confirmed && !inactive && !doNotRehire && <Check className="h-3 w-3 shrink-0 text-emerald-600" />}
      {sev && (
        <span
          className={["h-2.5 w-2.5 shrink-0 rounded-full ring-1 ring-white", SEV_DOT[sev]].join(" ")}
          title={dotTitle || undefined}
          aria-label={dotTitle ? `Scheduling issue: ${dotTitle}` : "Has a scheduling issue"}
        />
      )}
      <span className="truncate">{staffLabel(row, staffById)}</span>
      {cancelled && (
        <span
          title="Cancelled — this shift is closed and is not counted in any issue, coverage figure or total."
          aria-label="Cancelled shift"
          className="shrink-0 rounded bg-slate-500 px-1 py-0.5 text-[9px] font-bold uppercase leading-none text-white no-underline dark:bg-slate-600"
        >
          Cancelled
        </span>
      )}
      {(() => {
        // Recorded attendance (Late / Absent / No-call-no-show / Confirmed). Text is
        // short for the chip; colour and the full wording come from ackBadge() so the
        // board and the cell dialog's Attendance box read the same.
        const ack = cancelled ? null : ackChipBadge(row);
        return ack ? (
          <span
            title={ack.title}
            aria-label={ack.title}
            className={`shrink-0 rounded px-1 py-0.5 text-[9px] font-bold uppercase leading-none ${ack.cls}`}
          >
            {ack.text}
          </span>
        ) : null;
      })()}
      {row.is_trainee && (
        // Trainee marker — a solid amber/orange pill, deliberately distinct from
        // the severity status dot (small round) and the "14d" tenure badge (plain
        // number, no fill). Purely visual/operational; never wired to pay.
        <span
          title="Trainee — in training at this home"
          aria-label="Trainee"
          className="shrink-0 rounded bg-orange-500 px-1 py-0.5 text-[9px] font-bold uppercase leading-none text-white dark:bg-orange-500/90"
        >
          Trainee
        </span>
      )}
      {hrs && (hrs.handover ? (
        <span
          title={`Partial day / handover — this caregiver worked ${hrs.timesLabel}. Another caregiver covers the rest of this day at this home.`}
          aria-label={`Partial day handover: worked ${hrs.timesLabel}`}
          className="shrink-0 rounded bg-indigo-100 px-1 py-0.5 text-[10px] font-semibold leading-none tabular-nums text-indigo-800 dark:bg-indigo-500/20 dark:text-indigo-200"
        >
          {hrs.spanLabel}
        </span>
      ) : (
        <span
          title={`Non-standard hours — ${hrs.timesLabel}. Standard live-in shift is 7:00 AM–6:59 AM next day.`}
          aria-label={`Non-standard hours: ${hrs.timesLabel}`}
          className="shrink-0 rounded bg-red-100 px-1 py-0.5 text-[10px] font-semibold uppercase leading-none tabular-nums text-red-700 dark:bg-red-500/20 dark:text-red-300"
        >
          {hrs.chipLabel}
        </span>
      ))}
      {doNotRehire ? (
        <span
          title="NEEDS ATTENTION — DO NOT REHIRE. Remove this shift manually."
          className="shrink-0 rounded bg-red-600 px-1 py-0.5 text-[9px] font-bold uppercase leading-none text-white"
        >
          ⚠ Needs attention — Do Not Rehire
        </span>
      ) : inactive && (
        <span className="shrink-0 rounded bg-red-600 px-1 py-0.5 text-[9px] font-semibold uppercase leading-none text-white">
          inactive
        </span>
      )}
      {/* An APPROVED notice was overridden to place this shift. Distinct from the
          UNAVAIL marker below, which only says the day is marked — this one says
          a person decided, and names them. Both can show: the day IS marked, and
          it WAS overridden. */}
      {row.unavailability_override && (
        <span
          title={overrideTitle(row, overriderNames)}
          aria-label={overrideTitle(row, overriderNames)}
          className="shrink-0 rounded bg-amber-500 px-1 py-0.5 text-[9px] font-bold uppercase leading-none text-white dark:bg-amber-500/90"
        >
          Override
        </span>
      )}
      {onUnavailableDay && (
        <span
          title="Scheduled on a day marked unavailable"
          aria-label="Scheduled on a day marked unavailable"
          className="shrink-0 rounded bg-amber-200 px-1 py-0.5 text-[9px] font-bold uppercase leading-none text-amber-900 dark:bg-amber-500/30 dark:text-amber-200"
        >
          UNAVAIL
        </span>
      )}
      <span className="ml-auto flex items-center gap-0.5 text-muted-foreground">
        {typeof dayCount === "number" && (
          <span className={["tabular-nums", overworked ? "font-semibold text-amber-600" : ""].join(" ")}>{dayCount}d</span>
        )}
        {chipEntries && chipEntries.some((e) => e.type === "split_shift") && (
          <Split className="h-3 w-3 text-purple-600" />
        )}
        {noTimesheet && !cancelled && (
          <span
            title="No link issued — this caregiver can’t submit their hours for this shift"
            aria-label="No link issued"
            className="shrink-0 rounded bg-amber-100 px-1 py-0.5 text-[9px] font-semibold uppercase leading-none text-amber-700 dark:bg-amber-500/20 dark:text-amber-300"
          >
            no link
          </span>
        )}
        {brkWins.length > 0 && (
          <BreakBadge
            brkWins={brkWins}
            manual={!!row.breaks_manual}
            manualReason={row.breaks_manual_reason}
            manualAt={row.breaks_manual_at}
          />
        )}
        {row.note && <StickyNote className="h-3 w-3" />}
        {row.lead_note && <MessageSquare className="h-3 w-3 text-sky-600" />}
        {row.locked && <Lock className="h-3 w-3" />}
        {canAttendance && onChipAttendance && (
          <ChipAttendanceMenu
            row={row}
            name={staffLabel(row, staffById)}
            onWrite={(payload, message) => onChipAttendance(row, payload, message)}
          />
        )}
        {canRemove && (
          <button
            type="button"
            aria-label={`Remove ${staffLabel(row, staffById)} from this shift`}
            title="Remove from this shift"
            onClick={(e) => { e.stopPropagation(); onChipRemove(row); }}
            onDragStart={(e) => e.preventDefault()}
            className="ml-0.5 rounded p-0.5 text-muted-foreground opacity-0 transition-opacity hover:bg-red-100 hover:text-red-600 focus:opacity-100 focus:outline-none group-hover/chip:opacity-100"
          >
            <X className="h-3 w-3" />
          </button>
        )}
      </span>
    </div>
  );
}

/**
 * An ORPHAN TIMECARD chip: somebody has a timecard for this home on this day and
 * NO schedule row here that day.
 *
 * Every cell on this board is built from schedule_assignment, so a card like this
 * had nothing to hang off and rendered NOWHERE — Filipe Naikaso's paid 7/31 shift
 * at #31 Abundant Peace was invisible on this board and on the Timesheets list at
 * the same time, because the 7/31 row at that home belongs to Atelaite Peti.
 *
 * It is deliberately styled as NOT an assignment: dashed grey border, muted text,
 * a grey "unscheduled" pill and no drag handle, no ×, no confirm tick. It reads
 * "this person has a timecard here but was never scheduled" — never as a shift
 * somebody placed. `chipEntries` are that caregiver's issues on this cell, so an
 * orphan carries the same severity dot the assignment chips do.
 */
function OrphanChip({ tc, name, chipEntries, highlighted, onClick }) {
  const sev = topSeverity(chipEntries);
  const status = String(tc.status || '').trim().toLowerCase();
  const dotTitle = (chipEntries || []).map((e) => e.message).join("\n");
  const title = [
    `${name} has a timecard for this home on this day but no schedule row here.`,
    status ? `Timecard status: ${status}.` : null,
    tc.signature_name ? `Signed by ${tc.signature_name}${tc.signed_at ? ` · ${fmtWhenLong(tc.signed_at)}` : ""}` : null,
    dotTitle || null,
  ].filter(Boolean).join("\n");
  return (
    <div
      title={title}
      onClick={onClick ? (e) => { e.stopPropagation(); onClick(tc); } : undefined}
      className={[
        "flex items-center gap-1 rounded border border-dashed border-slate-400 bg-slate-100 px-1.5 py-1 text-[11px] leading-tight text-slate-700",
        "dark:border-slate-500 dark:bg-slate-500/15 dark:text-slate-300",
        highlighted ? "ring-2 ring-primary ring-offset-1" : "",
        onClick ? "cursor-pointer" : "",
      ].join(" ")}
    >
      {sev && (
        <span
          className={["h-2.5 w-2.5 shrink-0 rounded-full ring-1 ring-white", SEV_DOT[sev]].join(" ")}
          title={dotTitle || undefined}
          aria-label={dotTitle ? `Scheduling issue: ${dotTitle}` : "Has a scheduling issue"}
        />
      )}
      <span className="truncate">{name}</span>
      <span
        className="ml-auto shrink-0 rounded bg-slate-500 px-1 py-0.5 text-[9px] font-bold uppercase leading-none text-white dark:bg-slate-400 dark:text-slate-900"
        aria-label={`Unscheduled timecard for ${name}`}
      >
        unscheduled
      </span>
    </div>
  );
}

/**
 * Schedule grid. Rows = homes, columns = the visible days, cells = slots
 * 1..MAX_SLOTS (each cell renders its populated slots plus one trailing "+
 * assign" row when it still has room).
 * Restores issue surfacing (BUILD 2/3) and daily-driver usability (BUILD 4):
 *   • Per-chip issue dot + tooltip, cell-level severity border, uncovered marker.
 *   • Sticky home column + sticky date header; today's column is marked; a faint
 *     divider starts each new week.
 *   • Keyboard focus outline driven by the page (focusedCell / onFocusCell).
 *   • Filter muting: when a board filter is active, non-matching cells dim.
 *   • Caregiver highlight (search) rings every matching chip.
 *   • Per-caregiver day count is shown on each chip so overwork is visible.
 */
export default function ScheduleGrid({
  days = [],
  homes = [],
  cellIndex = {},
  // cellKey → [timecard] for cards whose caregiver has NO schedule row in that
  // cell. Rendered beside the assignment chips so a worked-and-paid day can no
  // longer be invisible just because nobody scheduled it. A Map (from
  // indexOrphanTimecards) or absent.
  orphanIndex,
  staffById = {},
  onCellClick,
  onChipClick,
  onOrphanClick,
  onChipRemove,
  // (row, payload, message) => Promise<boolean>. Writes through setCellAck, toasts
  // and refreshes the board; supplied by the page. Absent → no attendance menu.
  onChipAttendance,
  onCellDrop,
  canManage = false,
  isAdmin = false,
  cellIssues,
  loading,
  todayISO,
  focusedCell,
  onFocusCell,
  matchCell,
  filterActive = false,
  highlightStaffIds,
  dayCountByStaff,
  copiedCellKey,
  conflictCellKeys,
  // Assignment ids whose schedule_assignment.status is cancelled. READ ONLY —
  // the grid renders the recorded status and never writes one.
  cancelledIds,
  noTimesheetIds,
  unavailStaffDates,
  // user_profile id → display name, for the OVERRIDE badge's audit line. Absent
  // or incomplete is fine: the tooltip drops the "by" clause rather than
  // printing a uuid.
  overriderNames,
  emptyMessage = "No homes match the current filter.",
}) {
  const [dropKey, setDropKey] = useState(null); // "facilityId|iso" being hovered
  const cellKey = (facilityId, iso) => `${facilityId}|${iso}`;
  const entriesFor = (ck) => (cellIssues ? cellIssues.get(ck) : null) || null;
  const cellMatches = (ck) => (!filterActive || !matchCell ? true : matchCell(ck));

  const onDragStartRow = (e, row) => {
    e.dataTransfer.effectAllowed = "move";
    e.dataTransfer.setData("application/json", JSON.stringify({ type: "move", id: row.id }));
  };

  const handleDrop = (e, home, day) => {
    e.preventDefault();
    setDropKey(null);
    if (!onCellDrop) return;
    let payload = null;
    try {
      payload = JSON.parse(e.dataTransfer.getData("application/json"));
    } catch {
      return;
    }
    if (payload) onCellDrop(home, day, payload);
  };

  return (
    <div className="max-h-[74vh] overflow-auto rounded-lg border border-border">
      <table className="w-full border-collapse text-sm">
        <thead className="sticky top-0 z-20">
          <tr className="bg-muted">
            <th className="sticky left-0 z-30 min-w-[220px] border-b border-r border-border bg-muted p-2 text-left font-semibold">
              Home
            </th>
            {days.map((d, i) => {
              const isToday = todayISO && d.iso === todayISO;
              const weekStart = i > 0 && i % 7 === 0;
              return (
                <th
                  key={d.iso}
                  className={[
                    "min-w-[116px] border-b border-border p-2 text-center font-medium",
                    weekStart ? "border-l-2 border-l-border" : "",
                    isToday ? "bg-primary/10" : d.weekend ? "bg-muted" : "bg-muted",
                  ].join(" ")}
                >
                  <div className={["text-xs", isToday ? "font-semibold text-primary" : "text-muted-foreground"].join(" ")}>
                    {d.dow}{isToday ? " · Today" : ""}
                  </div>
                  <div>{d.label}</div>
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody>
          {homes.map((home, r) => (
            <tr key={home.id} className="align-top">
              <th className="sticky left-0 z-10 min-w-[220px] border-b border-r border-border bg-card p-2 text-left font-normal">
                <div className="font-semibold">
                  H{home.home_number} — {home.name}
                </div>
                <div className="text-xs text-muted-foreground">{home.llc_label}</div>
              </th>
              {days.map((d, c) => {
                const k = cellKey(home.id, d.iso);
                const rows = cellIndex[k] || [];
                const orphans = (orphanIndex ? orphanIndex.get(k) : null) || [];
                const entries = entriesFor(k);
                // UNCOVERED is now whatever detection says, NOT "the cell looks
                // empty". A cell holding nothing but cancelled shifts has rows on
                // screen and no live caregiver, and it MUST say uncovered — a
                // silent 100% on an uncovered home is worse than the bug this
                // fixes. So the marker renders alongside the chips, not only in
                // place of them.
                const uncovered = !!(entries && entries.some((e) => e.type === "uncovered"));
                // BUILD 3 — a split shift is the ONE thing that tints a whole
                // tile, and it is purple. No other tile carries a fill colour.
                const isSplit = entries && entries.some((e) => e.type === "split_shift");
                const dropActive = canManage && dropKey === k;
                const isToday = todayISO && d.iso === todayISO;
                const weekStart = c > 0 && c % 7 === 0;
                const muted = !cellMatches(k);
                const focused = focusedCell && focusedCell.r === r && focusedCell.c === c;
                const copied = copiedCellKey === k;
                // Both sides of a double-booking, revealed from the Needs-attention
                // panel — a distinct red ring so the paired cells stand out.
                const conflict = conflictCellKeys ? conflictCellKeys.has(k) : false;
                return (
                  <td
                    key={d.iso}
                    id={cellDomId(home.id, d.iso)}
                    tabIndex={-1}
                    className={[
                      "border-b border-border p-1 align-top",
                      weekStart ? "border-l-2 border-l-border" : "",
                      // Split shift = the only coloured tile (purple). It wins over
                      // the neutral today/weekend shading below.
                      isSplit
                        ? "bg-purple-100 dark:bg-purple-500/15"
                        : isToday ? "bg-primary/5" : d.weekend ? "bg-muted/40" : "",
                      muted && !conflict ? "opacity-30" : "",
                      onCellClick ? "cursor-pointer hover:bg-accent/50" : "",
                      dropActive ? "outline outline-2 outline-primary/60" : "",
                      focused ? "outline outline-2 outline-primary" : "",
                      copied ? "ring-2 ring-inset ring-sky-400" : "",
                      conflict ? "bg-red-500/10 ring-2 ring-inset ring-red-500" : "",
                    ].join(" ")}
                    onClick={onCellClick ? () => { onFocusCell?.(r, c); onCellClick(home, d, rows); } : undefined}
                    onDragOver={canManage && onCellDrop ? (e) => { e.preventDefault(); setDropKey(k); } : undefined}
                    onDragLeave={canManage && onCellDrop ? () => setDropKey((cur) => (cur === k ? null : cur)) : undefined}
                    onDrop={canManage && onCellDrop ? (e) => handleDrop(e, home, d) : undefined}
                  >
                    <div className="flex flex-col gap-1">
                      {/* A cell whose only shifts are cancelled still shows
                          them, so the banner has to sit ABOVE the chips and say
                          plainly that nobody live is on this home today. */}
                      {uncovered && rows.length > 0 && (
                        <div
                          title="No live caregiver scheduled — the shifts on this cell are cancelled."
                          className="rounded border border-dashed border-sky-400 bg-sky-50/50 px-1.5 py-1 text-center text-[11px] font-medium text-sky-700 dark:bg-sky-500/10 dark:text-sky-300"
                        >
                          uncovered — no live caregiver
                        </div>
                      )}
                      {rows.length === 0 && orphans.length === 0 ? (
                        <div
                          title={uncovered ? "No caregiver scheduled" : undefined}
                          className={[
                            "rounded border border-dashed px-1.5 py-1 text-center text-[11px]",
                            uncovered ? "border-sky-400 bg-sky-50/50 text-sky-700" : "border-border text-muted-foreground",
                          ].join(" ")}
                        >
                          {uncovered ? "uncovered" : onCellClick ? "+ assign" : "—"}
                        </div>
                      ) : (
                        rows.map((row) => {
                          const chipEntries = entries ? entries.filter((e) => e.staffId && e.staffId === row.staff_id) : null;
                          const highlighted = highlightStaffIds && row.staff_id ? highlightStaffIds.has(row.staff_id) : false;
                          const dayCount = dayCountByStaff && row.staff_id ? dayCountByStaff[row.staff_id] : undefined;
                          const noTimesheet = noTimesheetIds ? noTimesheetIds.has(row.id) : false;
                          // Booked over a day the caregiver marked unavailable — either
                          // pre-existing or via an override. Surfaced so the person
                          // building the schedule sees it in the cell.
                          const onUnavailableDay = unavailStaffDates && row.staff_id ? unavailStaffDates.has(`${row.staff_id}|${d.iso}`) : false;
                          const isCancelled = cancelledIds ? cancelledIds.has(row.id) : false;
                          return (
                            <React.Fragment key={row.id}>
                              <SlotChip
                                row={row}
                                cellRows={rows}
                                staffById={staffById}
                                chipEntries={chipEntries}
                                dayCount={dayCount}
                                highlighted={highlighted}
                                cancelled={isCancelled}
                                noTimesheet={noTimesheet}
                                onUnavailableDay={onUnavailableDay}
                                overriderNames={overriderNames}
                                draggable={canManage && !row.locked}
                                onChipClick={onChipClick}
                                onChipRemove={canManage ? onChipRemove : undefined}
                                canAttendance={attendanceEditable(row, { canManage, isAdmin })}
                                onChipAttendance={onChipAttendance}
                                onDragStartRow={onDragStartRow}
                              />
                              {/* THE NOTE. A cancelled shift's note records who
                                  cancelled it and why — that is the whole answer
                                  to "where did that shift go", so it is shown on
                                  the board, not buried in a tooltip. */}
                              {isCancelled && row.note && (
                                <div className="-mt-0.5 rounded bg-muted/60 px-1.5 py-1 text-[10px] leading-snug text-muted-foreground">
                                  {row.note}
                                </div>
                              )}
                            </React.Fragment>
                          );
                        })
                      )}
                      {/* Orphan timecards — ALWAYS rendered, after the real
                          assignments, whether or not this cell has any. They are
                          not shifts and never take a slot; they are evidence that
                          somebody worked (and was usually paid for) this home-day
                          without being on the schedule. */}
                      {orphans.map((tc) => {
                        const oEntries = entries ? entries.filter((e) => e.staffId && e.staffId === tc.staff_id) : null;
                        return (
                          <OrphanChip
                            key={`tc-${tc.id}`}
                            tc={tc}
                            name={staffById[tc.staff_id]?.name || "Caregiver"}
                            chipEntries={oEntries}
                            highlighted={highlightStaffIds && tc.staff_id ? highlightStaffIds.has(tc.staff_id) : false}
                            onClick={onOrphanClick}
                          />
                        );
                      })}
                      {/* Trailing "add the next person" row. Exactly ONE empty
                          row is rendered — only when the cell has room (fewer
                          than MAX_SLOTS assignments) and the viewer can manage —
                          so the grid never balloons to MAX_SLOTS empty rows on
                          every home. The lowest free slot is allocated on assign
                          (see nextFreeSlot), so this stays correct even when a
                          middle delete left a gap. */}
                      {canManage && onCellClick && (rows.length > 0 || orphans.length > 0) && rows.length < MAX_SLOTS && (
                        <button
                          type="button"
                          aria-label="Assign the next caregiver to this cell"
                          title="Assign the next caregiver"
                          draggable={false}
                          onMouseDown={(e) => e.stopPropagation()}
                          onDragStart={(e) => e.preventDefault()}
                          onClick={(e) => {
                            e.stopPropagation();
                            onFocusCell?.(r, c);
                            onCellClick(home, d, rows);
                          }}
                          className="rounded border border-dashed border-border px-1.5 py-1 text-center text-[11px] text-muted-foreground transition-colors hover:border-primary/60 hover:bg-accent hover:text-foreground focus:outline-none focus:ring-1 focus:ring-primary"
                        >
                          + assign
                        </button>
                      )}
                      {/* Explicit, labelled way into the cell's details dialog
                          (breaks, attendance, lead note, split). Before this, the
                          ONLY way in was tapping the unlabelled blank area below the
                          chip — undiscoverable, especially on touch. This control
                          takes over that blank zone with a visible label. Like the
                          break badge, it swallows its own events so it can never
                          reach the cell's click / drag / delete handlers. */}
                      {rows.length > 0 && onCellClick && (
                        <button
                          type="button"
                          aria-label="Open shift details — breaks, attendance, notes, split"
                          title="Open details — breaks, attendance, notes, split"
                          draggable={false}
                          onMouseDown={(e) => e.stopPropagation()}
                          onDragStart={(e) => e.preventDefault()}
                          onClick={(e) => {
                            e.stopPropagation();
                            onFocusCell?.(r, c);
                            onCellClick(home, d, rows);
                          }}
                          className="mt-0.5 flex w-full items-center justify-center gap-1 rounded border border-dashed border-border px-1.5 py-1 text-[10px] font-medium text-muted-foreground transition-colors hover:border-primary/60 hover:bg-accent hover:text-foreground focus:outline-none focus:ring-1 focus:ring-primary"
                        >
                          <SlidersHorizontal className="h-3 w-3" /> Details
                        </button>
                      )}
                    </div>
                  </td>
                );
              })}
            </tr>
          ))}
          {homes.length === 0 && !loading && (
            <tr>
              <td colSpan={days.length + 1} className="p-6 text-center text-muted-foreground">
                {emptyMessage}
              </td>
            </tr>
          )}
        </tbody>
      </table>
    </div>
  );
}
