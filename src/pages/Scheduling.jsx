import React, { useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient, keepPreviousData } from "@tanstack/react-query";
import { eachDayOfInterval, parseISO, format, getDay } from "date-fns";
import { Pin, Download, CopyPlus, Users, ListChecks, Filter, CalendarDays, CalendarRange, Calendar, ChevronLeft, ChevronRight } from "lucide-react";
import PageHeader from "@/components/PageHeader";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useToast } from "@/components/ui/use-toast";
import { useAuth } from "@/lib/AuthContext";
import { useSearchParams } from "react-router-dom";
import { useOverseerAccess } from "@/hooks/useOverseerAccess";
import { isOverseerRole, accessHomeIds } from "@/lib/overseerAccess";
import { schedulingCaps } from "@/components/scheduling/permissions";
import PayPeriodHeader from "@/components/scheduling/PayPeriodHeader";
import ScheduleGrid, { cellDomId } from "@/components/scheduling/ScheduleGrid";
import SummaryTiles from "@/components/scheduling/SummaryTiles";
import NeedsAttentionPanel from "@/components/scheduling/NeedsAttentionPanel";
import IssueBanner from "@/components/scheduling/IssueBanner";
import CellActionsDialog from "@/components/scheduling/CellActionsDialog";
import CopyLastWeekDialog from "@/components/scheduling/CopyLastWeekDialog";
import CaregiverDetailPanel from "@/components/scheduling/CaregiverDetailPanel";
import AvailableStaffPanel from "@/components/scheduling/AvailableStaffPanel";
import SplitShiftDialog from "@/components/scheduling/SplitShiftDialog";
import PartialDayHandoverDialog from "@/components/scheduling/PartialDayHandoverDialog";
import SameDayTimesheetPrompt from "@/components/scheduling/SameDayTimesheetPrompt";
import UnavailabilityBlockDialog from "@/components/scheduling/UnavailabilityBlockDialog";
import DoubleBookedWarningDialog from "@/components/scheduling/DoubleBookedWarningDialog";
import RemoveShiftConfirmDialog from "@/components/scheduling/RemoveShiftConfirmDialog";
import MoveOrSplitDialog from "@/components/scheduling/MoveOrSplitDialog";
import SwapCaregiverDialog from "@/components/scheduling/SwapCaregiverDialog";
import {
  fetchAcknowledgedUnavailability,
  buildUnavailableDayKeySet,
} from "@/lib/unavailabilityConflicts";
import {
  attemptWithOverride,
  canOverrideUnavailability,
  fetchBlockingNotice,
  NO_PERMISSION_MESSAGE,
} from "@/lib/unavailabilityOverride";
import { exportCSV } from "@/lib/reportExporters";
import { exportSchedulePdf } from "@/lib/schedulePdf";
import { computeDoublePayWarnings } from "@/lib/schedulingValidation";
import { conflictingRowsFor, formatShiftWindow } from "@/lib/doubleBooking";
import {
  planDrop,
  resolveDropAnswer,
  planRemoval,
  planSwap,
  DROP_ACTION,
  REMOVE_ACTION,
  SWAP_ACTION,
  homeLabel as homeLabelOf,
} from "@/lib/scheduleIntent";
import { detectIssues, indexOrphanTimecards, ISSUE_TYPES, shiftIsWork, isCancelledShift } from "@/lib/schedulingIssues";
import { isInsideLinkWindow } from "@/lib/timesheetLinkSend";
import { MAX_SLOTS } from "@/lib/schedulingConstants";
import {
  getPayPeriod,
  getSchedulingBootstrap,
  getPeriodAssignments,
  getPeriodAssignmentsOverseer,
  getStaffWithPayRate,
  createAssignment,
  moveAssignment,
  removeAssignmentGuarded,
  getPeriodSplitMeta,
  getPeriodTimesheetLinks,
  getPeriodTimecards,
  timecardKeySet,
  getUserDisplayNames,
  plannedShiftWindow,
  plannedMoveWindow,
  createSplitDay,
  getShiftSubmissionEvidence,
  plannedSplitLegWindow,
  setCellAck,
} from "@/lib/schedulingData";

// The board is scoped to the selected pay period (period_start → period_end, 14
// days) — the range shown in the header and navigated with the arrows. Grid,
// summary tiles, and issue detection all operate on this period only; scheduling
// the next period has not happened yet, so widening the horizon reports coverage
// gaps and issues for shifts nobody has built.

// Lowest unused slot 1..MAX_SLOTS for a cell's current rows, or 0 when the cell
// is full. Allocating the LOWEST FREE value (never rowIndex+1) is what keeps a
// non-contiguous cell — after a middle delete leaves a gap — from colliding with
// uq_assignment (facility_id, service_date, slot). Deletes never renumber; this
// allocator simply reuses the freed number on the next add.
function nextFreeSlot(rows) {
  const used = new Set((rows || []).map((r) => r.slot));
  for (let s = 1; s <= MAX_SLOTS; s++) if (!used.has(s)) return s;
  return 0;
}

// Shift a YYYY-MM-DD by N days (UTC calendar arithmetic → no DST slips).
function shiftISO(iso, days) {
  const [Y, M, D] = iso.split("-").map(Number);
  const dt = new Date(Date.UTC(Y, M - 1, D + days));
  const mm = `${dt.getUTCMonth() + 1}`.padStart(2, "0");
  const dd = `${dt.getUTCDate()}`.padStart(2, "0");
  return `${dt.getUTCFullYear()}-${mm}-${dd}`;
}

// Today's calendar date in Pacific (shifts run 07:00→next-day 06:59 PT; the
// board keys "today" off the Pacific wall-clock date, never the server's).
function pacificTodayISO() {
  try {
    return new Intl.DateTimeFormat("en-CA", {
      timeZone: "America/Los_Angeles",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(new Date());
  } catch {
    return format(new Date(), "yyyy-MM-dd");
  }
}

// Monday-start calendar week containing `iso` (UTC calendar math).
function weekRange(iso) {
  const [Y, M, D] = iso.split("-").map(Number);
  const dt = new Date(Date.UTC(Y, M - 1, D));
  const dow = dt.getUTCDay();              // 0=Sun .. 6=Sat
  const back = dow === 0 ? 6 : dow - 1;    // Monday-start
  const start = new Date(Date.UTC(Y, M - 1, D - back));
  const end = new Date(Date.UTC(Y, M - 1, D - back + 6));
  const f = (d) => `${d.getUTCFullYear()}-${`${d.getUTCMonth() + 1}`.padStart(2, "0")}-${`${d.getUTCDate()}`.padStart(2, "0")}`;
  return { start: f(start), end: f(end) };
}

// First/last calendar day of the month containing `iso` (UTC calendar math).
function monthRange(iso) {
  const [Y, M] = iso.split("-").map(Number);
  const mm = `${M}`.padStart(2, "0");
  const lastDay = new Date(Date.UTC(Y, M, 0)).getUTCDate();
  return { start: `${Y}-${mm}-01`, end: `${Y}-${mm}-${`${lastDay}`.padStart(2, "0")}` };
}

// Shift a YYYY-MM-DD by N whole months, clamped to the month's last day.
function shiftMonthISO(iso, months) {
  const [Y, M, D] = iso.split("-").map(Number);
  const base = new Date(Date.UTC(Y, M - 1 + months, 1));
  const y = base.getUTCFullYear();
  const m = base.getUTCMonth(); // 0-based
  const lastDay = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  const d = Math.min(D, lastDay);
  return `${y}-${`${m + 1}`.padStart(2, "0")}-${`${d}`.padStart(2, "0")}`;
}

// Link-window math lives in @/lib/timesheetLinkSend (isInsideLinkWindow) so the
// prompt and the board's NO LINK ISSUED flag apply the same rule.

// Build the ordered day columns for [startISO, endISO].
function buildDays(startISO, endISO) {
  if (!startISO || !endISO) return [];
  return eachDayOfInterval({ start: parseISO(startISO), end: parseISO(endISO) }).map((d) => {
    const dow = getDay(d); // 0=Sun … 6=Sat
    return {
      iso: format(d, "yyyy-MM-dd"),
      dow: format(d, "EEE"),
      label: format(d, "MMM d"),
      weekend: dow === 0 || dow === 6,
    };
  });
}

// readOnly (Administrator Overseer, Troy 2026-12-03): the SAME board, view only. It reads the narrow view
// schedule_assignment_overseer (her homes, no free text / source_name / who-when), shows her homes only and the current or last pay
// period, skips every pay, timesheet-link, timecard, notice and override read, and offers no write, detail panel, download
// or keyboard action. The database enforces it: she has no policy on schedule_assignment and no write anywhere.
// Every other role gets readOnly=false and the board exactly as before.
export default function Scheduling({ readOnly: readOnlyProp = false } = {}) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const { user, functionalRole, additionalRoles } = useAuth();
  const readOnly = readOnlyProp || isOverseerRole(functionalRole);
  const { access: overseerAccess } = useOverseerAccess({ enabled: readOnly });
  const [searchParams] = useSearchParams();
  const caps = useMemo(
    () => (readOnly ? { isAdmin: false, canManage: false, role: functionalRole || null } : schedulingCaps({ functionalRole, user })),
    [readOnly, functionalRole, user],
  );
  // Mirrors public.can_override_unavailability(). Used ONLY to decide whether to
  // offer the override at all — the database is what actually enforces it. Note
  // this is a DIFFERENT gate from caps.canManage: a Home Admin runs the board
  // day to day but may not override an approved notice.
  const canOverrideUnavail = useMemo(
    () => !readOnly && canOverrideUnavailability({ functionalRole, additionalRoles, user }),
    [readOnly, functionalRole, additionalRoles, user],
  );

  // View horizon (BUILD 8): 'day' (one date, every home — the single-day fix
  // view), 'period' (the 14-day pay period, default), or 'month'.
  const [viewModeState, setViewMode] = useState("period");
  // View only: always the pay-period view (current or last period, see anchor below).
  const viewMode = readOnly ? "period" : viewModeState;
  // Anchor date inside the displayed period. null → current period (today).
  const [anchorState, setAnchor] = useState(null);
  // Anchor date for the day / month views (independent of the pay period).
  const [viewDate, setViewDate] = useState(null); // null → today

  // Split-shift dialog (BUILD 1) + same-day timesheet prompt (BUILD 5).
  const [splitCtx, setSplitCtx] = useState(null); // { staff, serviceDate, dayLabel, dayRows }
  // PARTIAL DAY / HANDOVER — TWO caregivers dividing ONE day at ONE home. A
  // different problem from the split above (ONE caregiver, TWO homes), which is
  // left exactly as it was.
  const [handoverCtx, setHandoverCtx] = useState(null); // { home, day, rows, initialRowId }
  const [tsPrompt, setTsPrompt] = useState(null); // { assignmentId, staffName, firstName, docNoun, homeLabel, whenLabel }
  // Grid filters.
  const [llcFilter, setLlcFilter] = useState("all");
  // /scheduling?home=<facility_id> (the care-home Schedule tab and Staff Association links) opens on that home, for every seat.
  const [homeFilter, setHomeFilter] = useState(() => searchParams.get("home") || "all");
  const [search, setSearch] = useState("");
  // Issue board filter: null | 'uncovered' | 'issues' | 'available' | <issueType>.
  const [boardFilter, setBoardFilter] = useState(null);
  const [showAttention, setShowAttention] = useState(true);
  // Cell dialog + side panels.
  const [selectedCell, setSelectedCell] = useState(null); // { home, day }
  const [removeTarget, setRemoveTarget] = useState(null); // { row, caregiverName, homeLabel, dateLabel }
  const [removeChecking, setRemoveChecking] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [manualOnly, setManualOnly] = useState(false); // review filter: manual break overrides only
  const [copyOpen, setCopyOpen] = useState(false);
  const [caregiver, setCaregiver] = useState(null);
  const [showStaffRail, setShowStaffRail] = useState(false);
  // Keyboard + copy/paste (BUILD 4).
  const [focusedCell, setFocusedCell] = useState(null); // { r, c } into filteredHomes × days
  const [conflictCells, setConflictCells] = useState(null); // Set of "facilityId|iso" — both sides of a double-booking
  const [clipboard, setClipboard] = useState(null); // { rows: [{ staff_id, source_name }] }
  const [copiedCellKey, setCopiedCellKey] = useState(null);
  const gridWrapRef = useRef(null);

  const todayISO = useMemo(() => pacificTodayISO(), []);
  // View only (owner decision 2026-12-18): the overseer may look at the current pay period or the one before it, nothing else.
  // Any anchor she sets is read as "last period" (today minus 14 days); no anchor is the current period.
  const anchor = readOnly ? (anchorState ? shiftISO(todayISO, -14) : null) : anchorState;

  const payRateQ = useQuery({ queryKey: ["sched-has-payrate"], queryFn: getStaffWithPayRate, staleTime: 5 * 60 * 1000, enabled: !readOnly });

  const periodQ = useQuery({
    queryKey: ["sched-payperiod", anchor],
    queryFn: () => getPayPeriod(anchor),
    placeholderData: keepPreviousData,
  });
  const period = periodQ.data;

  // The visible range depends on the view (BUILD 8): a single day, the 14-day
  // pay period, or the whole month. Day/month key off viewDate (default today);
  // the pay period comes from the RPC as before.
  const effViewDate = viewDate || todayISO;
  const { rangeStart, rangeEnd } = useMemo(() => {
    if (viewMode === "day") return { rangeStart: effViewDate, rangeEnd: effViewDate };
    if (viewMode === "week") { const w = weekRange(effViewDate); return { rangeStart: w.start, rangeEnd: w.end }; }
    if (viewMode === "month") {
      const m = monthRange(effViewDate);
      return { rangeStart: m.start, rangeEnd: m.end };
    }
    return { rangeStart: period?.period_start || null, rangeEnd: period?.period_end || null };
  }, [viewMode, effViewDate, period?.period_start, period?.period_end]);

  const assignmentsQ = useQuery({
    queryKey: readOnly ? ["sched-assignments-overseer", rangeStart, rangeEnd] : ["sched-assignments", rangeStart, rangeEnd],
    queryFn: () => (readOnly ? getPeriodAssignmentsOverseer(rangeStart, rangeEnd) : getPeriodAssignments(rangeStart, rangeEnd)),
    enabled: !!rangeStart && !!rangeEnd,
    placeholderData: keepPreviousData,
  });

  // Staff, homes and LLC labels. Everyone but the view-only seat reads the whole directory, as before. The view-only seat (the
  // Administrator Overseer) reads the SAME directory narrowed to the caregivers on shifts at her homes (ids taken from the rows
  // just loaded from schedule_assignment_overseer) and without phone or email, so it waits for those rows.
  const overseerStaffIds = useMemo(
    () => (readOnly ? [...new Set((assignmentsQ.data || []).map((a) => a.staff_id).filter(Boolean))].sort() : null),
    [readOnly, assignmentsQ.data],
  );
  const bootstrapQ = useQuery({
    queryKey: readOnly ? ["sched-bootstrap", "overseer", overseerStaffIds] : ["sched-bootstrap"],
    queryFn: () => getSchedulingBootstrap(readOnly ? { staffIds: overseerStaffIds } : undefined),
    enabled: !readOnly || !!assignmentsQ.data,
    staleTime: 5 * 60 * 1000,
  });

  // Split-shift metadata (BUILD 1/2) — best-effort; empty until the additive
  // migration lands, so the board never breaks. Merged onto assignment rows by id.
  const splitMetaQ = useQuery({
    queryKey: ["sched-split", rangeStart, rangeEnd],
    queryFn: () => getPeriodSplitMeta(rangeStart, rangeEnd),
    enabled: !readOnly && !!rangeStart && !!rangeEnd,
    placeholderData: keepPreviousData,
  });

  // Which shifts already had a timesheet link issued (BUILD 5).
  const tsLinksQ = useQuery({
    queryKey: ["sched-tslinks", rangeStart, rangeEnd],
    queryFn: () => getPeriodTimesheetLinks(rangeStart, rangeEnd),
    enabled: !readOnly && !!rangeStart && !!rangeEnd,
    placeholderData: keepPreviousData,
  });

  // Every timecard in the visible range. Two jobs: it pairs with tsLinksQ so the
  // NO LINK ISSUED detector never flags a shift whose hours arrived by some other
  // route, AND it is what puts an ORPHAN card on the board — a timecard whose
  // caregiver has no schedule row at that home that day belongs to no assignment,
  // so before this it rendered nowhere at all (see the 7/31 Abundant Peace case
  // in schedulingIssues.js).
  const timecardsQ = useQuery({
    queryKey: ["sched-timecards", rangeStart, rangeEnd],
    queryFn: () => getPeriodTimecards(rangeStart, rangeEnd),
    enabled: !readOnly && !!rangeStart && !!rangeEnd,
    placeholderData: keepPreviousData,
  });
  const timecardKeys = useMemo(
    () => (timecardsQ.data ? timecardKeySet(timecardsQ.data) : null),
    [timecardsQ.data],
  );

  // Assignment rows enriched with split metadata (split_group_id, is_pay_home).
  const assignments = useMemo(() => {
    const base = assignmentsQ.data || [];
    const meta = splitMetaQ.data || [];
    if (!meta.length) return base;
    const byId = {};
    meta.forEach((m) => { byId[m.id] = m; });
    return base.map((a) => (byId[a.id]
      ? { ...a, split_group_id: byId[a.id].split_group_id, is_pay_home: byId[a.id].is_pay_home }
      : a));
  }, [assignmentsQ.data, splitMetaQ.data]);

  // ── Cancelled shifts (schedule_assignment.status) ──────────────────────────
  // The board READS the recorded status; it never infers one and never writes
  // one. A cancelled shift is not work: it is excluded from every issue
  // detector, every review count and Coverage % — but it still RENDERS in its
  // cell, with its note, because that note records who cancelled it and why.
  // `liveAssignments` is the roster of real work; `assignments` stays whole for
  // display. shiftIsWork keeps the one exception: a cancelled shift that carries
  // a timecard is real work that still has to be reviewed and paid.
  //
  // `timecardKeys` is derived from the timecard ROWS above (timecardKeySet), not
  // read straight off the query: the board now loads the cards themselves so it
  // can render the orphans, and shiftIsWork still wants the same key Set it has
  // always been given. Null until they load — a slow read must not turn every
  // cancelled shift into "not work".
  const liveAssignments = useMemo(
    () => assignments.filter((a) => shiftIsWork(a, timecardKeys)),
    [assignments, timecardKeys],
  );
  // Assignment ids the board must render as CANCELLED (the chip treatment and
  // the note). Includes a cancelled-with-timecard row: it is still cancelled and
  // must say so — it simply also still counts everywhere a timecard matters.
  const cancelledIds = useMemo(
    () => new Set(assignments.filter((a) => isCancelledShift(a)).map((a) => a.id)),
    [assignments],
  );

  // Who overrode an approved notice, for the OVERRIDE badge's tooltip. Keyed off
  // the ids actually present in the window, so a board with no overrides makes
  // no query at all. Enhancement-only — the badge renders either way.
  const overriderIds = useMemo(() => {
    const ids = new Set();
    (assignmentsQ.data || []).forEach((a) => {
      if (a.unavailability_override && a.unavailability_override_by) ids.add(a.unavailability_override_by);
    });
    return [...ids].sort();
  }, [assignmentsQ.data]);
  const overriderNamesQ = useQuery({
    queryKey: ["sched-overriders", overriderIds],
    queryFn: () => getUserDisplayNames(overriderIds),
    enabled: !readOnly && overriderIds.length > 0,
    staleTime: 5 * 60 * 1000,
  });

  // Acknowledged unavailability overlapping the visible window — drives the
  // calendar marker on the grid. NOT a guard: the database trigger decides what
  // may be scheduled (see the block-and-override plumbing below).
  const unavailabilityQ = useQuery({
    queryKey: ["sched-acknowledged-unavailability", rangeStart, rangeEnd],
    queryFn: () => fetchAcknowledgedUnavailability(rangeStart, rangeEnd),
    enabled: !readOnly && !!rangeStart && !!rangeEnd,
    placeholderData: keepPreviousData,
  });

  const days = useMemo(() => buildDays(rangeStart, rangeEnd), [rangeStart, rangeEnd]);

  const unavailRows = unavailabilityQ.data || [];
  // Still used for the calendar marker on the grid ("UNAVAIL" chip badge). It is
  // NO LONGER a guard: the database trigger decides what may be scheduled, so a
  // stale or partially-loaded window can never let a shift through by accident.
  const unavailDayKeys = useMemo(() => buildUnavailableDayKeySet(unavailRows, days), [unavailRows, days]);

  // ── Block-and-override plumbing ─────────────────────────────────────────────
  // The write is ATTEMPTED first. If trg_block_schedule_unavailability refuses it
  // (23514, "… is unavailable …"), we re-read the covering notice, open
  // UnavailabilityBlockDialog with the real facts, and — if the scheduler types a
  // reason and confirms — retry the SAME write with the override columns set.
  // A promise bridges the async write to the modal: requestOverride resolves with
  // the typed reason, or null when the user backs out.
  const [overrideRequest, setOverrideRequest] = useState(null);
  const overrideResolverRef = useRef(null);
  // Double-booking warning request, on the same promise-bridge pattern. A
  // SEPARATE bridge from the unavailability one on purpose: they are different
  // questions, they can both apply to one write, and each must be answered on its
  // own terms rather than one silently standing in for the other.
  const [doubleBookRequest, setDoubleBookRequest] = useState(null);
  const doubleBookResolverRef = useRef(null);
  // Move-or-split (confirmations 1 + 2) and caregiver-swap (confirmation 4) use
  // the SAME promise-bridge pattern, each with its own resolver. Separate
  // bridges on purpose: these are different questions about different facts, and
  // more than one of them can apply to a single write. One answer must never be
  // allowed to stand in for another.
  const [moveSplitRequest, setMoveSplitRequest] = useState(null);
  const moveSplitResolverRef = useRef(null);
  const [swapRequest, setSwapRequest] = useState(null);
  const swapResolverRef = useRef(null);
  const openOverrideDialog = (request) => new Promise((resolve) => {
    overrideResolverRef.current = resolve;
    setOverrideRequest(request);
  });
  const resolveOverride = (value) => {
    const r = overrideResolverRef.current;
    overrideResolverRef.current = null;
    setOverrideRequest(null);
    if (r) r(value);
  };
  const toastNoPermission = () => toast({
    variant: "destructive",
    title: "Can’t schedule over approved time off",
    description: NO_PERMISSION_MESSAGE,
  });
  // Build the (err) => Promise<reason|null> callback attemptWithOverride wants.
  // The notice is re-read from time_off at this point rather than taken from the
  // loaded window, so the dialog states the notice the TRIGGER matched.
  const requestOverrideFor = (staffId, staffName, serviceDateISO) => async () => {
    const notice = await fetchBlockingNotice(staffId, serviceDateISO);
    return openOverrideDialog({ name: staffName, serviceDate: serviceDateISO, notice });
  };
  // One call site for "do this write, and offer the override if the DB says no".
  const withOverride = (staffId, staffName, serviceDateISO, run) => attemptWithOverride({
    run,
    canOverride: canOverrideUnavail,
    requestOverride: requestOverrideFor(staffId, staffName, serviceDateISO),
    onDenied: toastNoPermission,
  });

  // ── Double-booking warning, at the POINT OF CREATION ────────────────────────
  // Catching double-bookings only when the schedule is copied forward would let
  // every hand-made one through — and hand-made is how the 60 already on the
  // board came to exist; the copy only reproduced them. So the same rule runs
  // the moment a caregiver is dropped onto a cell, pasted into one, moved, or
  // picked in the shift drawer.
  //
  // It WARNS; it does not block. The database owns hard refusals (that is the
  // unavailability trigger's job); this is a judgement the office is allowed to
  // make, and the harm being prevented is it happening silently.
  const askDoubleBooking = (request) => new Promise((resolve) => {
    doubleBookResolverRef.current = resolve;
    setDoubleBookRequest(request);
  });
  const resolveDoubleBooking = (value) => {
    const r = doubleBookResolverRef.current;
    doubleBookResolverRef.current = null;
    setDoubleBookRequest(null);
    if (r) r(value);
  };

  const askMoveOrSplit = (request) => new Promise((resolve) => {
    moveSplitResolverRef.current = resolve;
    setMoveSplitRequest(request);
  });
  const resolveMoveOrSplit = (value) => {
    const r = moveSplitResolverRef.current;
    moveSplitResolverRef.current = null;
    setMoveSplitRequest(null);
    if (r) r(value);
  };

  const askSwap = (request) => new Promise((resolve) => {
    swapResolverRef.current = resolve;
    setSwapRequest(request);
  });
  const resolveSwap = (value) => {
    const r = swapResolverRef.current;
    swapResolverRef.current = null;
    setSwapRequest(null);
    if (r) r(value);
  };

  // ── Move-or-split, at the point of the drag (confirmations 1 + 2) ──────────
  // Changing who or where on a shift used to strand the caregiver's document
  // link silently. The database side is fixed —
  // trg_timesheet_link_on_schedule_change revokes a link that no longer names
  // the person on the board and queues a replacement — but it cannot know
  // whether a same-day hop between two homes was a MOVE (one shift, new home)
  // or a SPLIT (two shifts, one paying home). The rows look identical
  // afterwards. This asks, and the answer is written as split_group_id +
  // is_pay_home rather than left for something downstream to infer.
  //
  // Nothing here touches timesheet_link. The popups capture intent; the
  // database acts on it.

  // A home as the dialogs name it: number AND name, its company by name, and
  // that company's own word for the caregiver document.
  const homeInfoFor = (facilityId) => {
    const f = facById[facilityId];
    if (!f) return { id: facilityId, label: "another home", llcLabel: null, docNoun: "Timesheet" };
    return {
      id: facilityId,
      label: homeLabelOf({ home_number: f.home_number, name: f.name }),
      llcLabel: f.llc_label || null,
      docNoun: docNounForFacility(facilityId),
    };
  };

  const dayLabelFor = (iso) => {
    const d = days.find((x) => x.iso === iso);
    if (d) return `${d.dow} ${d.label}`;
    try { return format(parseISO(iso), "EEE, MMM d"); } catch { return iso; }
  };

  /**
   * Ask "is this a move, or a split shift?" when the change warrants it, and
   * return the write to perform.
   *
   *   null                      no question applied — the caller proceeds exactly
   *                             as it did before this PR.
   *   { action: 'none' }        cancelled out, or answered incompletely (a split
   *                             with no paying home). NOTHING is written and the
   *                             board is left untouched.
   *   { action: 'move' }        move `pairRow` to the dropped-on cell.
   *   { action: 'split' }       keep `pairRow` and build the second leg, linked,
   *                             with the chosen paying home.
   *   { action: 'create' }      "keep both, separately" — the pre-existing
   *                             behaviour, now a stated choice.
   *
   * Only LIVE shifts are considered: a cancelled shift is one nobody will work,
   * so it can be neither the other half of a split nor the thing being moved.
   */
  const askHomeChangeIntent = async ({ kind, row, target, caregiverName, allowKeepBoth }) => {
    const plan = planDrop({ kind, row, target, dayRows: liveAssignments });
    if (!plan) return null;
    const answer = await askMoveOrSplit({
      kind: plan.kind,
      caregiverName,
      dayLabel: dayLabelFor(plan.serviceDate),
      toHome: homeInfoFor(plan.toFacilityId),
      candidates: plan.candidates.map((r) => ({ row: r, home: homeInfoFor(r.facility_id) })),
      defaultLeaveTime: "15:00",
      defaultArriveTime: "15:30",
      allowKeepBoth: !!allowKeepBoth,
    });
    return resolveDropAnswer({ plan, answer });
  };

  // Build the second leg of a split from an answered move-or-split question.
  // Returns true when the split was written. The unavailability trigger can
  // still refuse the insert, and it gets the same override treatment every other
  // creation path gets — createSplitDay does nothing else before that insert, so
  // a refusal leaves no half-built split behind.
  const writeSplitFromIntent = async (intent, home, day, staffName) => {
    const slot = nextFreeSlot(cellIndex[`${home.id}|${day.iso}`] || []);
    if (!slot) {
      toast({ variant: "destructive", title: "Cell is full", description: `All ${MAX_SLOTS} slots are filled — free one first.` });
      return false;
    }
    const stay = intent.pairRow;
    // Check the SECOND leg against the rest of the caregiver's day using the
    // instants createSplitDay will actually store. The paired home cannot clash
    // (the travel gap was just validated against it); a THIRD home on the same
    // day still can.
    const leg = plannedSplitLegWindow(day.iso, intent.arriveTime);
    const okToBook = await confirmNotDoubleBooked({
      staffId: stay.staff_id, staffName, serviceDate: day.iso, facilityId: home.id,
      ...leg, excludeId: stay.id,
    });
    if (!okToBook) return false;
    const r = await withOverride(stay.staff_id, staffName, day.iso, (override) => createSplitDay({
      stayRow: stay,
      toFacilityId: home.id,
      slot,
      payHomeId: intent.payHomeId,
      leaveTime: intent.leaveTime,
      arriveTime: intent.arriveTime,
      staff_id: stay.staff_id,
      source_name: stay.source_name,
      ...override,
    }));
    if (!r.ok) return false; // blocked and not overridden — already explained
    const payHome = homeInfoFor(intent.payHomeId);
    toast({
      title: "Saved as a split shift",
      description: `${payHome.label}${payHome.llcLabel ? ` — ${payHome.llcLabel}` : ""} pays the day.`,
    });
    return true;
  };

  // ── Swapping the person on a shift (confirmation 4) ────────────────────────
  // Handed to the cell dialog, which owns the staff picker. Returns true when
  // the reassignment may proceed. A shift the outgoing caregiver has ALREADY
  // submitted against is refused outright and names them: that submission is
  // somebody's hours, it may already be approved, and it may already be on the
  // wrong company. The trigger takes the same position on a 'used' link, so
  // letting it through here would only produce a critical alert after the fact.
  const confirmSwap = async ({ row, incomingStaffId, incomingName }) => {
    if (!row) return true;
    const first = planSwap({ outgoingStaffId: row.staff_id, incomingStaffId });
    // Filling an empty slot is a creation, not a swap; picking the same person
    // again is not a change. Neither needs a question.
    if (first.action === SWAP_ACTION.SWAP && first.kind === "fill_empty") return true;
    if (first.action === SWAP_ACTION.NONE && first.reason === "no_change") return true;

    const submission = await getShiftSubmissionEvidence(row, (id) => staffById[id]?.name || null);
    const home = facById[row.facility_id];
    const request = {
      outgoingName: staffById[row.staff_id]?.name || row.source_name || "The caregiver on this shift",
      incomingName: incomingName || null,
      homeLabel: home ? homeLabelOf({ home_number: home.home_number, name: home.name }) : "",
      llcLabel: home?.llc_label || null,
      dayLabel: dayLabelFor(row.service_date),
      docNoun: docNounForFacility(row.facility_id),
      submission,
    };
    const decided = planSwap({ outgoingStaffId: row.staff_id, incomingStaffId, submission });
    if (decided.action === SWAP_ACTION.REFUSE) {
      await askSwap(request); // refusal has no confirm button; whatever it resolves, we stop
      return false;
    }
    const confirmed = await askSwap(request);
    return planSwap({
      outgoingStaffId: row.staff_id, incomingStaffId, submission, confirmed: !!confirmed,
    }).action === SWAP_ACTION.SWAP;
  };

  /**
   * True when this shift may be written. Opens the warning ONLY when the
   * caregiver already holds an OVERLAPPING shift at a different home that day —
   * a non-overlapping second home is a split day (a mid-day handover) and passes
   * silently, exactly as it should.
   *
   * `shift_start`/`shift_end` must be the instants that will actually be STORED,
   * which is why they come from plannedShiftWindow / plannedMoveWindow rather
   * than being re-derived here: a check that guesses different times from the
   * write it guards is worse than no check.
   */
  const confirmNotDoubleBooked = async ({ staffId, staffName, serviceDate, facilityId, shift_start, shift_end, excludeId }) => {
    // Unlinked spreadsheet names carry no identity we can follow across homes,
    // so there is nothing to compare them against. Never a false warning.
    if (!staffId || !serviceDate || !facilityId) return true;
    // LIVE shifts only. A CANCELLED shift is one nobody will work, so it can
    // never be the other half of a double-booking — warning against one would
    // stop a scheduler placing a caregiver on a day that is genuinely free.
    const dayRows = liveAssignments.filter(
      (a) => a.staff_id === staffId && a.service_date === serviceDate,
    );
    const clashes = conflictingRowsFor(
      { facility_id: facilityId, shift_start, shift_end },
      dayRows,
      excludeId,
    );
    if (!clashes.length) return true;
    const homeName = (id) => {
      const f = facById[id];
      return f ? `H${f.home_number} ${f.name}` : "another home";
    };
    const ok = await askDoubleBooking({
      name: staffName || staffById[staffId]?.name || "This caregiver",
      serviceDate,
      homeName: homeName(facilityId),
      timeLabel: formatShiftWindow(shift_start, shift_end),
      clashes: clashes.map((c) => ({
        homeName: homeName(c.facility_id),
        timeLabel: formatShiftWindow(c.shift_start, c.shift_end),
      })),
    });
    return !!ok;
  };

  const { staffById = {}, homes: allHomes = [], facById = {}, llcOptions: allLlcOptions = [] } = bootstrapQ.data || {};
  // View only: her homes only (overseer_portal_my_access), and only their LLCs in the filter. Until access loads, none.
  const myHomeIds = useMemo(() => (readOnly ? new Set(accessHomeIds(overseerAccess)) : null), [readOnly, overseerAccess]);
  const homes = useMemo(() => (myHomeIds ? allHomes.filter((h) => myHomeIds.has(h.id)) : allHomes), [allHomes, myHomeIds]);
  const llcOptions = useMemo(
    () => (myHomeIds ? allLlcOptions.filter((o) => homes.some((h) => h.llc_id === o.llc_id)) : allLlcOptions),
    [allLlcOptions, homes, myHomeIds],
  );
  // The LLC's own name for the caregiver document. Before the bootstrap resolves
  // there is nothing to resolve against, so it degrades to the same "Timesheet"
  // fallback the shared email renderer uses for a blank doc_noun.
  const docNounForFacility = bootstrapQ.data?.docNounForFacility || (() => "Timesheet");
  // Active staff only — feeds coverage/"available" detection.
  const staffList = useMemo(
    () => (bootstrapQ.data?.staff || []).filter((s) => s.status === "active"),
    [bootstrapQ.data],
  );
  // Everyone schedulable — active first, inactive last (BUILD 7 keeps inactive in
  // the drag list + pickers so they can still be scheduled, shown clearly in red).
  const assignableStaff = useMemo(() => {
    const all = bootstrapQ.data?.staff || [];
    return [...all].sort((a, b) => {
      const ai = a.status && a.status !== "active" ? 1 : 0;
      const bi = b.status && b.status !== "active" ? 1 : 0;
      if (ai !== bi) return ai - bi;
      return String(a.name).localeCompare(String(b.name));
    });
  }, [bootstrapQ.data]);

  // cellIndex: "facilityId|serviceDate" → assignment rows (already slot-sorted).
  const cellIndex = useMemo(() => {
    const idx = {};
    assignments.forEach((row) => {
      const k = `${row.facility_id}|${row.service_date}`;
      (idx[k] || (idx[k] = [])).push(row);
    });
    return idx;
  }, [assignments]);

  // Manual break overrides in view (review filter): cell keys that carry ≥1
  // pinned break, and the total count for the toolbar badge. Live rows only —
  // a pinned break on a cancelled shift is nothing to review.
  const manualBreak = useMemo(() => {
    const keys = new Set();
    let count = 0;
    liveAssignments.forEach((row) => {
      if (!row.breaks_manual) return;
      count += 1;
      keys.add(`${row.facility_id}|${row.service_date}`);
    });
    return { keys, count };
  }, [liveAssignments]);

  // Trainee-flagged shifts in the visible window: the cell keys carrying ≥1
  // trainee row (for the "Trainee" board filter) and the total count for the
  // filter chip. is_trainee is a visual/operational marker only — it never
  // touches pay, rates, or coverage math.
  // Live rows only: a cancelled trainee shift is nobody shadowing anybody.
  const trainee = useMemo(() => {
    const keys = new Set();
    let count = 0;
    liveAssignments.forEach((row) => {
      if (!row.is_trainee) return;
      count += 1;
      keys.add(`${row.facility_id}|${row.service_date}`);
    });
    return { keys, count };
  }, [liveAssignments]);

  // ── Issue detection (BUILD 1) — the single source of truth for problems ─────
  const detection = useMemo(
    () =>
      detectIssues({
        assignments,
        staffById,
        facById,
        homes,
        days,
        staffWithPayRate: payRateQ.data || null,
        activeStaff: staffList,
        // NO LINK ISSUED is opt-in: only run it once the link map has actually
        // loaded, so a slow/failed read can never flag every shift on the board.
        timesheetLinks: tsLinksQ.data || null,
        // detectIssues drops cancelled shifts itself (shiftIsWork), so the whole
        // board — tiles, banner, "Issues only", Needs attention — reads one
        // detection result and can never disagree about what counts.
        timecardKeys,
        // Opt-in exactly like the link map: null until the cards have actually
        // loaded, so a slow or failed read never invents (or silences) a flag.
        timecards: timecardsQ.data || null,
        // The view-only board's staff read carries no email addresses, so NO EMAIL is not judged there.
        emailsKnown: !readOnly,
      }),
    [assignments, staffById, facById, homes, days, payRateQ.data, staffList, tsLinksQ.data, timecardKeys, timecardsQ.data, readOnly],
  );
  const cellIssues = detection.cellIssues;

  // Timecards with NO schedule row for their caregiver at that home-day, indexed
  // by cell so the grid can render them beside the assignments. Same helper the
  // issue detector uses, so a chip on the board and the flag in the panel can
  // never disagree about which cards are orphans.
  const orphanIndex = useMemo(
    () => indexOrphanTimecards({ assignments, timecards: timecardsQ.data || [], days }).orphansByCell,
    [assignments, timecardsQ.data, days],
  );
  const availableSet = useMemo(() => new Set(detection.availableStaffIds), [detection.availableStaffIds]);

  // Per-issue-type counts for the colour-coded banner (one pill per type).
  const issueCountsByType = useMemo(() => {
    const c = {};
    detection.issues.forEach((i) => { c[i.type] = (c[i.type] || 0) + 1; });
    return c;
  }, [detection.issues]);

  // Per-caregiver day count across the visible range (BUILD 4 — overwork).
  // Live rows only — a cancelled shift is not a day worked, and this number is
  // the overwork warning on every chip.
  const dayCountByStaff = useMemo(() => {
    const seen = {};
    liveAssignments.forEach((a) => {
      if (!a.staff_id) return;
      (seen[a.staff_id] || (seen[a.staff_id] = new Set())).add(a.service_date);
    });
    const out = {};
    Object.keys(seen).forEach((id) => { out[id] = seen[id].size; });
    return out;
  }, [liveAssignments]);

  // Which staff occupy each home (for the caregiver search filter). Orphan
  // timecards count: someone whose only trace at a home is a timecard is exactly
  // the person a search for their name has to find — that is the whole bug.
  const staffByHome = useMemo(() => {
    const m = {};
    const add = (facilityId, staffId) => {
      if (staffId) (m[facilityId] || (m[facilityId] = new Set())).add(staffId);
    };
    assignments.forEach((a) => add(a.facility_id, a.staff_id));
    orphanIndex.forEach((cards) => cards.forEach((t) => add(t.facility_id, t.staff_id)));
    return m;
  }, [assignments, orphanIndex]);

  // Staff ids whose name/aka matches the search (highlighted across the board).
  const matchedStaffIds = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return null;
    const set = new Set();
    Object.values(staffById).forEach((s) => {
      const hay = `${s.name} ${(s.aka || []).join(" ")}`.toLowerCase();
      if (hay.includes(q)) set.add(s.id);
    });
    return set;
  }, [search, staffById]);

  // Step 4 — same-LLC double-pay guard (finer than double-booking; feeds the
  // cell dialog's warning of same-staff/same-LLC/same-day).
  // Live rows only: a cancelled shift is never paid, so it can never double-pay.
  const { byDate: warnByDate } = useMemo(
    () => computeDoublePayWarnings(liveAssignments, facById),
    [liveAssignments, facById],
  );

  // Grid issue-filter predicate.
  const gridFilterActive = !!boardFilter && boardFilter !== "available";
  const matchCell = (ck) => {
    // "Trainee" is not an issue — it filters to cells carrying a trainee shift.
    if (boardFilter === "trainee") return trainee.keys.has(ck);
    const entries = cellIssues.get(ck);
    if (!entries) return false;
    if (boardFilter === "uncovered") return entries.some((e) => e.type === "uncovered");
    // "Issues only" = real problems: neither coverage gaps nor intentional splits.
    if (boardFilter === "issues") return entries.some((e) => e.type !== "uncovered" && e.type !== "split_shift");
    return entries.some((e) => e.type === boardFilter); // a specific issue type

  };

  // Combined cell predicate: the issue filter (when active) AND the manual-break
  // review filter (when active). Drives both cell dimming and home filtering.
  const anyGridFilter = gridFilterActive || manualOnly;
  const matchCellCombined = (ck) => {
    if (gridFilterActive && !matchCell(ck)) return false;
    if (manualOnly && !manualBreak.keys.has(ck)) return false;
    return true;
  };

  // Apply LLC / home / search / issue / manual-break filters to the grid rows.
  const filteredHomes = useMemo(() => {
    const q = search.trim().toLowerCase();
    return homes.filter((h) => {
      if (llcFilter !== "all" && h.llc_id !== llcFilter) return false;
      if (homeFilter !== "all" && h.id !== homeFilter) return false;
      if (q) {
        const homeHit = `h${h.home_number} ${h.name} ${h.llc_label}`.toLowerCase().includes(q);
        const staffHit = matchedStaffIds && staffByHome[h.id] && [...staffByHome[h.id]].some((id) => matchedStaffIds.has(id));
        if (!homeHit && !staffHit) return false;
      }
      if (anyGridFilter) {
        const anyMatch = days.some((d) => matchCellCombined(`${h.id}|${d.iso}`));
        if (!anyMatch) return false;
      }
      return true;
    });
  }, [homes, llcFilter, homeFilter, search, matchedStaffIds, staffByHome, anyGridFilter, gridFilterActive, manualOnly, manualBreak, boardFilter, days, cellIssues, trainee]);

  // Keep the focused cell inside the (possibly re-filtered) bounds.
  useEffect(() => {
    if (!focusedCell) return;
    if (focusedCell.r >= filteredHomes.length || focusedCell.c >= days.length) setFocusedCell(null);
  }, [filteredHomes.length, days.length, focusedCell]);

  const loadError = bootstrapQ.error || periodQ.error || assignmentsQ.error;
  if (loadError) console.error("[Scheduling] load error", loadError);

  const refreshAssignments = () => {
    qc.invalidateQueries({ queryKey: ["sched-assignments", rangeStart, rangeEnd] });
    qc.invalidateQueries({ queryKey: ["sched-split", rangeStart, rangeEnd] });
    qc.invalidateQueries({ queryKey: ["sched-tslinks", rangeStart, rangeEnd] });
    qc.invalidateQueries({ queryKey: ["sched-timecards", rangeStart, rangeEnd] });
  };

  // Attendance from a shift chip. Same write as the cell dialog's Attendance box
  // (setCellAck), same success toast, same grid refresh. Resolves true on success
  // so the chip menu can close its dialog; a failure toasts and resolves false.
  const onChipAttendance = async (row, payload, message) => {
    try {
      await setCellAck(row.id, payload);
      if (message) toast({ title: message });
      refreshAssignments();
      return true;
    } catch (err) {
      console.error("[Scheduling] attendance write failed:", err);
      toast({ variant: "destructive", title: "Save failed", description: err?.message || err?.details || String(err) });
      return false;
    }
  };

  const assignmentsById = useMemo(() => {
    const idx = {};
    assignments.forEach((r) => { idx[r.id] = r; });
    return idx;
  }, [assignments]);

  // Shifts carrying the NO LINK ISSUED flag, for the per-chip marker. Derived from
  // `detection` rather than recomputed here so the chip, the summary tile, the
  // "Issues only" filter and the Needs-attention panel can never disagree about
  // which shifts are missing a link.
  const noTimesheetIds = useMemo(
    () => new Set(
      detection.issues.filter((i) => i.type === "no_link_issued" && i.assignmentId).map((i) => i.assignmentId),
    ),
    [detection.issues],
  );

  const onChipClick = (row) => {
    // View only: no caregiver panel (it loads contact and tax-ID context).
    if (readOnly) return;
    if (row.staff_id && staffById[row.staff_id]) setCaregiver(staffById[row.staff_id]);
    else setCaregiver({ id: null, name: row.source_name || "Unassigned", role: "", aka: [] });
  };

  // An orphan chip is a TIMECARD, not an assignment — there is nothing to move,
  // remove or confirm on it. Clicking it opens the same caregiver panel a chip
  // does, which is the one useful thing: "who is this person, and where else are
  // they this period?"
  const onOrphanClick = (tc) => onChipClick({ staff_id: tc.staff_id, source_name: null });

  // Removing a shift is destructive and has no undo here, so it always goes
  // through a confirmation naming the caregiver, home, and date. requestRemove
  // only OPENS the confirm; performRemove (below) does the actual delete once
  // the user confirms. Both the chip's × button and the keyboard Delete/Backspace
  // shortcut funnel through requestRemove — neither deletes on its own.
  const requestRemove = (row) => {
    if (!caps.canManage || !row) return;
    const home = filteredHomes.find((h) => h.id === row.facility_id);
    let dateLabel = row.service_date || "";
    try {
      if (row.service_date) dateLabel = format(parseISO(row.service_date), "EEE, MMM d, yyyy");
    } catch { /* fall back to the raw ISO date */ }
    setRemoveTarget({
      row,
      caregiverName: (row.staff_id && staffById[row.staff_id]?.name) || row.source_name || "Unassigned",
      homeLabel: home ? `H${home.home_number} ${home.name}` : "",
      dateLabel,
      // The LLC's own word for the document, because the dialog now asks what to
      // do with it and the word "timesheet" is not this company's word for it.
      docNoun: docNounForFacility(row.facility_id),
      submission: null,
    });
    // CONFIRMATION 3 — read whether this shift has ALREADY been submitted
    // against, at the moment of the removal rather than from the period map the
    // board loaded minutes ago. The dialog opens straight away and the answer
    // lands on it; until it does it shows the ordinary question, and
    // removeAssignmentGuarded is still the backstop at the database.
    setRemoveChecking(true);
    getShiftSubmissionEvidence(row, (id) => staffById[id]?.name || null)
      .then((submission) => {
        setRemoveTarget((prev) => (prev && prev.row.id === row.id ? { ...prev, submission } : prev));
      })
      .finally(() => setRemoveChecking(false));
  };

  const performRemove = async (cancelReport = true) => {
    if (!removeTarget?.row) return;
    // The pure plan is what decides, not the button: "no, they still need to
    // submit for this day" removes nothing, and an already-submitted shift is
    // never removed from here at all.
    const plan = planRemoval({ cancelReport, submission: removeTarget.submission });
    if (plan.action !== REMOVE_ACTION.REMOVE) {
      if (plan.action === REMOVE_ACTION.BLOCKED) {
        toast({
          variant: "destructive",
          title: `${plan.submitterName || "Someone"} has already submitted`,
          description: "Handle the submission on the Timesheets screen — the shift has not been removed.",
        });
      }
      setRemoveTarget(null);
      return;
    }
    setRemoving(true);
    try {
      await removeAssignmentGuarded(removeTarget.row);
      toast({ title: "Removed from shift" });
      setRemoveTarget(null);
      await refreshAssignments();
    } catch (err) {
      console.error("[Scheduling] remove failed:", err);
      const timecard = err?.code === "TIMECARD_EXISTS";
      toast({
        variant: "destructive",
        title: timecard ? "Timesheet already submitted" : "Remove failed",
        description: err?.message || err?.details || String(err),
      });
      setRemoveTarget(null);
    } finally {
      setRemoving(false);
    }
  };

  // After an assignment is placed, work out whether it falls INSIDE the link
  // window — now >= (shift_start - 15 hours) — and if so offer to issue the link
  // immediately. Inside that window the scheduled run has already passed for this
  // shift, so without this the caregiver silently receives nothing at all.
  // The noun shown is the LLC's own (llc_sender.doc_noun); the word "timesheet"
  // must never reach the scheduler or the caregiver unless that IS their noun.
  const maybePromptTimesheet = (createdRow, home, day) => {
    if (!createdRow?.staff_id) return;
    // A brand-new row can't already have a link, so the window test is the whole
    // decision here; the "no link exists" half of the rule is what the board's
    // NO LINK ISSUED flag keeps checking afterwards.
    if (!isInsideLinkWindow(createdRow.shift_start)) return;
    const staff = staffById[createdRow.staff_id];
    setTsPrompt({
      assignmentId: createdRow.id,
      staffName: staff?.name || createdRow.source_name || "",
      firstName: staff?.first || "",
      docNoun: docNounForFacility(createdRow.facility_id),
      homeLabel: home ? `H${home.home_number} ${home.name}` : "",
      whenLabel: day ? `${day.dow} ${day.label}` : "",
    });
  };

  const onCellDrop = async (home, day, payload) => {
    if (!caps.canManage || !payload) return;
    const targetRows = cellIndex[`${home.id}|${day.iso}`] || [];
    try {
      if (payload.type === "assign") {
        const staff = staffById[payload.staffId];
        if (!staff) return;
        // CONFIRMATION 2 — adding somebody who is already scheduled elsewhere
        // that day, asked BEFORE the row is created. Backing out here leaves the
        // board exactly as it was, because nothing has been written yet.
        const addIntent = await askHomeChangeIntent({
          kind: "add",
          target: { staff_id: staff.id, service_date: day.iso, facility_id: home.id },
          caregiverName: staff.name,
          allowKeepBoth: true,
        });
        if (addIntent?.action === DROP_ACTION.NONE) return;
        if (addIntent?.action === DROP_ACTION.SPLIT) {
          if (await writeSplitFromIntent(addIntent, home, day, staff.name)) await refreshAssignments();
          return;
        }
        if (addIntent?.action === DROP_ACTION.MOVE) {
          // They meant "they're working HERE now, not there" — move the shift
          // they already hold rather than creating a second one.
          const mover = addIntent.pairRow;
          const slotForMove = nextFreeSlot(targetRows);
          if (!slotForMove) {
            toast({ variant: "destructive", title: "Cell is full", description: `All ${MAX_SLOTS} slots are filled — free one first.` });
            return;
          }
          const moveWin2 = plannedMoveWindow(mover, day.iso);
          const okMove = await confirmNotDoubleBooked({
            staffId: mover.staff_id, staffName: staff.name, serviceDate: day.iso,
            facilityId: home.id, shift_start: moveWin2.shift_start, shift_end: moveWin2.shift_end,
            excludeId: mover.id,
          });
          if (!okMove) return;
          const moved = await withOverride(mover.staff_id, staff.name, day.iso, (override) => moveAssignment(mover, {
            facility_id: home.id, service_date: day.iso, slot: slotForMove, ...override,
          }));
          if (!moved.ok) return;
          toast({ title: "Assignment moved" });
          await refreshAssignments();
          return;
        }
        // No question applied, or "keep both, separately" — the original path.
        const slot = nextFreeSlot(targetRows);
        if (!slot) {
          toast({ variant: "destructive", title: "Cell is full", description: `All ${MAX_SLOTS} slots are filled — free one first.` });
          return;
        }
        // Warn BEFORE the write when this would put them at two homes at
        // overlapping times. A split day (non-overlapping) passes silently.
        const win = plannedShiftWindow({ service_date: day.iso });
        const okToBook = await confirmNotDoubleBooked({
          staffId: staff.id, staffName: staff.name, serviceDate: day.iso,
          facilityId: home.id, ...win,
        });
        if (!okToBook) return; // the scheduler backed out — nothing written
        const r = await withOverride(staff.id, staff.name, day.iso, (override) => createAssignment({
          facility_id: home.id, service_date: day.iso, slot, staff_id: staff.id, source_name: staff.name, ...override,
        }));
        if (!r.ok) return; // blocked and not overridden — the user has been told why
        toast({ title: `Assigned ${staff.name}` });
        await refreshAssignments();
        maybePromptTimesheet(r.data, home, day);
        return;
      } else if (payload.type === "move") {
        const row = assignmentsById[payload.id];
        if (!row) return;
        if (row.facility_id === home.id && row.service_date === day.iso) return;
        const moveName = row.staff_id ? (staffById[row.staff_id]?.name || row.source_name || "Caregiver") : null;
        // CONFIRMATION 1 — dragged to a DIFFERENT HOME on the same day. Move, or
        // split? Only the scheduler knows, and the rows look the same after.
        const moveIntent = await askHomeChangeIntent({
          kind: "move",
          row,
          target: { facility_id: home.id, service_date: day.iso },
          caregiverName: moveName,
          allowKeepBoth: false,
        });
        if (moveIntent?.action === DROP_ACTION.NONE) return;
        if (moveIntent?.action === DROP_ACTION.SPLIT) {
          if (await writeSplitFromIntent(moveIntent, home, day, moveName)) await refreshAssignments();
          return;
        }
        const slot = nextFreeSlot(targetRows);
        if (!slot) {
          toast({ variant: "destructive", title: "Cell is full", description: `All ${MAX_SLOTS} slots are filled — free one first.` });
          return;
        }
        // The moved row keeps its own hours, shifted by the whole-day delta, so
        // the check uses the instants moveAssignment will actually store. The row
        // itself is excluded — moving a shift can't clash with where it just was.
        const moveWin = plannedMoveWindow(row, day.iso);
        const okToMove = await confirmNotDoubleBooked({
          staffId: row.staff_id, staffName: moveName, serviceDate: day.iso,
          facilityId: home.id, shift_start: moveWin.shift_start, shift_end: moveWin.shift_end,
          excludeId: row.id,
        });
        if (!okToMove) return; // the scheduler backed out — nothing written
        const r = await withOverride(row.staff_id, moveName, day.iso, (override) => moveAssignment(row, {
          facility_id: home.id, service_date: day.iso, slot, ...override,
        }));
        if (!r.ok) return; // blocked and not overridden — the user has been told why
        toast({ title: "Assignment moved" });
      } else {
        return;
      }
      await refreshAssignments();
    } catch (err) {
      console.error("[Scheduling] drop failed:", err);
      const conflict = err?.code === "23505" || /duplicate key|unique/i.test(err?.message || "");
      const splitErr = String(err?.code || "").startsWith("SPLIT_");
      toast({
        variant: "destructive",
        title: conflict ? "Slot conflict"
          : err?.code === "SPLIT_COLUMNS_MISSING" ? "Database update needed"
          : splitErr ? "Couldn’t save the split"
          : "Move failed",
        description: conflict ? "That slot is already taken for this home and day. Try again." : err?.message || err?.details || String(err),
      });
    }
  };

  // View-aware navigation: ±1 day, ±1 week, ±1 pay period, or ±1 month.
  const goPrev = () => {
    if (viewMode === "day") setViewDate(shiftISO(effViewDate, -1));
    else if (viewMode === "week") setViewDate(shiftISO(effViewDate, -7));
    else if (viewMode === "month") setViewDate(shiftMonthISO(effViewDate, -1));
    else if (period?.period_start) setAnchor(shiftISO(period.period_start, -1));
  };
  const goNext = () => {
    if (viewMode === "day") setViewDate(shiftISO(effViewDate, 1));
    else if (viewMode === "week") setViewDate(shiftISO(effViewDate, 7));
    else if (viewMode === "month") setViewDate(shiftMonthISO(effViewDate, 1));
    else if (period?.period_end) setAnchor(shiftISO(period.period_end, 1));
  };
  const goToday = () => { setViewDate(null); setAnchor(null); };

  const selectedRows = selectedCell ? cellIndex[`${selectedCell.home.id}|${selectedCell.day.iso}`] || [] : [];

  // Open the split dialog for a caregiver's whole day (BUILD 1). Gathers every
  // home they're on that date so the dialog can offer the two homes to link.
  const homeLabelFor = (id) => {
    const h = facById[id];
    return h ? `H${h.home_number} ${h.name}` : id;
  };
  // Assignment ids in the visible window that represent real work. Passed to the
  // cell dialog so its sibling-coverage judgement matches detectIssues exactly.
  const liveRowIds = useMemo(
    () => new Set(liveAssignments.map((a) => a.id)),
    [liveAssignments],
  );

  const openSplitForRow = (row) => {
    if (!row?.staff_id) return;
    // LIVE rows only. A split links two shifts a caregiver actually works; a
    // cancelled shift is closed and must never be offered as the other half.
    const dayRows = liveAssignments.filter((a) => a.staff_id === row.staff_id && a.service_date === row.service_date);
    const staff = staffById[row.staff_id] || { id: row.staff_id, name: row.source_name || "Caregiver" };
    const dayObj = days.find((d) => d.iso === row.service_date);
    setSelectedCell(null); // close the cell dialog so the split dialog is unobstructed
    setSplitCtx({
      staff,
      serviceDate: row.service_date,
      dayLabel: dayObj ? `${dayObj.dow} ${dayObj.label}` : row.service_date,
      dayRows,
    });
  };

  // Open the partial-day / handover dialog for the CELL the clicked row sits in.
  // Unlike a split, a handover is a property of the home-day (two caregivers
  // dividing it), so the whole cell goes in; the clicked chip is only the default
  // "started the day" pick, which the user can change.
  const openHandoverForRow = (row) => {
    if (!row?.facility_id || !row?.service_date) return;
    const home = homes.find((h) => h.id === row.facility_id);
    const dayObj = days.find((d) => d.iso === row.service_date);
    if (!home || !dayObj) return;
    // LIVE rows only. A handover divides a day between caregivers who are
    // actually on it; a cancelled shift covers nothing and hands over nothing.
    const cellRows = (cellIndex[`${row.facility_id}|${row.service_date}`] || [])
      .filter((a) => shiftIsWork(a, timecardKeys));
    setSelectedCell(null); // close the cell dialog so this one is unobstructed
    setHandoverCtx({ home, day: dayObj, rows: cellRows, initialRowId: row.id });
  };

  // ── Summary tiles → board filter ────────────────────────────────────────────
  const onPickTile = (kind) => {
    if (kind === "available") {
      setBoardFilter((prev) => (prev === "available" ? null : "available"));
      setShowStaffRail(true);
      return;
    }
    setBoardFilter((prev) => (prev === kind ? null : kind));
  };

  // ── Keyboard navigation + copy/paste (BUILD 4) ──────────────────────────────
  const scrollToCell = (r, c) => {
    const h = filteredHomes[r];
    const d = days[c];
    if (!h || !d) return;
    const el = document.getElementById(cellDomId(h.id, d.iso));
    if (el) el.scrollIntoView({ block: "nearest", inline: "nearest" });
  };

  const pasteInto = async (home, day) => {
    if (!clipboard?.rows?.length) return;
    // Each pasted caregiver is attempted on its own and, if the trigger blocks
    // it, gets its OWN override decision. A paste targets one cell, so this is at
    // most MAX_SLOTS prompts — and a single reason covering several different
    // caregivers' approved notices is not a decision anybody should be making in
    // one keystroke anyway.
    const used = new Set((cellIndex[`${home.id}|${day.iso}`] || []).map((r) => r.slot));
    let created = 0;
    let skipped = 0;
    let blocked = 0;
    let declined = 0; // the scheduler backed out of a double-booking warning
    for (const src of clipboard.rows) {
      let slot = 0;
      for (let s = 1; s <= MAX_SLOTS; s++) if (!used.has(s)) { slot = s; break; }
      if (!slot) { skipped++; continue; }
      const name = src.staff_id ? (staffById[src.staff_id]?.name || src.source_name || "Caregiver") : null;
      try {
        // Paste is a creation path like any other, so it asks the same question —
        // per caregiver, because a single answer covering several people's
        // different days is not a decision anybody should make in one keystroke.
        const okToPaste = await confirmNotDoubleBooked({
          staffId: src.staff_id, staffName: name, serviceDate: day.iso,
          facilityId: home.id, ...plannedShiftWindow({ service_date: day.iso }),
        });
        if (!okToPaste) { declined++; continue; }
        const r = await withOverride(src.staff_id, name, day.iso, (override) => createAssignment({
          facility_id: home.id, service_date: day.iso, slot,
          staff_id: src.staff_id || null, source_name: src.source_name || null, ...override,
        }));
        if (!r.ok) { blocked++; continue; }
        used.add(slot);
        created++;
      } catch {
        skipped++;
      }
    }
    if (created) await refreshAssignments();
    const tail = [
      skipped ? `${skipped} skipped` : null,
      blocked ? `${blocked} left off (approved time off)` : null,
      declined ? `${declined} left off (would double-book)` : null,
    ].filter(Boolean).join(", ");
    toast({ title: `Pasted ${created} assignment${created === 1 ? "" : "s"}${tail ? `, ${tail}` : ""}` });
  };

  const onGridKeyDown = async (e) => {
    if (!filteredHomes.length || !days.length) return;
    const tag = e.target.tagName;
    if (tag === "INPUT" || tag === "TEXTAREA" || e.target.isContentEditable) return;
    const fc = focusedCell || { r: 0, c: 0 };
    const move = (dr, dc) => {
      e.preventDefault();
      const nr = Math.max(0, Math.min(filteredHomes.length - 1, fc.r + dr));
      const nc = Math.max(0, Math.min(days.length - 1, fc.c + dc));
      setFocusedCell({ r: nr, c: nc });
      scrollToCell(nr, nc);
    };
    if (e.key === "ArrowUp") return move(-1, 0);
    if (e.key === "ArrowDown") return move(1, 0);
    if (e.key === "ArrowLeft") return move(0, -1);
    if (e.key === "ArrowRight") return move(0, 1);
    const home = filteredHomes[fc.r];
    const day = days[fc.c];
    if (!home || !day) return;
    if (e.key === "Enter") {
      e.preventDefault();
      setFocusedCell(fc);
      setSelectedCell({ home, day });
      return;
    }
    if ((e.key === "Delete" || e.key === "Backspace") && caps.canManage) {
      e.preventDefault();
      const rows = cellIndex[`${home.id}|${day.iso}`] || [];
      const target = rows.find((r) => !r.locked);
      if (target) requestRemove(target); // opens the confirm — never deletes outright
      return;
    }
    if ((e.ctrlKey || e.metaKey) && (e.key === "c" || e.key === "C")) {
      e.preventDefault();
      const rows = cellIndex[`${home.id}|${day.iso}`] || [];
      if (rows.length) {
        setClipboard({ rows: rows.map((r) => ({ staff_id: r.staff_id, source_name: r.source_name })) });
        setCopiedCellKey(`${home.id}|${day.iso}`);
        toast({ title: `Copied ${rows.length} assignment${rows.length === 1 ? "" : "s"}` });
      }
      return;
    }
    if ((e.ctrlKey || e.metaKey) && (e.key === "v" || e.key === "V") && caps.canManage) {
      e.preventDefault();
      await pasteInto(home, day);
    }
  };

  const scrollCellIntoView = (ck) => {
    const sep = ck.lastIndexOf("|");
    const el = document.getElementById(cellDomId(ck.slice(0, sep), ck.slice(sep + 1)));
    if (el) el.scrollIntoView({ block: "center", inline: "center" });
  };

  // ── Jump from the Needs-attention panel to the offending cell ───────────────
  const onJumpToIssue = (issue) => {
    // A double-booking is TWO cells. Jumping to one is useless — reveal both:
    // narrow the board to just this caregiver (the search already collapses to
    // the involved homes) and highlight both conflicting cells so the clash is
    // visible side by side without hunting.
    if (issue?.type === "double_booked" && Array.isArray(issue.cells) && issue.cells.length > 1) {
      setBoardFilter(null); // drop any issue-type filter so BOTH homes stay visible
      setLlcFilter("all");
      setHomeFilter("all");
      setSearch(staffById[issue.staffId]?.name || issue.title || "");
      setFocusedCell(null);
      setConflictCells(new Set(issue.cells));
      setTimeout(() => scrollCellIntoView(issue.cells[0]), 60);
      return;
    }

    // Single-cell issues: keep the existing jump-to-cell behaviour.
    setConflictCells(null);
    const ck = issue?.jumpCell;
    if (!ck) return;
    const sep = ck.lastIndexOf("|");
    const fid = ck.slice(0, sep);
    const iso = ck.slice(sep + 1);
    const r = filteredHomes.findIndex((h) => h.id === fid);
    const c = days.findIndex((d) => d.iso === iso);
    if (r >= 0 && c >= 0) {
      setFocusedCell({ r, c });
      setTimeout(() => scrollCellIntoView(ck), 0);
      gridWrapRef.current?.focus();
      return;
    }
    // The home is filtered out — clear filters, then land on it by DOM id.
    setBoardFilter(null);
    setLlcFilter("all");
    setHomeFilter("all");
    setSearch("");
    setTimeout(() => scrollCellIntoView(ck), 60);
  };

  // Step 7 — export the (filtered) grid for the visible range to CSV.
  //
  // Every row is exported, cancelled ones included — the export is a record of
  // the board, and dropping a cancelled shift would lose exactly the note that
  // explains where it went. What changes is that a cancelled row is now
  // UNAMBIGUOUS in the sheet: a dedicated "Cancelled" column, and an explicit
  // "Counted in issues" column so a row nobody should chase can never be read
  // out of the sheet as outstanding work. The cancellation note rides in the
  // existing Note column.
  const exportGridCsv = () => {
    if (!rangeStart) return;
    const headers = [
      "Home", "Home #", "LLC", "Date", "Slot", "Staff", "Source Name", "Status",
      "Cancelled", "Counted in issues",
      "Confirmed", "Confirmed By", "Locked", "Note", "Lead Note",
      "Break1 Start", "Break1 End", "Break2 Start", "Break2 End",
    ];
    const rows = [];
    filteredHomes.forEach((h) => {
      days.forEach((d) => {
        (cellIndex[`${h.id}|${d.iso}`] || []).forEach((r) => {
          const staff = r.staff_id ? staffById[r.staff_id] : null;
          const counted = shiftIsWork(r, timecardKeys);
          rows.push([
            h.name, h.home_number, h.llc_label, d.iso, r.slot,
            staff ? staff.name : r.source_name || "", r.source_name || "", r.status || "",
            isCancelledShift(r) ? "YES" : "", counted ? "Yes" : "No",
            r.confirmed_at ? "Yes" : "No", r.confirmed_by || "", r.locked ? "Yes" : "No",
            r.note || "", r.lead_note || "",
            r.break_1_start || "", r.break_1_end || "", r.break_2_start || "", r.break_2_end || "",
          ]);
        });
      });
    });
    exportCSV({ filename: `schedule_${rangeStart}_to_${rangeEnd}`, headers, rows });
  };

  // The printable counterpart to the CSV. Handed the FILTERED home list and the
  // very same cellIndex the grid renders, so the page that comes out of the
  // printer is the board as it stands on screen — filters and all. The active
  // filters are named on the document itself for the same reason: a schedule
  // narrowed to one LLC must never be mistaken for the whole schedule.
  const exportSchedulePdfClick = () => {
    if (!rangeStart) return;
    const filterBits = [
      llcFilter !== "all" ? (llcOptions.find((o) => o.llc_id === llcFilter)?.label || null) : null,
      homeFilter !== "all" ? (homes.find((h) => h.id === homeFilter)?.name || null) : null,
      search.trim() ? `"${search.trim()}"` : null,
      boardFilter ? "issue filter active" : null,
    ].filter(Boolean);
    try {
      exportSchedulePdf({
        viewMode, rangeStart, rangeEnd, days,
        homes: filteredHomes, cellIndex, staffById, cellIssues,
        cancelledIds, timecardKeys, period,
        generatedBy: user?.email || "",
        filterLabel: filterBits.join(" · "),
      });
    } catch (err) {
      console.error("[Scheduling] PDF export failed", err);
      toast({ variant: "destructive", title: "Download failed", description: err?.message || String(err) });
    }
  };

  // Staff shown in the rail: everyone active, or only the unscheduled ("available")
  // when the Available tile is active.
  const staffRailList = useMemo(
    () => (boardFilter === "available" ? staffList.filter((s) => availableSet.has(s.id)) : assignableStaff),
    [boardFilter, staffList, assignableStaff, availableSet],
  );

  const rangeLabel = rangeStart && rangeEnd
    ? `${format(parseISO(rangeStart), "MMM d")} – ${format(parseISO(rangeEnd), "MMM d")}`
    : "—";

  return (
    <div className="p-4 md:p-6 space-y-4">
      <PageHeader title="Scheduling" description="Coverage grid, issue detection, shift confirmation, and breaks." />

      {!readOnly && (
        <>
      {/* View switcher (BUILD 8) — Day (fix one date), the 14-day pay period, or Month. */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="inline-flex rounded-md border border-border p-0.5">
          {[
            { key: "day", label: "Day", icon: CalendarDays },
            { key: "week", label: "Week", icon: CalendarDays },
            { key: "period", label: "Pay period", icon: CalendarRange },
            { key: "month", label: "Month", icon: Calendar },
          ].map((v) => (
            <button
              key={v.key}
              type="button"
              onClick={() => setViewMode(v.key)}
              aria-pressed={viewMode === v.key}
              className={[
                "inline-flex items-center gap-1.5 rounded px-2.5 py-1 text-sm font-medium transition-colors",
                viewMode === v.key ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:bg-accent",
              ].join(" ")}
            >
              <v.icon className="h-4 w-4" /> {v.label}
            </button>
          ))}
        </div>
        {viewMode !== "period" && (
          <div className="flex items-center gap-1.5">
            <Button variant="outline" size="sm" onClick={goPrev} aria-label="Previous">
              <ChevronLeft className="h-4 w-4" />
            </Button>
            <div className="min-w-[190px] text-center text-sm font-medium">
              {rangeStart
                ? viewMode === "day"
                  ? format(parseISO(rangeStart), "EEEE, MMM d, yyyy")
                  : viewMode === "week"
                    ? `${format(parseISO(rangeStart), "MMM d")} – ${format(parseISO(rangeEnd), "MMM d, yyyy")}`
                    : format(parseISO(rangeStart), "MMMM yyyy")
                : "—"}
            </div>
            <Button variant="outline" size="sm" onClick={goNext} aria-label="Next">
              <ChevronRight className="h-4 w-4" />
            </Button>
            <Button variant="ghost" size="sm" onClick={goToday}>Today</Button>
          </div>
        )}
      </div>
        </>
      )}

      {viewMode === "period" && (
        <PayPeriodHeader
          payPeriod={period}
          loading={periodQ.isFetching}
          onPrev={readOnly ? undefined : goPrev}
          onNext={readOnly ? undefined : goNext}
          onCurrentPeriod={() => setAnchor(null)}
          onLastPeriod={() => setAnchor(shiftISO(todayISO, -14))}
        />
      )}

      {loadError && (
        <div className="rounded-md border border-red-300 bg-red-50 p-3 text-sm text-red-800">
          Failed to load scheduling data: {loadError.message || String(loadError)}
        </div>
      )}

      {/* BUILD 2 — summary tiles across the top. */}
      <SummaryTiles summary={detection.summary} filter={boardFilter} onPick={onPickTile} />

      <div className="space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          <Select value={llcFilter} onValueChange={setLlcFilter}>
            <SelectTrigger className="w-[200px]"><SelectValue placeholder="All LLCs" /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All LLCs</SelectItem>
              {llcOptions.map((o) => (<SelectItem key={o.llc_id} value={o.llc_id}>{o.label}</SelectItem>))}
            </SelectContent>
          </Select>

          <Select value={homeFilter} onValueChange={setHomeFilter}>
            <SelectTrigger className="w-[200px]"><SelectValue placeholder="All homes" /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All homes</SelectItem>
              {homes.map((h) => (<SelectItem key={h.id} value={h.id}>H{h.home_number} — {h.name}</SelectItem>))}
            </SelectContent>
          </Select>

          <Input
            placeholder="Search homes or caregivers…"
            value={search}
            onChange={(e) => { setSearch(e.target.value); setConflictCells(null); }}
            className="w-[220px]"
          />

          <Button
            variant={boardFilter === "issues" ? "secondary" : "outline"}
            size="sm"
            onClick={() => setBoardFilter((prev) => (prev === "issues" ? null : "issues"))}
          >
            <Filter className="mr-2 h-4 w-4" /> Issues only
          </Button>

          <div className="ml-auto flex items-center gap-2">
            <Button
              variant={showAttention ? "secondary" : "outline"}
              size="sm"
              onClick={() => setShowAttention((v) => !v)}
            >
              <ListChecks className="mr-2 h-4 w-4" /> Needs attention
              {detection.issues.length > 0 && (
                <span className="ml-1.5 rounded bg-red-100 px-1.5 py-0.5 text-xs font-medium text-red-700 tabular-nums">
                  {detection.issues.length}
                </span>
              )}
            </Button>
            {caps.canManage && (
              <>
                {/* Honest label: the dialog chooses the span (7 days or the whole
                    pay period), so the button must not name one of them. */}
                <Button variant="outline" size="sm" onClick={() => setCopyOpen(true)} disabled={!period}>
                  <CopyPlus className="mr-2 h-4 w-4" /> Copy forward
                </Button>
                <Button variant={showStaffRail ? "secondary" : "outline"} size="sm" onClick={() => setShowStaffRail((v) => !v)}>
                  <Users className="mr-2 h-4 w-4" /> Staff
                </Button>
              </>
            )}
            {!readOnly && (
            <Button
              variant={manualOnly ? "secondary" : "outline"}
              size="sm"
              onClick={() => setManualOnly((v) => !v)}
              title="Show only home-days with a hand-set (manual) break override"
            >
              <Pin className="mr-2 h-4 w-4" /> Manual breaks{manualBreak.count ? ` (${manualBreak.count})` : ""}
            </Button>
            )}
            {!readOnly && (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="outline" size="sm" disabled={!rangeStart}>
                  <Download className="mr-2 h-4 w-4" /> Download
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem onSelect={exportSchedulePdfClick}>Schedule PDF</DropdownMenuItem>
                <DropdownMenuItem onSelect={exportGridCsv}>Data CSV</DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
          <span>
            {filteredHomes.length} home{filteredHomes.length === 1 ? "" : "s"} · {days.length} day{days.length === 1 ? "" : "s"} · {rangeLabel}
            {viewMode === "period" ? " (pay period)" : viewMode === "week" ? " (week)" : viewMode === "month" ? " (month)" : ""}
          </span>
          {boardFilter && boardFilter !== "available" && (
            <button type="button" onClick={() => setBoardFilter(null)} className="rounded bg-accent px-2 py-0.5 font-medium text-foreground hover:bg-accent/70">
              Filter: {boardFilter === "issues" ? "Issues" : boardFilter === "uncovered" ? "Uncovered" : boardFilter === "trainee" ? "Trainee" : ISSUE_TYPES[boardFilter]?.label || boardFilter} · clear ✕
            </button>
          )}
          {readOnly ? (
            <span>View only: your homes, current and last pay period.</span>
          ) : caps.canManage ? (
            <span>Click a name for details · click a cell to assign · drag to move · arrows navigate · Enter opens · Del removes · Ctrl/⌘+C/V copies a cell.</span>
          ) : (
            <span>Read-only view. Click a name for details.</span>
          )}
        </div>

        {/* Colour-coded issue banner — problem counts as clickable pills. */}
        <IssueBanner
          counts={issueCountsByType}
          cancelledExcluded={detection.summary.cancelledExcluded}
          activeType={boardFilter && ISSUE_TYPES[boardFilter] ? boardFilter : null}
          onFilterType={(t) => setBoardFilter((prev) => (prev === t ? null : t))}
          trainee={{
            count: trainee.count,
            active: boardFilter === "trainee",
            onToggle: () => setBoardFilter((prev) => (prev === "trainee" ? null : "trainee")),
          }}
        />

        <div className="flex items-start gap-3">
          {caps.canManage && showStaffRail && (
            <AvailableStaffPanel
              staffList={staffRailList}
              onClose={() => setShowStaffRail(false)}
              onSelect={setCaregiver}
            />
          )}
          <div
            className="min-w-0 flex-1 outline-none"
            ref={gridWrapRef}
            tabIndex={0}
            role="grid"
            aria-label="Schedule grid"
            onKeyDown={readOnly ? undefined : onGridKeyDown}
          >
            <ScheduleGrid
              days={days}
              homes={filteredHomes}
              cellIndex={cellIndex}
              orphanIndex={orphanIndex}
              staffById={staffById}
              cellIssues={cellIssues}
              loading={assignmentsQ.isLoading}
              canManage={caps.canManage}
              isAdmin={caps.isAdmin}
              onChipAttendance={onChipAttendance}
              todayISO={todayISO}
              focusedCell={focusedCell}
              onFocusCell={(r, c) => setFocusedCell({ r, c })}
              matchCell={matchCellCombined}
              filterActive={anyGridFilter}
              highlightStaffIds={matchedStaffIds}
              dayCountByStaff={dayCountByStaff}
              copiedCellKey={copiedCellKey}
              conflictCellKeys={conflictCells}
              cancelledIds={cancelledIds}
              noTimesheetIds={noTimesheetIds}
              unavailStaffDates={unavailDayKeys}
              overriderNames={overriderNamesQ.data}
              onCellClick={readOnly ? undefined : (home, day) => setSelectedCell({ home, day })}
              onChipClick={readOnly ? undefined : onChipClick}
              onOrphanClick={readOnly ? undefined : onOrphanClick}
              onChipRemove={requestRemove}
              onCellDrop={onCellDrop}
              emptyMessage={
                manualOnly && manualBreak.count === 0
                  ? "No manual break overrides in this range."
                  : "No homes match the current filter."
              }
            />
          </div>
          {showAttention && (
            <NeedsAttentionPanel
              issues={detection.issues}
              onJump={onJumpToIssue}
              onClose={() => setShowAttention(false)}
              activeType={boardFilter && ISSUE_TYPES[boardFilter] ? boardFilter : null}
              onFilterType={(t) => setBoardFilter(t)}
            />
          )}
        </div>
      </div>

      <RemoveShiftConfirmDialog
        open={!!removeTarget}
        onOpenChange={(o) => !o && setRemoveTarget(null)}
        caregiverName={removeTarget?.caregiverName}
        homeLabel={removeTarget?.homeLabel}
        dateLabel={removeTarget?.dateLabel}
        docNoun={removeTarget?.docNoun}
        submission={removeTarget?.submission}
        onConfirm={(cancelReport) => performRemove(cancelReport)}
        busy={removing || removeChecking}
      />

      <CellActionsDialog
        open={!!selectedCell}
        onOpenChange={(o) => !o && setSelectedCell(null)}
        home={selectedCell?.home}
        day={selectedCell?.day}
        rows={selectedRows}
        // Which of those rows count as real work, so the dialog judges coverage
        // (handover / non-standard hours) against the LIVE roster only — the
        // same set detectIssues uses, so the dialog and the board never disagree.
        liveRowIds={liveRowIds}
        staffList={assignableStaff}
        staffById={staffById}
        caps={caps}
        periodEnd={period?.period_end}
        userEmail={user?.email}
        userId={user?.id}
        warnedStaffIds={selectedCell ? warnByDate[selectedCell.day.iso] : undefined}
        withUnavailabilityOverride={withOverride}
        confirmNotDoubleBooked={confirmNotDoubleBooked}
        confirmSwap={confirmSwap}
        // The cell dialog's trash button opens the page's ONE removal
        // confirmation rather than a second inline one with its own wording.
        // The cell dialog closes so the confirmation is unobstructed.
        onRequestRemove={(row) => { setSelectedCell(null); requestRemove(row); }}
        onChanged={refreshAssignments}
        onMarkSplit={openSplitForRow}
        onMarkHandover={openHandoverForRow}
        onCreated={(created) => selectedCell && maybePromptTimesheet(created, selectedCell.home, selectedCell.day)}
      />

      <CopyLastWeekDialog
        open={copyOpen}
        onOpenChange={setCopyOpen}
        period={period}
        homes={homes}
        llcOptions={llcOptions}
        staffById={staffById}
        caps={caps}
        onDone={refreshAssignments}
      />

      <CaregiverDetailPanel
        open={!!caregiver}
        onOpenChange={(o) => !o && setCaregiver(null)}
        staff={caregiver}
        assignments={assignments}
        facById={facById}
      />

      {/* Split shift (BUILD 1 + 4) */}
      <SplitShiftDialog
        open={!!splitCtx}
        onOpenChange={(o) => !o && setSplitCtx(null)}
        staff={splitCtx?.staff}
        serviceDate={splitCtx?.serviceDate}
        dayLabel={splitCtx?.dayLabel}
        dayRows={splitCtx?.dayRows || []}
        homeLabelFor={homeLabelFor}
        onSaved={refreshAssignments}
      />

      {/* Partial day / handover — TWO caregivers, ONE day, ONE home. Records the
          real hours and the reason; never touches pay. */}
      <PartialDayHandoverDialog
        open={!!handoverCtx}
        onOpenChange={(o) => !o && setHandoverCtx(null)}
        home={handoverCtx?.home}
        day={handoverCtx?.day}
        rows={handoverCtx?.rows || []}
        staffById={staffById}
        initialRowId={handoverCtx?.initialRowId}
        timesheetLinks={tsLinksQ.data || null}
        docNoun={handoverCtx?.home ? docNounForFacility(handoverCtx.home.id) : "Timesheet"}
        userId={user?.id}
        onSaved={refreshAssignments}
      />

      {/* Same-day timesheet prompt (BUILD 5) */}
      <SameDayTimesheetPrompt
        open={!!tsPrompt}
        onOpenChange={(o) => !o && setTsPrompt(null)}
        info={tsPrompt}
        onDone={refreshAssignments}
      />

      {/* Approved-unavailability block → override. Opened only AFTER the database
          has refused a write, and only for users who may actually override. */}
      {/* Warns at the point of creation — assigning somebody who already holds an
          OVERLAPPING shift elsewhere that day. A split day never opens it. */}
      <DoubleBookedWarningDialog
        request={doubleBookRequest}
        onConfirm={() => resolveDoubleBooking(true)}
        onCancel={() => resolveDoubleBooking(false)}
      />

      <UnavailabilityBlockDialog
        request={overrideRequest}
        onConfirm={(reason) => resolveOverride(reason)}
        onCancel={() => resolveOverride(null)}
      />

      {/* "Is this a move, or a split shift?" — asked on a same-day hop between
          two homes (drag) and before a caregiver is added at a second home the
          same day. Cancelling resolves null and nothing is written. */}
      <MoveOrSplitDialog
        request={moveSplitRequest}
        onResolve={(answer) => resolveMoveOrSplit(answer)}
      />

      {/* Changing WHO is on a shift: states that the outgoing caregiver's link
          stops working and a new one goes out, and refuses outright when they
          have already submitted. */}
      <SwapCaregiverDialog
        request={swapRequest}
        onConfirm={() => resolveSwap(true)}
        onCancel={() => resolveSwap(false)}
      />
    </div>
  );
}
