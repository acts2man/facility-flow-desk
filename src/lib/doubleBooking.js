// ============================================================================
// Double-booking detection (pure: no Supabase, no React, no date-fns).
//
// A caregiver is paid ONE DAY RATE PER DAY. Two homes on one date is therefore
// not automatically wrong — it is wrong only when the caregiver would have to be
// in both places AT THE SAME TIME. That distinction is the whole of this module,
// and it is decided by comparing shift_start/shift_end, never by counting rows.
//
// THE TWO CASES
// ----------------------------------------------------------------------------
//   OVERLAPPING  Two homes whose shift intervals intersect. Physically
//                impossible — a live-in shift runs 07:00 → 06:59 the next day
//                (23h59m), so two identical live-in shifts at two homes cannot
//                both happen. This is the real double-booking: it produces a
//                phantom missing timesheet for the shift nobody works, and it
//                has already produced two PAID timecards for one day.
//   SPLIT DAY    Two homes whose intervals do NOT intersect — the caregiver
//                hands over mid-day and drives to the second home. Ordinary
//                operations (see markDayAsSplit in schedulingData.js, which
//                enforces a travel gap). NEVER an error, never blocked.
//
// WHY NOT split_group_id?
// ----------------------------------------------------------------------------
// A split CAN be marked explicitly (split_group_id + is_pay_home) and the board
// renders that marking. But marking is optional and mostly absent: in the
// 8/22–9/4 period every one of the 62 two-home pairs carries a NULL
// split_group_id, including the one pair whose times genuinely don't overlap.
// Keying off the marker would flag that legitimate split day as an error and let
// the 59 impossible ones through unremarked. The times are the fact; the marker
// is an annotation. So: times decide, and an explicit marking is only ever used
// to ADD certainty, never to withhold a warning.
//
// UNKNOWN TIMES FAIL TOWARD THE WARNING
// ----------------------------------------------------------------------------
// A row with a null/unparseable shift_start or shift_end cannot be proven
// non-overlapping. Since every consumer here WARNS rather than blocks, the safe
// direction is to treat unknown as overlapping: the worst case is a scheduler
// reading one sentence about a day that turns out to be fine, versus silently
// reproducing the exact bug this module exists to stop.
// ============================================================================
import { formatDayISO } from '@/lib/copyForwardRange';

export const DOUBLE_BOOKING_KIND = {
  OVERLAPPING: 'overlapping',
  SPLIT: 'split',
};

// Note prefix stamped on schedule_assignment.note when a scheduler copies a
// double-booking forward anyway. Deliberately DISTINCT from
// UNAVAILABLE_OVERRIDE_PREFIX: these are different decisions about different
// facts, the unavailability override report reads the unavailability_override_*
// COLUMNS (not the note), and nothing here may disturb it.
export const DOUBLE_BOOKED_OVERRIDE_PREFIX = 'DOUBLE-BOOKED OVERRIDE: ';

export function doubleBookedOverrideNote(reason) {
  return DOUBLE_BOOKED_OVERRIDE_PREFIX + String(reason || '').trim();
}

// Epoch ms for a timestamp, or null when it is missing/unparseable. Comparing
// instants sidesteps timezones entirely — shift_start/shift_end are absolute
// UTC instants, so an overnight 07:00 → next-day 06:59 needs no special case.
function instant(ts) {
  if (!ts) return null;
  const t = Date.parse(ts);
  return Number.isNaN(t) ? null : t;
}

/**
 * Do [aStart, aEnd) and [bStart, bEnd) intersect?
 *
 * Half-open on purpose: a shift ending at 13:00 and one starting at 13:00 do NOT
 * overlap — that is a clean handover, the exact case a split day is. Any unknown
 * bound returns true (see the header: unknown fails toward the warning).
 */
export function intervalsOverlap(aStart, aEnd, bStart, bEnd) {
  const s1 = instant(aStart);
  const e1 = instant(aEnd);
  const s2 = instant(bStart);
  const e2 = instant(bEnd);
  if (s1 === null || e1 === null || s2 === null || e2 === null) return true;
  return s1 < e2 && s2 < e1;
}

// Two assignment-shaped rows overlap in time.
export function rowsOverlap(a, b) {
  return intervalsOverlap(a?.shift_start, a?.shift_end, b?.shift_start, b?.shift_end);
}

/**
 * The rows in `dayRows` that put `candidate` in two places at once.
 *
 * `candidate` is any assignment-shaped object — an existing row, or a shift
 * about to be created ({ facility_id, shift_start, shift_end }). Only rows at a
 * DIFFERENT facility can conflict: a second slot at the SAME home on the same
 * day is a co-worker arrangement, not a double-booking, and is left alone.
 *
 * The caller is responsible for passing only rows for the same caregiver and the
 * same service_date (and for excluding the candidate itself when it is an
 * existing row — pass `excludeId`).
 */
export function conflictingRowsFor(candidate, dayRows = [], excludeId = null) {
  if (!candidate) return [];
  return (dayRows || []).filter((r) => {
    if (!r) return false;
    if (excludeId && r.id === excludeId) return false;
    if (r.id && candidate.id && r.id === candidate.id) return false;
    if (r.facility_id === candidate.facility_id) return false;
    return rowsOverlap(candidate, r);
  });
}

// The rows at a different facility that share the day WITHOUT overlapping — a
// split day. Same contract as conflictingRowsFor.
export function splitPartnersFor(candidate, dayRows = [], excludeId = null) {
  if (!candidate) return [];
  return (dayRows || []).filter((r) => {
    if (!r) return false;
    if (excludeId && r.id === excludeId) return false;
    if (r.id && candidate.id && r.id === candidate.id) return false;
    if (r.facility_id === candidate.facility_id) return false;
    return !rowsOverlap(candidate, r);
  });
}

/**
 * Classify ONE caregiver's rows on ONE date.
 *
 *   null           fewer than two distinct homes — nothing to say
 *   'overlapping'  at least one pair of homes intersects in time
 *   'split'        two or more homes, no pair intersects
 *
 * A single overlapping pair makes the whole day overlapping: Jone Tunidau's
 * three-home days are impossible even if one of the three legs would have been a
 * clean handover.
 */
export function classifyDay(rows = []) {
  const list = (rows || []).filter(Boolean);
  const homes = new Set(list.map((r) => r.facility_id));
  if (homes.size < 2) return null;
  for (let i = 0; i < list.length; i += 1) {
    for (let j = i + 1; j < list.length; j += 1) {
      if (list[i].facility_id === list[j].facility_id) continue;
      if (rowsOverlap(list[i], list[j])) return DOUBLE_BOOKING_KIND.OVERLAPPING;
    }
  }
  return DOUBLE_BOOKING_KIND.SPLIT;
}

// True when every row carries both shift instants, i.e. the overlap question can
// actually be ANSWERED rather than assumed. shift_start/shift_end are NOT NULL on
// schedule_assignment, so in production this is always true; it matters only for
// partially-built rows, where it is the difference between a proven overlap and
// an unproven one.
export function timesKnown(rows = []) {
  return (rows || []).every((r) => r && r.shift_start && r.shift_end);
}

// True when every row on the day is explicitly linked into ONE split group.
// A PROVEN overlap is never excused by this marking — two homes at the same time
// is impossible however it was annotated. It counts only where the times cannot
// answer the question (see timesKnown): there, a deliberate marking by a human is
// the better evidence.
export function isLinkedSplit(rows = []) {
  const list = (rows || []).filter(Boolean);
  if (list.length < 2) return false;
  const ids = new Set(list.map((r) => r.split_group_id || null));
  return list.every((r) => r.split_group_id) && ids.size === 1;
}

/**
 * Group double-booking records by caregiver + date so the office reads days, not
 * rows. Each record is { staff_id, source_name, service_date, facility_id,
 * againstFacilityIds }.
 *
 * `nameFor(record)` resolves the caregiver's display name and
 * `homeNameFor(facilityId)` the home's — this module holds neither directory.
 */
export function groupDoubleBookings(records, nameFor, homeNameFor) {
  const home = (id) => (homeNameFor ? homeNameFor(id) : null) || 'another home';
  return (records || [])
    .map((r) => ({
      key: `${r.staff_id || r.source_name || ''}|${r.service_date}|${r.facility_id}`,
      staff_id: r.staff_id || null,
      name: (nameFor ? nameFor(r) : null) || r.source_name || 'Caregiver',
      service_date: r.service_date,
      home: home(r.facility_id),
      against: [...new Set(r.againstFacilityIds || [])].map(home),
    }))
    .sort(
      (a, b) =>
        a.name.localeCompare(b.name) ||
        String(a.service_date).localeCompare(String(b.service_date)) ||
        a.home.localeCompare(b.home),
    );
}

/**
 * One sentence per duplicate that was left off, naming BOTH homes:
 *
 *   "Jone Tunidau — Aug 22 — #10 Golden Residence Senior Care II skipped,
 *    already at #11 Loving Legacy Senior Care II"
 *
 * Named rather than counted on purpose: a skipped duplicate means one of those
 * two homes may now be short a caregiver, and somebody has to decide which.
 */
export function describeSkippedDoubleBookings(records, nameFor, homeNameFor) {
  return groupDoubleBookings(records, nameFor, homeNameFor).map(
    (g) =>
      `${g.name} — ${formatDayISO(g.service_date)} — ${g.home} skipped, already at ${g.against.join(', ')}`,
  );
}

// Pacific wall-clock label for a shift window, e.g. "7:00 AM – 6:59 AM (next
// day)". Every timestamp in this app is read in Pacific, and the "(next day)"
// half is the point of the label: it is what makes an identical 7:00 → 6:59 pair
// at two homes read as the 23h59m live-in shift it is, rather than as two short
// ones that might plausibly fit around each other.
const LA = 'America/Los_Angeles';
function laDayAndTime(ts) {
  if (!ts) return null;
  const d = new Date(String(ts).endsWith('Z') || String(ts).includes('+') ? ts : ts + 'Z');
  if (Number.isNaN(d.getTime())) return null;
  return {
    day: d.toLocaleDateString('en-CA', { timeZone: LA }),
    time: d.toLocaleTimeString('en-US', { timeZone: LA, hour: 'numeric', minute: '2-digit' }),
  };
}
export function formatShiftWindow(shiftStart, shiftEnd) {
  const a = laDayAndTime(shiftStart);
  const b = laDayAndTime(shiftEnd);
  if (!a || !b) return '';
  return `${a.time} – ${b.time}${b.day > a.day ? ' (next day)' : ''}`;
}

// One sentence per split day that was copied untouched. Copied, mentioned, never
// blocked — "handing over mid-day" is a real thing caregivers do.
export function describeSplitDays(records, nameFor, homeNameFor) {
  return groupDoubleBookings(records, nameFor, homeNameFor).map(
    (g) => `${g.name} — ${formatDayISO(g.service_date)} — ${g.home} after ${g.against.join(', ')}`,
  );
}
