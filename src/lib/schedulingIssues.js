// ============================================================================
// Scheduling issue detection (pure, no I/O, no React).
//
// The rebuilt Scheduling board lost the issue-detection tooling the old
// scheduler (schedulerV7*) carried — the summary tiles, the "Issues only"
// filter and the "Needs attention" panel. This module restores the DETECTION
// half: given the assignments + directory shapes already loaded for the visible
// date range, it returns every problem, indexed for the grid, the tiles and the
// panel. Rendering lives in the Scheduling page + components; this file is the
// single, unit-tested source of truth for WHAT counts as a problem.
//
// Every rule below is scoped to the VISIBLE date range (the `days` passed in) so
// the counts always describe exactly what is on screen. Rules and their live
// counts (verified against the production data for 7/11–8/7 on 2026-07-23):
//
//   DOUBLE-BOOKED          same staff_id at 2+ distinct facilities on one
//                          service_date WHOSE SHIFT TIMES OVERLAP — every
//                          involved cell is flagged. The times are the test, not
//                          the row count: a caregiver who hands over mid-day
//                          (7:00–13:00 at one home, 13:33–06:59 at the next)
//                          genuinely works two homes and is NOT flagged. As of
//                          8/22–9/4 this rule finds 59 impossible days across 15
//                          caregivers and correctly passes 1 real split day.
//   INACTIVE SCHEDULED (4) staff.status <> 'active' but still assigned (per cell).
//   NO PAY RATE (6)        staff has no pay_rate anywhere (staff or
//                          staff_role_assignment) — they would be paid $0.
//   NO EMAIL (20)          the caregiver cannot be reached by email — either
//                          staff.contact_email is null/empty, OR the address is
//                          known-bouncing (staff.email_bounced_at set by the
//                          resend-inbound webhook on a hard bounce/complaint).
//                          Both mean the same thing operationally — no timesheet
//                          link can arrive — so they share one flag and differ
//                          only in the message. See emailReachable().
//   NO LINK ISSUED         shift starts within LINK_WINDOW_HOURS (or has already
//                          started), the caregiver HAS an email, and there is no
//                          timesheet_link row FOR THAT CAREGIVER and no timecard —
//                          the caregiver has no way to submit their hours AND a
//                          link would fix it. The link test is scoped to the person
//                          on the board, never to the shift: a link belonging to
//                          somebody swapped off the shift is not theirs.
//                          A submitted timecard (nothing outstanding) and a
//                          caregiver with no email (a link can never be sent —
//                          NO EMAIL owns those shifts) are both excluded, so
//                          every row here is one a human can actually clear.
//   UNCOVERED SHIFT        active 'main' facility with no LIVE, NON-TRAINEE
//                          assignment on a day (a trainee-only day is shadowing,
//                          not coverage, and a cancelled-only day is nobody at
//                          all — both read uncovered).
//   LONG STRETCH (19)      14+ consecutive scheduled days without a day off.
//
// CANCELLED SHIFTS ARE NOT WORK and are excluded from every rule above, from the
// Issues total, from Needs attention and from Coverage %. They are NOT hidden
// from the grid — the board still renders them with a Cancelled treatment and
// their note. See shiftIsWork() below for the rule and the one exception (a
// cancelled shift that carries a timecard).
//
// Pay-rate discipline (CLAUDE.md / task constraint): this module NEVER receives
// or emits a pay amount. NO PAY RATE is detected from a Set of staff ids that
// merely HAVE a rate on file (see getStaffWithPayRate in schedulingData.js) —
// the amount never leaves the database. Messages say a rate is MISSING, never
// what it is.
// ============================================================================

import { isCancelledShift } from './shiftStatus';
// Double-booking is decided BY TIME (see src/lib/doubleBooking.js), never by
// counting how many homes a caregiver appears at. Two rows on one date is not
// itself an error: a caregiver handing over mid-day genuinely works two homes.
import { classifyDay, isLinkedSplit, timesKnown, DOUBLE_BOOKING_KIND, formatShiftWindow } from '@/lib/doubleBooking';

// Severity tiers, most→least urgent. `rank` sorts the Needs-attention panel and
// picks the winning colour when a cell carries more than one problem.
export const SEVERITY = {
  blocking: { rank: 0, key: 'blocking', label: 'Blocking', tone: 'red' },
  payroll: { rank: 1, key: 'payroll', label: 'Payroll', tone: 'amber' },
  // A non-standard shift (late start / early end) is COVERAGE RISK: the home is
  // partly unstaffed for the off-standard window. Weighted just above a plain
  // coverage gap — it IS partial uncoverage — but shown in RED, because unlike a
  // fully-empty cell you have to READ the actual hours to see the exposure, so it
  // must not read as a soft/blue note. Never a "blocking" tier: non-standard
  // shifts are legitimate and are never prevented, only surfaced.
  nonstandard: { rank: 2, key: 'nonstandard', label: 'Coverage risk', tone: 'red' },
  coverage: { rank: 3, key: 'coverage', label: 'Coverage', tone: 'blue' },
  advisory: { rank: 4, key: 'advisory', label: 'Advisory', tone: 'slate' },
  // Informational, NOT a problem. A split shift is normal operations (a caregiver
  // covers two homes in one day); it is surfaced so the board reads it as
  // intentional — never as an error. Ranked last so a real issue on the same cell
  // always wins the severity dot. Tone is purple (BUILD 3 — the sole tile colour).
  info: { rank: 5, key: 'info', label: 'Info', tone: 'purple' },
};

// One entry per issue type: its severity, a short label and the grouping order
// used by the Needs-attention panel.
export const ISSUE_TYPES = {
  double_booked: { type: 'double_booked', severity: 'blocking', label: 'Double-booked', order: 0 },
  // TWO people paid for ONE shift: the caregiver on the schedule AND somebody
  // else both hold an approved/paid timecard for the same home-day. That is money
  // already out the door twice, so it outranks every other flag on the board.
  double_paid_shift: { type: 'double_paid_shift', severity: 'blocking', label: 'Two people paid for one shift', order: 1 },
  inactive_scheduled: { type: 'inactive_scheduled', severity: 'blocking', label: 'Inactive staff scheduled', order: 2 },
  no_pay_rate: { type: 'no_pay_rate', severity: 'payroll', label: 'No pay rate', order: 3 },
  no_email: { type: 'no_email', severity: 'payroll', label: 'No email', order: 4 },
  // A shift the automatic link run can no longer reach and that nobody sent
  // manually — the caregiver has no way to submit their hours. Same payroll tier
  // as No pay rate / No email: all three end in someone not getting paid.
  no_link_issued: { type: 'no_link_issued', severity: 'payroll', label: 'No link issued', order: 4 },
  // A timecard for a home-day where that caregiver has NO schedule row. The day
  // was worked and (usually) paid, but every screen that builds its rows from
  // schedule_assignment renders it nowhere — see detectIssues for the incident.
  // Payroll tier: like the other three, it ends in someone's pay being wrong.
  unscheduled_timecard: { type: 'unscheduled_timecard', severity: 'payroll', label: 'Unscheduled timecard', order: 5 },
  // A shift whose start ≠ 07:00 local OR whose end ≠ 06:59 the next day. Distinct
  // from — and never folded into — a short/uncovered shift: an 11:00 start and a
  // 07:00–09:00 two-hour cover are BOTH non-standard and both must surface. Red,
  // coverage-weight; ordered right before the plain uncovered gap.
  non_standard_hours: { type: 'non_standard_hours', severity: 'nonstandard', label: 'Non-standard hours', order: 6 },
  uncovered: { type: 'uncovered', severity: 'coverage', label: 'Uncovered shift', order: 7 },
  long_stretch: { type: 'long_stretch', severity: 'advisory', label: 'Long stretch', order: 8 },
  // Intentional split day (BUILD 2). Same person, two homes, one date, explicitly
  // marked as a split — it does NOT count as a double-booking and carries its own
  // purple badge so the board shows it is deliberate.
  split_shift: { type: 'split_shift', severity: 'info', label: 'Split shift', order: 9 },
};

// A tooltip/explanation string per issue type (BUILD 6). Shown on hover so the
// board explains what a flag means without the scheduler guessing.
export const ISSUE_EXPLAIN = {
  double_booked: 'Same caregiver scheduled at two different homes on the same day at OVERLAPPING times — they cannot be at both. A caregiver is paid one day rate per day, so the shift nobody works still produces a timesheet nobody submits. Someone has to decide which home they are actually at; a wrong guess leaves a home uncovered.',
  unscheduled_timecard: 'A timecard exists for this home and day from a caregiver who has no schedule row here that day. The day was worked — and usually already paid — but nothing on the schedule accounts for it. Check who actually covered the home before paying anyone else for it.',
  double_paid_shift: 'The caregiver on the schedule AND a different caregiver both hold an approved or paid timecard for this one home-day. Two people have been paid for the same shift.',
  inactive_scheduled: 'A caregiver whose directory record is inactive is still on the schedule.',
  no_pay_rate: 'No pay rate on file for this caregiver — they would be paid nothing.',
  no_email: 'This caregiver can’t be sent a timesheet link — either no email is on file, or the address on file is bouncing (the mail provider is rejecting it, so nothing we send arrives). The cell message says which. Fix it by putting a working address on their staff profile; that also clears the bouncing flag automatically.',
  no_link_issued: 'This shift starts within 15 hours (or has already started) and no link was ever issued to the caregiver now shown on it — either the automatic run had already passed when they were added, or the shift changed hands and the link that exists belongs to whoever held it before. The caregiver cannot submit their hours until a link is sent. Only shifts a link would actually fix are counted: a shift whose hours are already in on a timecard is not listed, and a caregiver with no email on file appears under No email instead.',
  non_standard_hours: 'Shift starts after 7:00 AM or ends before 6:59 AM the next day — the home is partly unstaffed. Live-in shifts run 7:00 AM to 6:59 AM the following day.',
  uncovered: 'A care home has no LIVE caregiver scheduled on this day. A trainee alone does not count — trainees are shadowing, not covering. Neither does a cancelled shift: if a home\u2019s only caregiver for the day was cancelled, that day is uncovered and says so.',
  long_stretch: 'Scheduled 14 or more days in a row without a day off.',
  split_shift: 'Split day — the caregiver starts at one home, then covers a second one, and the two sets of hours do not overlap. Ordinary operations, never an error. Marking it as a split (split_group_id) names which home pays the day; an unmarked one is still recognised from its hours and is paid one daily rate by the home where the day started.',
};

export { isCancelledShift };

// ── Cancelled shifts ────────────────────────────────────────────────────────
// A CANCELLED shift is not work. It needs no caregiver, no timesheet link, no
// pay rate and no coverage; it cannot conflict with anything, and nobody should
// be chased about it. Every rule in this module therefore judges the LIVE roster
// only.
//
// This board used to read the whole row set and never look at
// schedule_assignment.status — the same inference-over-recorded-state bug as
// PR #610 (the phantom "215 no-call no-shows") and PR #656 (/timesheets). The
// cost here was measured against production on 2026-08-22: 249 shifts cancelled
// after an accidental Copy Forward onto the wrong pay period (reversed at owner
// direction, each row carrying a note that says so) left Aug 8–21 reporting
// 60 double-bookings against a TRUE figure of 1, Aug 22–Sep 4 reporting 23–31
// against a TRUE figure of 0, and "No link issued (119)" made almost entirely of
// cancelled rows that correctly have no link and never will.
//
// THE ONE EXCEPTION — a cancelled shift that carries a TIMECARD. The work
// happened and it still has to be reviewed and paid, so it stays in every rule
// where a timecard matters: it still covers its home, it can still genuinely
// conflict with another live shift, and its caregiver still needs a pay rate and
// a reachable email. This mirrors isPhantomOutstanding on /timesheets exactly.
//
// READ ONLY. Nothing here writes status.

/**
 * Does this row represent real work on the board?
 *
 * @param {object} row        schedule_assignment row.
 * @param {Set|null} timecardKeys 'staffId|facilityId|workDate' triples that have
 *        a timecard, or null when the timecard read has not landed. With null we
 *        honour the RECORDED cancellation: 'cancelled' is a fact on the row,
 *        while the timecard is the exception that reinstates it, and an
 *        exception we cannot yet see must not be assumed. The board recomputes
 *        the moment the read lands.
 */
export function shiftIsWork(row, timecardKeys = null) {
  if (!row) return false;
  if (!isCancelledShift(row)) return true;
  if (!timecardKeys || !row.staff_id) return false;
  return timecardKeys.has(`${row.staff_id}|${row.facility_id}|${row.service_date}`);
}

export const cellKey = (facilityId, serviceDate) => `${facilityId}|${serviceDate}`;

// Whole-day gap between two YYYY-MM-DD strings (UTC arithmetic → DST-safe).
function dayGap(aISO, bISO) {
  const [ay, am, ad] = aISO.split('-').map(Number);
  const [by, bm, bd] = bISO.split('-').map(Number);
  return Math.round((Date.UTC(by, bm - 1, bd) - Date.UTC(ay, am - 1, ad)) / 86400000);
}

// "Jul 14" — a compact, timezone-agnostic label for a service_date. Parsing the
// parts (not `new Date(iso)`) avoids any UTC/Pacific midnight shift.
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
function fmtDate(iso) {
  if (!iso) return '';
  const [, m, d] = iso.split('-').map(Number);
  return `${MONTHS[(m - 1) % 12]} ${d}`;
}

const uniq = (arr) => Array.from(new Set(arr));
const hasEmail = (staff) => !!(staff && staff.email && String(staff.email).trim());

// An address that Resend has told us is dead. staff.email_bounced_at is set by
// the resend-inbound webhook on a HARD bounce or a spam complaint (a transient
// bounce and a delivery delay never set it). Surfaced on the board because a
// suppressed address is functionally identical to no address: eight timesheet
// links were "sent" to apiniu737@yahoo.com and none of them arrived.
export const isEmailBouncing = (staff) => !!(staff && staff.emailBouncedAt);

// THE reachability test for the whole board. A caregiver is reachable only when
// an address is on file AND it is not known-bouncing. Every rule that used to ask
// "do they have an email?" asks this instead — including NO LINK ISSUED, which
// must keep deferring to NO EMAIL rather than demanding a send that cannot land.
export const emailReachable = (staff) => hasEmail(staff) && !isEmailBouncing(staff);

const isInactive = (staff) => !!(staff && staff.status && staff.status !== 'active');

// ── Link-window support (NO LINK ISSUED) ────────────────────────────────────
// The issuing run stages links for shifts starting ~15 hours out. MUST agree with
// LEAD_HOURS in supabase/functions/issue-timesheet-links/index.ts — a shift added
// to the board after its window has passed is exactly the case this rule catches.
export const LINK_WINDOW_HOURS = 15;

// Whole hours from `nowMs` until an instant, or null when unparseable. A bare
// timestamp (no Z / offset) is read as UTC — the same normalisation the rest of
// this module uses. Negative = the shift has already started.
function hoursUntilInstant(ts, nowMs) {
  if (!ts) return null;
  const s = String(ts);
  const norm = /[Zz]$|[+-]\d\d:?\d\d$/.test(s) ? s : `${s}Z`;
  const t = new Date(norm).getTime();
  if (isNaN(t)) return null;
  return (t - nowMs) / 3600000;
}

// A timesheet_link map entry counts as a real, live link only when it actually
// reached (or was consumed by) the caregiver. A 'revoked' row is a failed send —
// treating it as issued would hide exactly the gap this rule exists to surface.
export const linkIsLive = (link) => !!(link && (link.sent_at
  || link.status === 'issued' || link.status === 'used' || link.status === 'sent'));

// ── THE LINK MAP IS KEYED BY SHIFT **AND** PERSON ───────────────────────────
// timesheet_link carries its own staff_id, snapshotted when the link was minted,
// and NOTHING retired those rows when a shift was later handed to somebody else.
// So a shift can hold a live link belonging to a caregiver who is no longer on it.
//
// Keyed by assignment alone, this map answers "does this SHIFT have a link?" —
// and that is the wrong question. Deaja Colline Malcolm's 08/31 shift at Legacy
// Lane II held Shanice Downer's link (Shanice was swapped on, then off again);
// the board read "link issued", Deaja got nothing, and Shanice submitted with the
// stale link on 09/01. Measured on production 2026-09-01: 28 shifts since 07/01
// carry a live link belonging to someone other than the person on the board, and
// in 24 of them the person on the board never got one at all.
//
// The key is therefore the PAIR. A link that belongs to a different caregiver now
// misses the lookup entirely, which is exactly right: as far as the person on the
// board is concerned, it does not exist.
export const timesheetLinkKey = (assignmentId, staffId) => `${assignmentId}|${staffId ?? ''}`;

// The board's one-liner: does the caregiver CURRENTLY on this shift hold a live
// link? `links` is the map from getPeriodTimesheetLinks (assignment|staff keyed).
export const staffHasLiveLink = (links, assignment) =>
  !!(links && assignment && linkIsLive(links[timesheetLinkKey(assignment.id, assignment.staff_id)]));

// ── Timecard-vs-schedule support (BUILD 1 + 3) ──────────────────────────────
// A timecard is keyed (staff_id, facility_id, work_date) — the same triple a
// schedule_assignment is identified by (staff_id, facility_id, service_date).
// EVERYTHING below compares the two on that triple and NOTHING reads
// timecard.schedule_assignment_id, deliberately: the incident this exists for is
// a card whose schedule_assignment_id points at a row held by SOMEBODY ELSE
// (Filipe Naikaso's 7/31 card names the assignment scheduled to Atelaite Peti).
// Following the link would call that card "scheduled" and hide it all over again.
const staffDayKey = (staffId, facilityId, dateISO) => `${staffId}|${facilityId}|${dateISO}`;

// A timecard's pay is already committed at these statuses. Production carries
// exactly three (paid 1631, approved 126, pending 18); a card still pending is
// NOT money out the door, so it never triggers the double-pay flag.
const PAID_CARD_STATUSES = new Set(['approved', 'paid']);
export const isPaidCard = (tc) => !!tc && PAID_CARD_STATUSES.has(String(tc.status || '').trim().toLowerCase());

// Every (staff, home, day) a caregiver is actually ON the schedule for. Only
// staff-LINKED rows count: an unlinked spreadsheet name has no staff_id to match
// a timecard against, so it can never vouch for one.
export function scheduledStaffDayKeys(assignments = []) {
  const keys = new Set();
  for (const a of assignments) {
    if (a?.staff_id && a.facility_id && a.service_date) keys.add(staffDayKey(a.staff_id, a.facility_id, a.service_date));
  }
  return keys;
}

/**
 * The ORPHAN timecards in the visible range — cards whose caregiver has no
 * schedule row at that home on that day. THE single source of truth for both the
 * board's grey "unscheduled" chips and the UNSCHEDULED TIMECARD issue, so the
 * cell and the panel can never disagree about which cards are orphans.
 *
 * @returns {{ orphans: Array, orphansByCell: Map }} orphansByCell is
 *          cellKey(facility_id, work_date) → [timecard], ready for the grid.
 */
export function indexOrphanTimecards({ assignments = [], timecards = [], days = [] } = {}) {
  const inRange = new Set(days.map((d) => d.iso));
  const scheduled = scheduledStaffDayKeys(assignments);
  const orphans = [];
  const orphansByCell = new Map();
  for (const t of timecards || []) {
    if (!t || !t.staff_id || !t.facility_id || !t.work_date) continue;
    if (inRange.size && !inRange.has(t.work_date)) continue;
    if (scheduled.has(staffDayKey(t.staff_id, t.facility_id, t.work_date))) continue;
    orphans.push(t);
    const ck = cellKey(t.facility_id, t.work_date);
    const arr = orphansByCell.get(ck);
    if (arr) arr.push(t);
    else orphansByCell.set(ck, [t]);
  }
  return { orphans, orphansByCell };
}

// ── Non-standard-hours support ──────────────────────────────────────────────
// shift_start / shift_end are stored as instants (UTC ISO). The STANDARD live-in
// shift is 07:00 Pacific on service_date → 06:59 Pacific the NEXT calendar day
// (see laTimestamp / defaultShiftEnd in schedulerV7Data.js). Detection compares
// each row's real instants, decoded to Pacific wall-clock, against that.

// A YYYY-MM-DD shifted N whole days (UTC calendar math → DST-safe).
function addDaysISO(iso, n) {
  const [Y, M, D] = iso.split('-').map(Number);
  const dt = new Date(Date.UTC(Y, M - 1, D + n));
  const mm = `${dt.getUTCMonth() + 1}`.padStart(2, '0');
  const dd = `${dt.getUTCDate()}`.padStart(2, '0');
  return `${dt.getUTCFullYear()}-${mm}-${dd}`;
}

// Decode an instant into its America/Los_Angeles wall-clock parts. A bare
// timestamp (no Z / offset) is read as UTC — the same normalisation the rest of
// the board uses. Returns null when the value is missing or unparseable. The
// formatter is built once (module scope) — evaluateShiftHours runs per grid chip,
// so re-constructing an Intl.DateTimeFormat on every call would be wasteful.
const LA_PARTS_FMT = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/Los_Angeles', hour12: false,
  year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
});
function laPartsOf(ts) {
  if (!ts) return null;
  const s = String(ts);
  const norm = /[Zz]$|[+-]\d\d:?\d\d$/.test(s) ? s : `${s}Z`;
  const d = new Date(norm);
  if (isNaN(d.getTime())) return null;
  const p = LA_PARTS_FMT.formatToParts(d).reduce((a, x) => { a[x.type] = x.value; return a; }, {});
  return { Y: +p.year, M: +p.month, D: +p.day, h: (+p.hour) % 24, m: +p.minute };
}
const partsISO = (p) => `${p.Y}-${`${p.M}`.padStart(2, '0')}-${`${p.D}`.padStart(2, '0')}`;
// A wall-clock hour/minute as compact 12-hour "11:00 AM".
function fmt12(h, m) {
  const ampm = h < 12 ? 'AM' : 'PM';
  let hh = h % 12; if (hh === 0) hh = 12;
  return `${hh}:${`${m}`.padStart(2, '0')} ${ampm}`;
}

/**
 * Which ends of THIS row's shift another caregiver on the same home-day already
 * covers. This is what tells a partial-day handover apart from a genuine
 * coverage hole: if Merelisoni works 7:00 AM–5:00 PM and Gabriela works
 * 5:00 PM–6:59 AM, neither shift leaves the home unstaffed even though both run
 * non-standard hours. Purely structural — it compares the real instants and
 * needs no marker, so it is right even for hours set some other way.
 *
 * A row's LATE START is covered when some sibling is still on shift at that
 * moment (sibling.shift_end >= this.shift_start). A row's EARLY END is covered
 * when some sibling starts by then (sibling.shift_start <= this.shift_end).
 *
 * @param {object} row      the row being judged.
 * @param {Array}  siblings the OTHER rows on the same (facility, service_date).
 * @returns {{startCovered:boolean, endCovered:boolean}}
 */
export function siblingCoverage(row, siblings) {
  const ms = (ts) => {
    if (!ts) return null;
    const s = String(ts);
    const t = new Date(/[Zz]$|[+-]\d\d:?\d\d$/.test(s) ? s : `${s}Z`).getTime();
    return isNaN(t) ? null : t;
  };
  const start = ms(row?.shift_start);
  const end = ms(row?.shift_end);
  let startCovered = false;
  let endCovered = false;
  for (const other of siblings || []) {
    if (!other || other.id === row?.id) continue;
    const oStart = ms(other.shift_start);
    const oEnd = ms(other.shift_end);
    if (start != null && oStart != null && oEnd != null && oStart <= start && oEnd >= start) startCovered = true;
    if (end != null && oStart != null && oEnd != null && oStart <= end && oEnd >= end) endCovered = true;
  }
  return { startCovered, endCovered };
}

/**
 * Decide whether ONE assignment row runs non-standard hours, and describe it.
 * The single source of truth for BOTH the aggregate detection below and the
 * per-shift display on the board (the grid chip and the cell dialog import this).
 *
 * Returns null for a standard live-in shift, an intentional split (splits carry
 * their own purple badge and explain their own hours), or a row missing either
 * instant (can't judge → never a false flag). Otherwise an object describing the
 * exception:
 *   { startOff, endOff, startLabel, endLabel, timesLabel, chipLabel, spanLabel,
 *     coverageGap, handover }
 *   • chipLabel   — the SHORT, exception-only label for the grid chip
 *                   ("11:00 AM start", "ends 9:00 AM", "11:00 AM–2:00 PM").
 *   • spanLabel   — always the full window, short ("7:00 AM–5:00 PM"). This is
 *                   what a handover chip shows, because on a divided day the
 *                   scheduler needs BOTH ends, not just the off-standard one.
 *   • timesLabel  — the full window ("11:00 AM – 6:59 AM (next day)").
 *   • coverageGap — the unstaffed window in plain words, or null. NEVER stated
 *                   for an end another caregiver on the cell actually covers.
 *   • handover    — true when the off-standard end(s) are covered by a sibling,
 *                   i.e. this is a divided day, not a hole in the roster.
 *
 * @param {object} row schedule_assignment row (service_date, shift_start,
 *                     shift_end, split_group_id).
 * @param {object|null} coverage optional { startCovered, endCovered } from
 *                     siblingCoverage(). Omit it and behaviour is exactly as
 *                     before — every caller that does not know the cell's other
 *                     rows keeps its original, conservative result.
 */
export function evaluateShiftHours(row, coverage = null) {
  if (!row || row.split_group_id) return null; // splits are intentional, already badged
  const sd = row.service_date;
  const start = laPartsOf(row.shift_start);
  const end = laPartsOf(row.shift_end);
  if (!sd || !start || !end) return null; // missing instants → cannot judge
  const nextISO = addDaysISO(sd, 1);
  const startStd = partsISO(start) === sd && start.h === 7 && start.m === 0;
  const endStd = partsISO(end) === nextISO && end.h === 6 && end.m === 59;
  if (startStd && endStd) return null; // a normal 07:00 → 06:59-next-day live-in

  const startOff = !startStd;
  const endOff = !endStd;
  const startLabel = fmt12(start.h, start.m);
  const endLabel = fmt12(end.h, end.m);
  const endNextDay = partsISO(end) !== sd;
  const timesLabel = `${startLabel} – ${endLabel}${endNextDay ? ' (next day)' : ''}`;

  let chipLabel;
  if (startOff && endOff) chipLabel = `${startLabel}–${endLabel}`;
  else if (startOff) chipLabel = `${startLabel} start`;
  else chipLabel = `ends ${endLabel}`;
  const spanLabel = `${startLabel}–${endLabel}`;

  // A divided day: every end that is off-standard is picked up by another
  // caregiver on this same cell. The hours still need showing (that is the whole
  // point), but calling the home "uncovered" would be a false audit finding.
  const startCovered = !!coverage?.startCovered;
  const endCovered = !!coverage?.endCovered;
  const handover = !!((startOff && startCovered) || (endOff && endCovered))
    && (!startOff || startCovered) && (!endOff || endCovered);

  // The plainly-stated unstaffed window — the reason this matters. A late start
  // leaves 07:00→start empty; an early (same-day) end leaves end→06:59-next-day
  // empty. Only stated for the single-sided cases, where it's unambiguous, and
  // never when a sibling on the cell demonstrably covers that end.
  let coverageGap = null;
  if (startOff && !endOff && partsISO(start) === sd && !startCovered) {
    coverageGap = `home uncovered 7:00 AM–${startLabel}`;
  } else if (endOff && !startOff && !endNextDay && !endCovered) {
    coverageGap = `home uncovered ${endLabel}–6:59 AM next day`;
  }

  return { startOff, endOff, startLabel, endLabel, timesLabel, chipLabel, spanLabel, coverageGap, handover };
}

/**
 * Detect every scheduling problem in the visible range.
 *
 * @param {object}   p
 * @param {Array}    p.assignments      schedule_assignment rows for the range.
 * @param {object}   p.staffById        id → { name, status, email, ... }.
 * @param {object}   p.facById          id → { name, home_number, ... } (display).
 * @param {Array}    p.homes            active 'main' homes (grid rows).
 * @param {Array}    p.days             [{ iso }] ordered visible days.
 * @param {Set|null} p.staffWithPayRate ids that HAVE a rate on file, or null to
 *                                      skip NO-PAY-RATE detection (never carries
 *                                      an amount).
 * @param {Array}    p.activeStaff      active directory staff (for Available tile).
 * @param {object|null} p.timesheetLinks assignment_id → { status, sent_at }, or
 *                                      null to skip NO-LINK-ISSUED detection.
 * @param {Set|null} p.timecardKeys     'staffId|facilityId|workDate' triples that
 *                                      already have a submitted timecard.
 * @param {Array|null} p.timecards      the timecard ROWS for the range
 *                                      ({ id, staff_id, facility_id, work_date,
 *                                      status }), or null to skip both
 *                                      timecard-vs-schedule rules entirely.
 * @param {number}   p.nowMs            clock for the link window (injectable).
 * @returns {{
 *   issues: Array, cellIssues: Map, summary: object,
 *   staffIssueTypes: object, availableStaffIds: Array
 * }}
 */
export function detectIssues({
  assignments = [],
  staffById = {},
  facById = {},
  homes = [],
  days = [],
  staffWithPayRate = null,
  activeStaff = [],
  timesheetLinks = null,
  timecardKeys = null,
  timecards = null,
  // false = the staff read did not carry email addresses (the view-only board), so NO EMAIL cannot be judged and is skipped
  // rather than flagging every scheduled caregiver. Default true: every other caller is unchanged.
  emailsKnown = true,
  nowMs = Date.now(),
} = {}) {
  const dayISOs = days.map((d) => d.iso);
  const inRange = new Set(dayISOs);

  const cellIssues = new Map(); // cellKey → [{ type, severity, message }]
  const issues = [];
  const staffIssueTypes = {}; // staffId → Set(type)

  const addCell = (ck, entry) => {
    const arr = cellIssues.get(ck);
    if (arr) arr.push(entry);
    else cellIssues.set(ck, [entry]);
  };
  const markStaff = (staffId, type) => {
    if (!staffId) return;
    (staffIssueTypes[staffId] || (staffIssueTypes[staffId] = new Set())).add(type);
  };
  const facName = (id) => facById[id]?.name || 'another home';
  const staffName = (id) => staffById[id]?.name || 'Staff';

  // All assignments that fall on a visible day — INCLUDING cancelled ones. The
  // grid still renders those (see the board: a cancelled shift keeps its cell and
  // shows its note, which is the whole answer to "where did that shift go").
  const allInRangeRows = assignments.filter((a) => inRange.has(a.service_date));

  // The LIVE roster: every row that represents real work. This is the ONLY row
  // set any rule below judges. A cancelled shift with no timecard is not work —
  // it needs no link, no coverage, no pay rate, and it cannot conflict with
  // anything. See shiftIsWork() above for the one exception (a timecard).
  const inRangeRows = allInRangeRows.filter((a) => shiftIsWork(a, timecardKeys));
  // How many rows the cancellation rule removed from detection, so the board can
  // SAY why its numbers moved. A tile that silently drops from 60 to 1 with no
  // explanation reads as a bug; one that says "136 cancelled shifts are not
  // counted here" reads as an answer.
  const cancelledExcluded = allInRangeRows.length - inRangeRows.length;

  // Linked rows only (issue rules that key off a staff record).
  const staffed = inRangeRows.filter((a) => a.staff_id);

  // Which (facility|day) cells are COVERED. A cell is covered only when it holds
  // at least one LIVE, NON-TRAINEE assignment (linked OR unlinked — an
  // off-directory spreadsheet name still counts; a CANCELLED shift is nobody, so
  // a home whose only caregiver for the day was cancelled is UNCOVERED and says
  // so — inRangeRows has already dropped those). A trainee is shadowing, not staffing the
  // home, so a home-day whose ONLY assignment(s) are trainee-flagged is a
  // genuinely empty shift and must read UNCOVERED. This is the ONLY place
  // is_trainee affects coverage; every other rule (double-booked, long stretch,
  // no pay rate, no email, inactive, non-standard hours) still counts trainees.
  //
  // is_trainee is a real boolean column (NOT NULL DEFAULT false) read into every
  // row by schedulingData.getPeriodAssignments, so it is present on these
  // objects. We deliberately treat ONLY an explicit `true` as a trainee, so a row
  // somehow missing the flag counts as real coverage — failing toward "covered"
  // rather than ever falsely marking a staffed home as empty.
  const isTrainee = (a) => a.is_trainee === true;
  const coveredCells = new Set(
    inRangeRows.filter((a) => !isTrainee(a)).map((a) => cellKey(a.facility_id, a.service_date)),
  );

  // Every visible cell each staff member occupies (for the whole-person rules:
  // no pay rate, no email, long stretch all flag ALL of that person's cells).
  const cellsByStaff = new Map();
  const datesByStaff = new Map();
  for (const a of staffed) {
    (cellsByStaff.get(a.staff_id) || cellsByStaff.set(a.staff_id, []).get(a.staff_id)).push(
      cellKey(a.facility_id, a.service_date),
    );
    (datesByStaff.get(a.staff_id) || datesByStaff.set(a.staff_id, new Set()).get(a.staff_id)).add(a.service_date);
  }

  // ── DOUBLE-BOOKED (blocking) ──────────────────────────────────────────────
  // Same staff at 2+ DISTINCT facilities on the SAME date. One issue per
  // (staff, date); every cell involved is flagged with a message naming the
  // other home(s).
  const byStaffDate = new Map();
  for (const a of staffed) {
    const k = `${a.staff_id}|${a.service_date}`;
    (byStaffDate.get(k) || byStaffDate.set(k, []).get(k)).push(a);
  }
  for (const [k, rows] of byStaffDate) {
    if (uniq(rows.map((r) => r.facility_id)).length < 2) continue;
    const sep = k.lastIndexOf('|');
    const staffId = k.slice(0, sep);
    const date = k.slice(sep + 1);
    const cells = rows.map((r) => cellKey(r.facility_id, r.service_date));

    // ── Split shift (BUILD 2) ───────────────────────────────────────────────
    // Same person, two homes, one day is normal operations when the two sets of
    // hours DO NOT OVERLAP — the caregiver hands over mid-day and drives to the
    // second home. It drops out of the DOUBLE-BOOKED count and gets its own
    // purple, informational badge instead.
    //
    // TWO WAYS a day qualifies, and the times are the authoritative one:
    //   • explicitly linked (split_group_id on both rows + is_pay_home) — the
    //     marking also names which home pays the day, so it is stated;
    //   • unmarked but non-overlapping — recognised from the hours alone.
    // The marking is optional and mostly absent (in 8/22–9/4 not one two-home
    // pair carries a split_group_id, including the pair whose times genuinely do
    // not overlap), so keying off it alone would flag a real split day as an
    // error.
    //
    // A PROVEN overlap is never excused by a marking — two homes at the same time
    // is impossible however it was annotated. A marking counts only where the
    // times cannot answer the question at all (a row missing an instant, which
    // shift_start/shift_end being NOT NULL makes a non-case in production): an
    // unproven overlap defers to a human's deliberate marking, an unproven one
    // with no marking still warns.
    const linked = isLinkedSplit(rows);
    const kind = classifyDay(rows);
    const provenOverlap = kind === DOUBLE_BOOKING_KIND.OVERLAPPING && timesKnown(rows);
    if (kind !== DOUBLE_BOOKING_KIND.OVERLAPPING || (linked && !provenOverlap)) {
      const payRow = rows.find((r) => r.is_pay_home) || null;
      const payName = payRow ? facName(payRow.facility_id) : null;
      // An unmarked split still reads as deliberate on the board — the hours say
      // so — but it says it is unmarked, because marking it is what records which
      // home pays the day.
      const unmarked = linked ? '' : ' (not marked as a split)';
      rows.forEach((r) => {
        const isPay = !!r.is_pay_home;
        addCell(cellKey(r.facility_id, r.service_date), {
          type: 'split_shift',
          severity: 'info',
          staffId,
          message: isPay
            ? 'Split shift — starts here (pay home for the day)'
            : `Split shift — hours don’t overlap${payName ? `, moves here from ${payName}` : ''}${unmarked}`,
        });
      });
      markStaff(staffId, 'split_shift');
      const otherNames = uniq(
        rows.filter((r) => !r.is_pay_home).map((r) => facName(r.facility_id)),
      );
      issues.push({
        key: `split_shift|${k}`,
        type: 'split_shift',
        severity: 'info',
        staffId,
        serviceDate: date,
        cells,
        jumpCell: cells[0],
        title: staffName(staffId),
        detail: payName
          ? `${fmtDate(date)} — starts ${payName} (pay), then ${otherNames.join(', ')}`
          : `${fmtDate(date)} — split across ${uniq(rows.map((r) => facName(r.facility_id))).join(', ')}`,
      });
      continue; // never also flag as double-booked
    }

    // ── Genuine double-booking (blocking) ───────────────────────────────────
    // Every conflicting home by display name (never a raw llc_id / legal entity).
    const homeNames = uniq(rows.map((r) => facName(r.facility_id)));
    rows.forEach((r) => {
      const others = uniq(rows.filter((o) => o.facility_id !== r.facility_id).map((o) => facName(o.facility_id)));
      // The HOURS are the proof, so the cell states them: "7:00 AM – 6:59 AM
      // (next day)" at two homes is what makes it self-evidently impossible
      // rather than something the scheduler has to go and check.
      const when = formatShiftWindow(r.shift_start, r.shift_end);
      addCell(cellKey(r.facility_id, r.service_date), {
        type: 'double_booked',
        severity: 'blocking',
        staffId,
        message: `Also scheduled at ${others.join(', ')} today — overlapping hours${when ? ` (${when} here)` : ''}`,
      });
    });
    markStaff(staffId, 'double_booked');
    issues.push({
      key: `double_booked|${k}`,
      type: 'double_booked',
      severity: 'blocking',
      staffId,
      serviceDate: date,
      cells,
      jumpCell: cells[0],
      title: staffName(staffId),
      // State the whole conflict on the row so it reads without clicking:
      // "<date> — <home A> AND <home B> · overlapping hours". Both sides are
      // always named — the decision is WHICH home they are actually at, and it
      // cannot be made from one name.
      detail: `${fmtDate(date)} — ${homeNames.join(' AND ')} · overlapping hours`,
    });
  }

  // ── INACTIVE SCHEDULED (blocking) ─────────────────────────────────────────
  // One issue per cell where the linked staff record is not active.
  for (const a of staffed) {
    const st = staffById[a.staff_id];
    if (!isInactive(st)) continue;
    const ck = cellKey(a.facility_id, a.service_date);
    addCell(ck, { type: 'inactive_scheduled', severity: 'blocking', staffId: a.staff_id, message: `${st.name} is inactive in the directory` });
    markStaff(a.staff_id, 'inactive_scheduled');
    issues.push({
      key: `inactive_scheduled|${a.id}`,
      type: 'inactive_scheduled',
      severity: 'blocking',
      staffId: a.staff_id,
      facilityId: a.facility_id,
      serviceDate: a.service_date,
      cells: [ck],
      jumpCell: ck,
      title: st.name,
      detail: `Inactive · ${facName(a.facility_id)} · ${fmtDate(a.service_date)}`,
    });
  }

  // ── NO EMAIL + NO PAY RATE (payroll) ──────────────────────────────────────
  // Per DISTINCT scheduled staff; flags ALL of that person's cells.
  for (const [staffId, cells] of cellsByStaff) {
    const st = staffById[staffId];
    if (emailsKnown && !emailReachable(st)) {
      // ONE flag, TWO causes — deliberately not split into a second issue type.
      // For a Home Director the consequence is identical (this caregiver cannot
      // be sent a link, so chase them another way), and a second payroll-tier
      // flag would just dilute the one they already act on. The MESSAGE carries
      // the difference, because the FIX is completely different: put an address
      // on file, versus correct an address that is bouncing.
      const bouncing = isEmailBouncing(st);
      const message = bouncing
        ? `Email is bouncing — ${st?.emailBounceReason === 'complaint'
            ? 'this address reported our mail as spam'
            : 'this address is rejecting our mail'}. Nothing sent to it arrives; correct the address on their staff profile.`
        : 'No email on file — can’t receive a timesheet link';
      cells.forEach((ck) => addCell(ck, { type: 'no_email', severity: 'payroll', staffId, bouncing, message }));
      markStaff(staffId, 'no_email');
      issues.push({
        key: `no_email|${staffId}`,
        type: 'no_email',
        severity: 'payroll',
        staffId,
        bouncing,
        cells,
        jumpCell: cells[0],
        title: staffName(staffId),
        detail: message,
      });
    }
    // Only run NO-PAY-RATE when the "has a rate" set was supplied. The Set holds
    // '<staff>' for a default rate (every home) and '<staff>@<facility>' for a
    // home's own rate — never the amount. A cell is rateless when neither
    // applies at THAT home (same order as public.payout_rate_at_home()).
    const ratelessCells = staffWithPayRate && !staffWithPayRate.has(staffId)
      ? cells.filter((ck) => !staffWithPayRate.has(`${staffId}@${String(ck).split('|')[0]}`))
      : [];
    if (ratelessCells.length) {
      ratelessCells.forEach((ck) => addCell(ck, { type: 'no_pay_rate', severity: 'payroll', staffId, message: 'No pay rate on file — they would be paid nothing' }));
      markStaff(staffId, 'no_pay_rate');
      issues.push({
        key: `no_pay_rate|${staffId}`,
        type: 'no_pay_rate',
        severity: 'payroll',
        staffId,
        cells: ratelessCells,
        jumpCell: ratelessCells[0],
        title: staffName(staffId),
        detail: 'No pay rate on file — they would be paid nothing',
      });
    }
  }

  // ── NO LINK ISSUED (payroll) ──────────────────────────────────────────────
  // The silent one. Links are staged by a scheduled run for shifts starting about
  // LINK_WINDOW_HOURS out; a caregiver added to the board AFTER that run has passed
  // for their shift is never looked at again, so they get no email, no portal page
  // and no signed timecard — and until now nothing on the board said so. That is a
  // real day of pay lost (Ratu Peceli Bainitabua, added to 7/29 at 08:22).
  //
  // Flagged per assignment when ALL of:
  //   • a caregiver is linked (an empty slot has nobody to email),
  //   • that caregiver is REACHABLE by email (an address on file that is not
  //     known-bouncing) — see the exclusion note below,
  //   • the shift starts within LINK_WINDOW_HOURS or has already started,
  //   • no live timesheet_link row exists for it, and
  //   • no timecard was submitted for (staff, facility, date) — hours captured
  //     another way (an admin_manual card) are not a payroll gap.
  //
  // WHAT THIS FLAG IS FOR — and what it deliberately leaves to other rules. Every
  // row under "No link issued" must be one a human can clear by sending a link.
  // Both exclusions above exist because the alternative is a flag people learn to
  // ignore, which is worse than no flag:
  //   • TIMECARD ALREADY SUBMITTED — nothing is outstanding. The hours are in.
  //     This also matches the issuer, which skips such a shift as
  //     `already_submitted` (issue-timesheet-links, any card status), so flagging
  //     it would point at a send that cannot happen.
  //   • UNREACHABLE BY EMAIL — a link can never be issued; the issuer skips these
  //     as `no_email` (no address) or `email_bouncing` (a suppressed address it
  //     refuses to waste a send on). That is a different problem with a different
  //     fix (put a WORKING email on the directory record), and NO EMAIL above
  //     ALREADY flags every one of that caregiver's visible cells. Those shifts do
  //     not disappear from the board — they surface under the heading that owns
  //     them. This is exactly why a bouncing address must fail emailReachable():
  //     without it, a suppressed caregiver would land under "No link issued",
  //     asking a Home Director to send a link that cannot be delivered.
  //
  // Opt-in, exactly like NO PAY RATE: with timesheetLinks null the rule is skipped
  // entirely rather than flagging every shift on a board that never loaded links.
  if (timesheetLinks) {
    for (const a of staffed) {
      // The PERSON on the board, not the shift. A live link belonging to a
      // caregiver who was swapped off this shift is not this caregiver's link and
      // must not silence this flag — see timesheetLinkKey above.
      if (staffHasLiveLink(timesheetLinks, a)) continue;
      if (timecardKeys && timecardKeys.has(`${a.staff_id}|${a.facility_id}|${a.service_date}`)) continue;
      // No email → the issuer can only skip it (no_email). NO EMAIL owns this
      // shift; claiming a link was not "issued" would be asking for a send the
      // system cannot make. A caregiver missing from the directory map entirely
      // reads as no-email here AND above, so they stay visible under NO EMAIL.
      if (!emailReachable(staffById[a.staff_id])) continue;
      const h = hoursUntilInstant(a.shift_start, nowMs);
      if (h === null || h >= LINK_WINDOW_HOURS) continue; // still ahead of the run
      const ck = cellKey(a.facility_id, a.service_date);
      const started = h < 0;
      const message = started
        ? 'No link issued — this shift has already started and the caregiver can’t submit their hours'
        : 'No link issued — the automatic run has passed for this shift';
      addCell(ck, { type: 'no_link_issued', severity: 'payroll', staffId: a.staff_id, message });
      markStaff(a.staff_id, 'no_link_issued');
      issues.push({
        key: `no_link_issued|${a.id}`,
        type: 'no_link_issued',
        severity: 'payroll',
        // The board paints its per-chip marker off this, so the chip and the
        // tiles/panel/filter all read the same detection result.
        assignmentId: a.id,
        staffId: a.staff_id,
        facilityId: a.facility_id,
        serviceDate: a.service_date,
        cells: [ck],
        jumpCell: ck,
        title: staffName(a.staff_id),
        detail: `${fmtDate(a.service_date)} · ${facName(a.facility_id)} · no link issued`,
      });
    }
  }

  // ── UNSCHEDULED TIMECARD + TWO PEOPLE PAID FOR ONE SHIFT (BUILD 3) ────────
  // THE incident these two rules exist for. Filipe Naikaso worked 7/31/26 at
  // #31 Abundant Peace, signed his timecard at 08:01 the next morning, and was
  // PAID — but the 7/31 schedule row at that home is Atelaite Peti's. Both the
  // board and the Timesheets list built their rows from schedule_assignment, so
  // his day rendered nowhere: two screens agreed he had 10 days when he had 11,
  // and a 12th day was nearly paid to cover the "gap". The same silence hid the
  // real problem — Atelaite ALSO holds a paid card for that shift, so two people
  // were paid for one day and nothing said so.
  //
  // Opt-in like the rules above: with `timecards` null neither rule runs, so a
  // board whose timecard read failed stays silent rather than flagging nothing.
  if (timecards) {
    const scheduledKeys = scheduledStaffDayKeys(inRangeRows);
    const cardStatus = (t) => String(t.status || '').trim().toLowerCase();

    // (a) UNSCHEDULED TIMECARD — a card with no schedule row for its caregiver
    // at that home that day. One issue per card; the cell entry is what paints
    // the grey "unscheduled" chip's severity dot on the board.
    const { orphans } = indexOrphanTimecards({ assignments: inRangeRows, timecards, days });
    for (const t of orphans) {
      const ck = cellKey(t.facility_id, t.work_date);
      const status = cardStatus(t);
      const paidNote = status ? ` (${status})` : '';
      addCell(ck, {
        type: 'unscheduled_timecard',
        severity: 'payroll',
        staffId: t.staff_id,
        timecardId: t.id,
        message: `Timecard${paidNote} with no schedule row — ${staffName(t.staff_id)} was never scheduled at this home on this day`,
      });
      markStaff(t.staff_id, 'unscheduled_timecard');
      issues.push({
        key: `unscheduled_timecard|${t.id}`,
        type: 'unscheduled_timecard',
        severity: 'payroll',
        staffId: t.staff_id,
        facilityId: t.facility_id,
        serviceDate: t.work_date,
        timecardId: t.id,
        cells: [ck],
        jumpCell: ck,
        title: staffName(t.staff_id),
        detail: `${fmtDate(t.work_date)} · ${facName(t.facility_id)} · timecard${paidNote}, never scheduled`,
      });
    }

    // (b) TWO PEOPLE PAID FOR ONE SHIFT — on one home-day, the caregiver who IS
    // on the schedule and a caregiver who is NOT both hold an approved/paid card.
    // Deliberately keyed on "scheduled vs not" rather than "more than one card":
    // several homes legitimately run two scheduled caregivers a day, and flagging
    // those would bury the real thing in noise.
    const paidByCell = new Map(); // cellKey → { scheduled: [tc], unscheduled: [tc] }
    for (const t of timecards) {
      if (!t?.staff_id || !t.facility_id || !t.work_date) continue;
      if (!inRange.has(t.work_date)) continue;
      if (!isPaidCard(t)) continue;
      const ck = cellKey(t.facility_id, t.work_date);
      let bucket = paidByCell.get(ck);
      if (!bucket) { bucket = { scheduled: [], unscheduled: [] }; paidByCell.set(ck, bucket); }
      const onSchedule = scheduledKeys.has(`${t.staff_id}|${t.facility_id}|${t.work_date}`);
      (onSchedule ? bucket.scheduled : bucket.unscheduled).push(t);
    }
    for (const [ck, bucket] of paidByCell) {
      if (!bucket.scheduled.length || !bucket.unscheduled.length) continue;
      const all = [...bucket.scheduled, ...bucket.unscheduled];
      const sep = ck.lastIndexOf('|');
      const facilityId = ck.slice(0, sep);
      const serviceDate = ck.slice(sep + 1);
      // BOTH sides are always named, on the cell and in the panel — the whole
      // point is that neither screen could tell you who else was paid.
      const scheduledNames = uniq(bucket.scheduled.map((t) => staffName(t.staff_id)));
      const otherNames = uniq(bucket.unscheduled.map((t) => staffName(t.staff_id)));
      const bothNames = uniq([...scheduledNames, ...otherNames]);
      all.forEach((t) => addCell(ck, {
        type: 'double_paid_shift',
        severity: 'blocking',
        staffId: t.staff_id,
        timecardId: t.id,
        message: `Two people paid for this one shift — ${bothNames.join(' AND ')}`,
      }));
      all.forEach((t) => markStaff(t.staff_id, 'double_paid_shift'));
      issues.push({
        key: `double_paid_shift|${ck}`,
        type: 'double_paid_shift',
        severity: 'blocking',
        facilityId,
        serviceDate,
        staffIds: all.map((t) => t.staff_id),
        cells: [ck],
        jumpCell: ck,
        title: bothNames.join(' AND '),
        detail: `${fmtDate(serviceDate)} · ${facName(facilityId)} · ${scheduledNames.join(', ')} (scheduled) and ${otherNames.join(', ')} (not scheduled) both paid`,
      });
    }
  }

  // ── NON-STANDARD HOURS (coverage risk) ────────────────────────────────────
  // One issue per assignment row whose hours are not the standard live-in day
  // (07:00 → 06:59 next day, Pacific). This is DELIBERATELY separate from a short
  // or uncovered shift: an 11:00 start and a 07:00–09:00 two-hour cover are both
  // flagged. Splits and rows missing an instant are skipped by evaluateShiftHours.
  // Every row is checked (linked OR unlinked) so an off-standard spreadsheet name
  // surfaces too; the cell entry carries the labels the grid/dialog render.
  // Siblings per (facility, service_date), so a partial-day handover is judged
  // against the caregivers who actually cover the rest of the day rather than in
  // isolation. Built once here, not per row.
  const rowsByCell = new Map();
  for (const a of inRangeRows) {
    const ck = cellKey(a.facility_id, a.service_date);
    if (!rowsByCell.has(ck)) rowsByCell.set(ck, []);
    rowsByCell.get(ck).push(a);
  }
  for (const a of inRangeRows) {
    const ck0 = cellKey(a.facility_id, a.service_date);
    const nh = evaluateShiftHours(a, siblingCoverage(a, rowsByCell.get(ck0) || []));
    if (!nh) continue;
    const ck = ck0;
    const message = nh.handover
      ? `Partial day / handover: ${nh.timesLabel} — the rest of the day is covered by another caregiver at this home`
      : `Non-standard hours: ${nh.timesLabel} (standard 7:00 AM–6:59 AM next day)${nh.coverageGap ? ` — ${nh.coverageGap}` : ''}`;
    addCell(ck, { type: 'non_standard_hours', severity: 'nonstandard', staffId: a.staff_id || null, message, hours: nh });
    if (a.staff_id) markStaff(a.staff_id, 'non_standard_hours');
    const who = (a.staff_id && staffById[a.staff_id]?.name) || a.source_name || 'Shift';
    issues.push({
      key: `non_standard_hours|${a.id}`,
      type: 'non_standard_hours',
      severity: 'nonstandard',
      staffId: a.staff_id || null,
      facilityId: a.facility_id,
      serviceDate: a.service_date,
      cells: [ck],
      jumpCell: ck,
      title: who,
      detail: `${fmtDate(a.service_date)} · ${facName(a.facility_id)} · ${nh.timesLabel}`,
    });
  }

  // ── UNCOVERED SHIFT (coverage) ────────────────────────────────────────────
  // Active 'main' home with no assignment on a visible day.
  let uncoveredCount = 0;
  for (const h of homes) {
    for (const iso of dayISOs) {
      const ck = cellKey(h.id, iso);
      if (coveredCells.has(ck)) continue;
      uncoveredCount++;
      addCell(ck, { type: 'uncovered', severity: 'coverage', staffId: null, message: 'No caregiver scheduled' });
      issues.push({
        key: `uncovered|${ck}`,
        type: 'uncovered',
        severity: 'coverage',
        facilityId: h.id,
        serviceDate: iso,
        cells: [ck],
        jumpCell: ck,
        title: `H${h.home_number} ${h.name}`,
        detail: `Uncovered · ${fmtDate(iso)}`,
      });
    }
  }

  // ── LONG STRETCH (advisory) ───────────────────────────────────────────────
  // Longest run of consecutive scheduled days within the range ≥ 14. One issue
  // per staff; flags all of that person's cells.
  for (const [staffId, dset] of datesByStaff) {
    const sorted = Array.from(dset).sort();
    let best = 1;
    let bestStart = sorted[0];
    let bestEnd = sorted[0];
    let run = 1;
    let curStart = sorted[0];
    for (let i = 1; i < sorted.length; i++) {
      if (dayGap(sorted[i - 1], sorted[i]) === 1) {
        run++;
      } else {
        run = 1;
        curStart = sorted[i];
      }
      if (run > best) {
        best = run;
        bestStart = curStart;
        bestEnd = sorted[i];
      }
    }
    if (best < 14) continue;
    const cells = cellsByStaff.get(staffId) || [];
    cells.forEach((ck) => addCell(ck, { type: 'long_stretch', severity: 'advisory', staffId, message: `${best} consecutive days scheduled without a day off` }));
    markStaff(staffId, 'long_stretch');
    issues.push({
      key: `long_stretch|${staffId}`,
      type: 'long_stretch',
      severity: 'advisory',
      staffId,
      cells,
      jumpCell: cells[0],
      title: staffName(staffId),
      detail: `${best} consecutive days without a day off (${fmtDate(bestStart)}–${fmtDate(bestEnd)})`,
    });
  }

  // ── Summary tiles ─────────────────────────────────────────────────────────
  const totalHomeDays = homes.length * dayISOs.length;
  const coveredHomeDays = totalHomeDays - uncoveredCount;
  // totalHomeDays is homes × days, so cancelled shifts never touched the
  // DENOMINATOR — they only ever inflated the covered side. Excluding them from
  // coveredCells is therefore the whole fix: Aug 22–Sep 4 goes 400/406 → 385/406,
  // revealing 15 home-days that were reading as staffed with nobody live on them.
  //
  // Coverage % must never round UP into 100 — this metric exists to surface
  // gaps, so 404/406 (99.5%) has to read 99%, not a falsely-reassuring 100%.
  // 100% only when every home-day is covered; 0% only when none are. Between
  // those, floor (never round) and clamp to 1..99 so a single uncovered day
  // can't read 100% and a single covered day can't read 0%. null → render "—".
  let coveragePct;
  if (!totalHomeDays) {
    coveragePct = null;
  } else if (coveredHomeDays >= totalHomeDays) {
    coveragePct = 100;
  } else if (coveredHomeDays <= 0) {
    coveragePct = 0;
  } else {
    coveragePct = Math.min(99, Math.max(1, Math.floor((coveredHomeDays / totalHomeDays) * 100)));
  }
  // "Issues" tile = every problem EXCEPT uncovered coverage gaps (which have
  // their own tile) and split shifts (which are intentional, not problems).
  const issuesCount = issues.filter((i) => i.type !== 'uncovered' && i.type !== 'split_shift').length;
  const splitCount = issues.filter((i) => i.type === 'split_shift').length;
  // Its own count, alongside Uncovered shifts, because it is its own kind of
  // exposure: an uncovered day is a home with nobody in it, a double-booked day
  // is a home that BELIEVES it is covered and is not. Folded into the general
  // "Issues" total, 60 of them read as a number nobody acts on.
  const doubleBookedCount = issues.filter((i) => i.type === 'double_booked').length;

  const scheduledIds = new Set(datesByStaff.keys());
  const availableStaff = activeStaff.filter((s) => !scheduledIds.has(s.id));

  return {
    issues,
    cellIssues,
    staffIssueTypes,
    availableStaffIds: availableStaff.map((s) => s.id),
    summary: {
      coveragePct,
      coveredHomeDays,
      totalHomeDays,
      uncoveredCount,
      issuesCount,
      doubleBookedCount,
      splitCount,
      availableCount: availableStaff.length,
      // Cancelled shifts on visible days that are NOT counted in anything above.
      cancelledExcluded,
    },
  };
}

// Winning (lowest-rank) severity among a cell's issue entries, or null.
export function topSeverity(entries) {
  if (!entries || !entries.length) return null;
  let best = null;
  for (const e of entries) {
    const rank = SEVERITY[e.severity]?.rank ?? 99;
    if (best === null || rank < best.rank) best = { severity: e.severity, rank };
  }
  return best ? best.severity : null;
}

// Sort comparator for the Needs-attention panel: severity first, then the
// stable per-type order, then the human title.
export function issueSort(a, b) {
  const sa = SEVERITY[a.severity]?.rank ?? 99;
  const sb = SEVERITY[b.severity]?.rank ?? 99;
  if (sa !== sb) return sa - sb;
  const oa = ISSUE_TYPES[a.type]?.order ?? 99;
  const ob = ISSUE_TYPES[b.type]?.order ?? 99;
  if (oa !== ob) return oa - ob;
  return String(a.title).localeCompare(String(b.title));
}
