// "At this home since": the ONE shared answer to "since when has this resident been living at THIS home?".
//
// Decided with the owner: the LIC 622 Admission Date is the at-this-home date (candidate C with a one-day gap rule), computed by one
// shared helper. Callers must use this file; do not copy the algorithm inline.
//   - ResidentOverviewCard "At This Home Since" (today)
//   - the LIC 622 print (later)
//
// Pure: no network, no clock, no Date objects, no toISOString().slice() (CLAUDE.md section 3, rule 10). Dates are 'YYYY-MM-DD'
// strings. Day arithmetic uses Date.UTC(y, m-1, d) / 86400000, which is calendar-day exact and does not depend on a time zone.
//
// currentHomeStart(assignments, opts?) -> {
//   date: 'YYYY-MM-DD' | null,
//   reason: 'ok' | 'no_active_assignment' | 'active_assignment_has_no_home' | 'active_assignment_missing_start_date',
//   active_assignment_id, active_start, active_row_count, ambiguous, run_row_count }
//
//   assignments  ALL rows of ONE resident, any order: [{ id, status, start_date, end_date, facility_id }]. facility_id is resolved by
//                the caller (resolveAssignmentHomes below); null = the Bed -> Room -> Facility chain is broken.
//   opts.maxGapDays  integer >= 0, default 1.
//
// Rules, in order:
//   1. The active row is the one with status 'active' exactly. If several, take the latest start_date (tie: smallest id) and set
//      ambiguous true. None -> date null, reason no_active_assignment.
//   2. An active row without a (valid) start date -> date null, reason active_assignment_missing_start_date.
//   3. An active row with no home -> date null, reason active_assignment_has_no_home, active_start filled in. A home is NEVER guessed.
//   4. History = rows with status 'active' or 'completed', a valid start_date and a non-null facility_id. Everything else (reserved,
//      any other status, homeless rows, rows without a start) is dropped, and a dropped row neither starts nor breaks a run.
//   5. History is ordered by start_date ascending, ties by id ascending.
//   6. A row starts a NEW run against the previous row when: (a) it is the first row; (b) facility_id differs; or (c) the previous row
//      has an end_date AND next.start_date minus previous.end_date is greater than maxGapDays calendar days. A previous row with no
//      end_date never triggers (c). (An end_date that is not a real date counts as no end_date.)
//   7. gap = next.start - previous.end. A transfer leaves exactly 1 (ends 11/29, starts 11/30); the same day is 0. Both are
//      continuous. 2 or more starts a new run, so a discharge and a readmission to the SAME home gives the readmission date.
//   8. The result date is the start_date of the first row of the run that contains the chosen active row. A room change inside the
//      home does not move it; a move to another home, or back to a previous home (A to B to A), does.
//   9. Never throws: a non-array is treated as []; malformed rows are ignored by rule 4.
//
// What a CALLER does with the answer:
//   - Card ("At This Home Since"): show `date`; when reason is active_assignment_has_no_home keep today's behavior and show
//     active_start; when reason is no_active_assignment keep hiding the row.
//   - LIC 622 print (later): print formatUsDate(date). When date is null print BLANK with a warning that names the reason. NEVER fall
//     back to the move-in date, to active_start, or to a guess. When `ambiguous` is true, print the date and warn.

const DAY_MS = 86400000;
const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const DEFAULT_MAX_GAP_DAYS = 1;

function isLeap(y) {
  return (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
}

function daysInMonth(y, m) {
  if (m === 2) return isLeap(y) ? 29 : 28;
  return m === 4 || m === 6 || m === 9 || m === 11 ? 30 : 31;
}

// 'YYYY-MM-DD' (a real calendar date) -> whole days since 1970-01-01; anything else -> null. Years before 1000 are refused:
// Date.UTC reads years 0-99 as 1900-1999, which would silently turn a typo into a wrong date.
function dayNumber(s) {
  if (typeof s !== "string") return null;
  const m = DATE_RE.exec(s);
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  if (y < 1000 || mo < 1 || mo > 12 || d < 1 || d > daysInMonth(y, mo)) return null;
  return Math.round(Date.UTC(y, mo - 1, d) / DAY_MS);
}

function hasHome(v) {
  return v != null && v !== "";
}

function idKey(id) {
  return id == null ? "" : String(id);
}

function cmpId(a, b) {
  const x = idKey(a);
  const y = idKey(b);
  return x < y ? -1 : x > y ? 1 : 0;
}

/**
 * The date this resident's current stay at their current home began, or null with a reason. See the header for the rules.
 * @param {Array} assignments  every Assignment row of ONE resident, with facility_id already resolved
 * @param {{ maxGapDays?: number }} [opts]
 */
export function currentHomeStart(assignments, opts) {
  const rows = Array.isArray(assignments) ? assignments.filter((r) => r && typeof r === "object") : [];
  const rawGap = opts && opts.maxGapDays;
  const maxGap = Number.isInteger(rawGap) && rawGap >= 0 ? rawGap : DEFAULT_MAX_GAP_DAYS;

  const result = {
    date: null,
    reason: "no_active_assignment",
    active_assignment_id: null,
    active_start: null,
    active_row_count: 0,
    ambiguous: false,
    run_row_count: 0,
  };

  // Rule 1: the active row.
  const actives = rows.filter((r) => r.status === "active");
  result.active_row_count = actives.length;
  if (actives.length === 0) return result;
  result.ambiguous = actives.length > 1;

  let active = null;
  let activeDay = null;
  for (const r of actives) {
    const day = dayNumber(r.start_date);
    // latest start wins; a row with no valid start loses to any row with one; on a tie the smallest id wins
    const better =
      active === null ||
      (day !== null && (activeDay === null || day > activeDay)) ||
      (day === activeDay && cmpId(r.id, active.id) < 0);
    if (better) {
      active = r;
      activeDay = day;
    }
  }
  result.active_assignment_id = active.id == null ? null : active.id;

  // Rule 2: no start date.
  if (activeDay === null) {
    result.reason = "active_assignment_missing_start_date";
    return result;
  }
  result.active_start = active.start_date;

  // Rule 3: no home. Never guess one.
  if (!hasHome(active.facility_id)) {
    result.reason = "active_assignment_has_no_home";
    return result;
  }

  // Rules 4 and 5: history, in order.
  const history = [];
  for (const r of rows) {
    if (r.status !== "active" && r.status !== "completed") continue;
    const start = dayNumber(r.start_date);
    if (start === null || !hasHome(r.facility_id)) continue;
    history.push({ row: r, start, end: dayNumber(r.end_date) });
  }
  history.sort((a, b) => a.start - b.start || cmpId(a.row.id, b.row.id));

  // Rules 6 and 7: split into runs.
  const runs = [];
  let prev = null;
  for (const h of history) {
    const startsNewRun =
      prev === null ||
      prev.row.facility_id !== h.row.facility_id ||
      (prev.end !== null && h.start - prev.end > maxGap);
    if (startsNewRun) runs.push([]);
    runs[runs.length - 1].push(h);
    prev = h;
  }

  // Rule 8: the run that contains the chosen active row.
  const run = runs.find((r) => r.some((h) => h.row === active));
  if (!run) return result; // unreachable: rules 2 and 3 guarantee the active row is in the history
  result.date = run[0].row.start_date;
  result.reason = "ok";
  result.run_row_count = run.length;
  return result;
}

function lookup(map, key) {
  if (key == null || map == null) return undefined;
  if (typeof map.get === "function") return map.get(key);
  return map[key];
}

/**
 * Adds facility_id to every assignment through Assignment -> Bed -> Room -> Facility. Never uses resident.assigned_facility_id and
 * ignores any facility_id already on the row. A missing link at any step gives null. Returns new objects; the input is not changed.
 * @param {Array} assignments  rows with bed_id
 * @param {Object|Map} bedMap  bed id -> bed ({ room_id })
 * @param {Object|Map} roomMap room id -> room ({ facility_id })
 */
export function resolveAssignmentHomes(assignments, bedMap, roomMap) {
  if (!Array.isArray(assignments)) return [];
  return assignments
    .filter((a) => a && typeof a === "object")
    .map((a) => {
      const bed = lookup(bedMap, a.bed_id);
      const room = bed ? lookup(roomMap, bed.room_id) : undefined;
      const facilityId = room && hasHome(room.facility_id) ? room.facility_id : null;
      return { ...a, facility_id: facilityId };
    });
}

/**
 * 'YYYY-MM-DD' -> 'MM/DD/YYYY' by string surgery (no Date, so no time-zone shift). Null, a non-string or anything that is not a real
 * calendar date gives ''.
 */
export function formatUsDate(s) {
  if (dayNumber(s) === null) return "";
  return `${s.slice(5, 7)}/${s.slice(8, 10)}/${s.slice(0, 4)}`;
}
