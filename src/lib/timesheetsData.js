// ============================================================================
// Timesheets review screen — data access + presentation helpers.
//
// READ-ONLY against schedule_assignment (the expected shifts). This module
// NEVER writes shift_start / shift_end — those are owned elsewhere. It reads
// schedule_assignment, timecard, timesheet_link, pay_period, facility and
// llc_sender through the entity adapter (base44.entities.*, all registered in
// KNOWN_TABLES) and writes ONLY to timecard (office manual entry, approve /
// reject, and audited edits of signed cards).
//
// DISPLAY RULES enforced here:
//   • LLC labels come from llc_sender.display_name — never a raw llc_id, never
//     the legal LLC name.
//   • Home labels come from facility.display_name — never facility.name.
//   • All timestamps render in America/Los_Angeles (raw values are UTC).
// ============================================================================
import { listAll, filterAll } from "@/lib/paginatedFetch";
import { base44 } from '@/api/base44Client';
import { classifyPeriod } from '@/lib/payPeriodClassify';
import { todayLA } from '@/lib/dateLA';
import { isCancelledShift } from '@/lib/shiftStatus';
import { buildBoardIndex, boardCheckFor } from '@/lib/timecardBoardGuard';

export const LA_TZ = 'America/Los_Angeles';

// The home's standard break windows (Pacific wall-clock). Submitted breaks that
// fall outside these are flagged as edits needing approval.
export const STANDARD_BREAKS = [
  ['11:00', '12:00'],
  ['14:00', '15:00'],
  ['18:00', '19:00'],
];

// Reason codes required when the office enters a timecard on a caregiver's behalf.
export const MANUAL_REASON_CODES = [
  { value: 'didnt_submit', label: "Didn't submit" },
  { value: 'no_access', label: 'No phone or email access' },
  { value: 'late_after_lock', label: 'Late submission after lock' },
  { value: 'on_leave', label: 'On leave' },
  { value: 'other', label: 'Other (add note)' },
];

// The caregiver certification the timesheet portal presents at signing, mirrored
// here so a reviewer reads the EXACT attestation the caregiver agreed to — the
// portal stores only certification_version on the card, not the text itself.
//
// ⚠️ DUPLICATED SOURCE — SINGLE MEANING. This is a copy of CERT_POINTS in
// supabase/functions/timesheet-portal/index.ts, keyed by that file's
// CERT_VERSION. The two MUST change together: if they drift, the drawer renders,
// next to a caregiver's signature, an attestation the caregiver never agreed to.
// When you bump CERT_VERSION / CERT_POINTS there, add the matching key here in
// the SAME edit. The test src/lib/__tests__/certificationText.test.js reads the
// edge-function source and FAILS if the current version's text does not match.
export const CERTIFICATION_TEXT = {
  '2026-07-22': [
    'I personally worked at the facility and on the date shown above.',
    'The shift and break times shown are accurate; where they differed, I have edited them.',
    'I received at least five hours of uninterrupted sleep, or I have completed the disclosure above.',
    'I did not share my link with anyone, and no one submitted this timesheet on my behalf.',
    'The information is true and complete, and I have not falsified any entry.',
    'I understand this timesheet is the basis for my pay and may be shown to labor or licensing authorities.',
  ],
};
// The certification points a signed card attested to, or NULL when the stored
// version is not mirrored here. It deliberately NEVER falls back to another
// version's text — showing the wrong attestation beside a signature is worse than
// showing none. The drawer renders an explicit "unavailable for version X" notice
// on null.
export function certificationPoints(version) {
  return (version && CERTIFICATION_TEXT[version]) ? CERTIFICATION_TEXT[version] : null;
}

// ── time helpers (all Pacific) ──────────────────────────────────────────────
// A Postgres `time` value (no date, no zone): "H:MM", "HH:MM" or "HH:MM:SS[.f]".
// The break columns (break1_out …) are this type — already Pacific wall-clock,
// so they must render AS-IS and must never be routed through Date/UTC.
const BARE_TIME_RE = /^(\d{1,2}):(\d{2})(?::\d{2}(?:\.\d+)?)?$/;

// Parse a timestamp to a Date. Handles the forms PostgREST actually returns:
// this project's DB session runs in America/Los_Angeles, so timestamptz comes
// back with a NEGATIVE offset ("2026-07-26T07:00:00-07:00") — the old check
// (append "Z" unless it ends in "Z" or contains "+") corrupted every one of
// those into "…-07:00Z" (Invalid Date). Also accepts the Postgres text form
// with a space separator and a bare-hour offset ("… 07:00:00-07").
function toDate(ts) {
  if (!ts) return null;
  if (ts instanceof Date) return isNaN(ts.getTime()) ? null : ts;
  let s = String(ts).trim();
  if (!s) return null;
  s = s.replace(' ', 'T'); // Postgres uses a space before the time; ISO uses "T"
  // A zone is present when the string ends in Z, or carries a ±HH / ±HHMM /
  // ±HH:MM offset AFTER the time (anchored past a "T" so a bare date such as
  // "2026-07-26", whose trailing "-26" resembles an offset, is not misread).
  const off = /T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?([+-]\d{2}(?::?\d{2})?)$/.exec(s);
  if (off) {
    if (/^[+-]\d{2}$/.test(off[1])) s += ':00'; // "-07" -> "-07:00" (Safari/Firefox)
  } else if (!/[zZ]$/.test(s)) {
    s += 'Z'; // genuinely zoneless -> interpret as UTC (unchanged prior behaviour)
  }
  const d = new Date(s);
  return isNaN(d.getTime()) ? null : d;
}
// "11:57 AM" or "" when missing/unparseable. A bare `time` value (break column)
// is formatted directly as Pacific wall-clock; a timestamp is converted UTC→PT.
export function fmtTime(ts) {
  if (!ts) return '';
  if (typeof ts === 'string') {
    const m = BARE_TIME_RE.exec(ts.trim());
    if (m) {
      let h = Number(m[1]) % 24;
      const ampm = h >= 12 ? 'PM' : 'AM';
      h = h % 12 || 12;
      return `${h}:${m[2]} ${ampm}`;
    }
  }
  const d = toDate(ts);
  return d ? d.toLocaleTimeString('en-US', { timeZone: LA_TZ, hour: 'numeric', minute: '2-digit', hour12: true }) : '';
}
// Compact 12-hour clock with no AM/PM for the Breaks summary a reviewer scans,
// e.g. "11:00–12:00, 2:00–3:00". Accepts a bare `time` value or a timestamp.
export function fmtBreakTime(v) {
  const s = fmtTime(v);
  return s ? s.replace(/\s*[AP]M$/i, '') : '';
}
// 24h "HH:MM" wall-clock from EITHER a bare Postgres `time` ("09:00:00") or a
// timestamp (converted to Pacific). null when missing/unparseable. This is the
// comparison currency for time-mismatch detection — laHHMM alone can't read the
// bare `time` break columns.
export function wall24(v) {
  if (!v) return null;
  if (typeof v === 'string') {
    const m = BARE_TIME_RE.exec(v.trim());
    if (m) return `${String(Number(m[1]) % 24).padStart(2, '0')}:${m[2]}`;
  }
  return laHHMM(v);
}
// Minutes since midnight (Pacific wall-clock) for a bare time or a timestamp.
function wallMinutes(v) {
  const s = wall24(v);
  if (!s) return null;
  const [h, m] = s.split(':').map(Number);
  return h * 60 + m;
}
// Wall-clock span in minutes between two timestamps, rolling past midnight when
// the end is at/before the start (the 07:00 -> next-day 06:59 overnight shift).
// Deliberately wall-clock ONLY: a card whose clock_out is stamped on the wrong
// calendar day still reads as the intended shift length, which is what a
// reviewer means by "a 90-minute day".
export function wallSpanMinutes(startTs, endTs) {
  const a = wallMinutes(startTs);
  const b = wallMinutes(endTs);
  if (a == null || b == null) return null;
  return (b <= a ? b + 1440 : b) - a;
}
// "Jul 31, 7:47 AM" (Pacific) — day + clock time, no year. The Link column's
// currency: a Team Lead spots a link that went out three days late by reading
// the actual send time against the shift date, which a relative string
// ("5 days ago") destroys.
export function fmtDayTime(ts) {
  const d = toDate(ts);
  return d ? d.toLocaleString('en-US', { timeZone: LA_TZ, month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', hour12: true }) : '';
}
// "Jul 25, 2026, 7:15 AM" (Pacific).
export function fmtDateTime(ts) {
  const d = toDate(ts);
  return d ? d.toLocaleString('en-US', { timeZone: LA_TZ, month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit', hour12: true }) : '';
}
// lock_at, with an explicit PT suffix.
export function fmtLockAt(ts) {
  const s = fmtDateTime(ts);
  return s ? `${s} PT` : '';
}
// Plain YYYY-MM-DD (a DATE column, no timezone) -> "Jul 15, 2026".
export function fmtDate(dateStr) {
  if (!dateStr) return '';
  const [Y, M, D] = String(dateStr).split('-').map(Number);
  if (!Y) return String(dateStr);
  const d = new Date(Date.UTC(Y, M - 1, D, 12));
  return d.toLocaleDateString('en-US', { timeZone: 'UTC', month: 'short', day: 'numeric', year: 'numeric' });
}
// 24h "HH:MM" wall-clock in Pacific, for comparing times. null when missing.
export function laHHMM(ts) {
  const d = toDate(ts);
  if (!d) return null;
  return new Intl.DateTimeFormat('en-US', { timeZone: LA_TZ, hour12: false, hour: '2-digit', minute: '2-digit' }).format(d).replace('24:', '00:');
}
// Rendered scheduled/submitted span, e.g. "7:00 AM – 6:59 AM".
export function fmtSpan(startTs, endTs) {
  const a = fmtTime(startTs), b = fmtTime(endTs);
  if (!a && !b) return '—';
  return `${a || '—'} – ${b || '—'}`;
}

// Scheduled span for a screen row — prefer the timecard's own stored scheduled
// window, fall back to the schedule_assignment shift window. "7:00 AM – 7:00 PM".
export function schedSpan(r) {
  return fmtSpan(r?.tc?.scheduled_start || r?.scheduledStart, r?.tc?.scheduled_end || r?.scheduledEnd);
}
// Submitted span for a screen row — the actual clocked window, else the signed
// shift window the caregiver certified (scheduled_start/end on the card). Returns
// "—" when there is no timecard.
export function submittedSpan(r) {
  const tc = r?.tc;
  if (!tc) return '—';
  return fmtSpan(tc.clock_in || tc.scheduled_start, tc.clock_out || tc.scheduled_end);
}
// "11:00–12:00, 2:00–3:00" — the up-to-three break pairs on a card (Pacific).
// "" when no breaks are recorded.
export function breaksSummary(tc) {
  if (!tc) return '';
  const parts = [];
  [['break1_out', 'break1_in'], ['break2_out', 'break2_in'], ['break3_out', 'break3_in']].forEach(([o, i]) => {
    if (tc[o] || tc[i]) parts.push(`${fmtBreakTime(tc[o]) || '—'}–${fmtBreakTime(tc[i]) || '—'}`);
  });
  return parts.join(', ');
}

// Convert a Pacific wall-clock (dateISO 'YYYY-MM-DD' + 'HH:MM') to a UTC ISO
// string, honouring PST/PDT. Used only for office manual entry / edits — never
// for schedule_assignment.
function laOffsetMinutesAt(utcMs) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: LA_TZ, hour12: false,
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
  }).formatToParts(new Date(utcMs)).reduce((a, p) => { a[p.type] = p.value; return a; }, {});
  const asUTC = Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour % 24, +parts.minute, +parts.second);
  return Math.round((asUTC - utcMs) / 60000);
}
export function laWallToISO(dateISO, hhmm) {
  if (!dateISO || !hhmm) return null;
  const [Y, M, D] = dateISO.split('-').map(Number);
  const [h, m] = hhmm.split(':').map(Number);
  const wall = Date.UTC(Y, M - 1, D, h, m, 0);
  let utc = wall - laOffsetMinutesAt(wall) * 60000;
  utc = wall - laOffsetMinutesAt(utc) * 60000;
  return new Date(utc).toISOString();
}
export function addDaysISO(dateISO, days) {
  const [Y, M, D] = dateISO.split('-').map(Number);
  const dt = new Date(Date.UTC(Y, M - 1, D + days));
  const mm = ('0' + (dt.getUTCMonth() + 1)).slice(-2);
  const dd = ('0' + dt.getUTCDate()).slice(-2);
  return `${dt.getUTCFullYear()}-${mm}-${dd}`;
}
// Anchor an "HH:MM" to a work_date, rolling to the next day when it lands
// before the shift start (the 07:00 -> next-day 06:59 overnight span).
export function anchorWall(workDate, hhmm, startHHMM) {
  if (!hhmm) return null;
  const date = (startHHMM && hhmm < startHHMM) ? addDaysISO(workDate, 1) : workDate;
  return laWallToISO(date, hhmm);
}
// Postgres `time without time zone` columns (break1_out … break3_in,
// expected_arrival) take a bare "HH:MM:SS" wall-clock string. They must NEVER
// go through anchorWall/laWallToISO: a timestamp such as
// "2026-08-28T19:00:00.000Z" is rejected by Postgres with
//   invalid input syntax for type time
// Accepts what the entry forms produce — a 24h "HH:MM" / "H:MM" / "HH:MM:SS"
// from <input type="time">, or a 12h "7:00 AM" / "07:00 pm" — and returns
// 24-hour "HH:MM:SS". Blank / unparseable input returns null (never "" and
// never a timestamp) so an empty break saves as NULL.
export function toTimeOnly(v) {
  if (v == null) return null;
  const s = String(v).trim();
  if (!s) return null;
  const m = /^(\d{1,2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?\s*([AaPp][Mm])?$/.exec(s);
  if (!m) return null;
  let h = Number(m[1]);
  const mm = Number(m[2]);
  const ss = m[3] != null ? Number(m[3]) : 0;
  if (m[4]) {
    if (h < 1 || h > 12) return null;
    const pm = m[4].toLowerCase() === 'pm';
    h = (h % 12) + (pm ? 12 : 0);
  }
  if (h > 23 || mm > 59 || ss > 59) return null;
  const pad = n => String(n).padStart(2, '0');
  return `${pad(h)}:${pad(mm)}:${pad(ss)}`;
}

// ── home labels ─────────────────────────────────────────────────────────────
// Every conversation in the business names a home by its NUMBER — "home 2",
// "home 12", "home 19" — so a label that carries only the name makes the reader
// translate. These helpers put the number back in front of it:
//
//     #12 Golden Heritage Senior Care III
//
// The name stays facility.display_name, never facility.name: `name` already
// carries its own "#NN " prefix in the database, so labelling off it would
// double the number. The number is facility.home_number.
//
// Bed-lease and room-and-board facilities carry no home_number at all. They
// label as the bare name and sort after every numbered home — never as "#null".

// The home number as a trimmed string, or null when the facility has none.
export function homeNumberOf(row) {
  const raw = row?.homeNumber;
  if (raw == null) return null;
  const s = String(raw).trim();
  return s === '' ? null : s;
}

// "#12 Golden Heritage Senior Care III", or the bare name for an unnumbered home.
export function homeLabel(row) {
  const name = row?.homeName || '(home)';
  const n = homeNumberOf(row);
  return n == null ? name : `#${n} ${name}`;
}

// Order two rows / options by home. home_number is TEXT in Postgres, so a plain
// string sort puts #10 ahead of #2 — the whole reason this exists. Cast for the
// comparison, keep unnumbered homes last, then break ties A–Z by name.
export function compareHome(a, b) {
  const ka = homeSortKey(a), kb = homeSortKey(b);
  if (ka !== kb) return ka - kb;
  return String(a?.homeName || '').localeCompare(String(b?.homeName || ''));
}
function homeSortKey(row) {
  const raw = homeNumberOf(row);
  // Guard the null BEFORE the cast: Number(null) is 0, not NaN, which would sort
  // every unnumbered home ahead of #2 instead of after #31.
  if (raw == null) return Number.POSITIVE_INFINITY;
  const n = Number(raw);
  return Number.isFinite(n) ? n : Number.POSITIVE_INFINITY;
}

// ── cancelled shifts ────────────────────────────────────────────────────────
// schedule_assignment.status records whether a shift is still real. A shift the
// office CLOSED is not outstanding work: no timesheet is owed, nobody is late,
// and nobody should be chased for one.
//
// This screen used to infer "missing" from the ABSENCE of a timecard and never
// read the status that was sitting right there on the row. That is the recurring
// bug class in this codebase — a screen inferring a state from missing data
// instead of reading the recorded one (see PR #610, and the phantom "215 no-call
// no-shows"). The recorded answer always wins over the inferred one.
//
// The cost was real: a caregiver was texted and told she was missing four days at
// #15 Abounding Peace Elderly Care. All four were cancelled — closed duplicates
// from a day she was double-scheduled and submitted from the other home. She owed
// nothing, and resending links for those days could have paid her twice for days
// already paid.
//
// Production holds exactly one cancelled spelling ('cancelled', 8 rows against
// 15,103 'scheduled'). Both spellings are accepted anyway: the cost of the extra
// string is nil, and the cost of silently mis-reading one is a caregiver being
// chased for a day she does not owe.
//
// READ ONLY. Nothing here writes status, and nothing here changes how a shift
// comes to be cancelled.
// The predicate itself now lives in @/lib/shiftStatus so /scheduling reads the
// SAME rule from the SAME place (a pure module both a data layer and the pure
// detection layer can import). Re-exported here unchanged so every existing
// caller and test of `isCancelledShift` from this module keeps working —
// behaviour on /timesheets is untouched.
// (Imported as well as re-exported: a bare `export ... from` does not bind the
// name locally, and isPhantomOutstanding below calls it.)
export { CANCELLED_SHIFT_STATUSES } from './shiftStatus';
export { isCancelledShift };

// The one predicate every outstanding-work count filters on.
//
// A cancelled shift with NO timecard is the phantom: it is the only thing this
// fix removes from Expected shifts, Missing, the Not-submitted tab and the CSV's
// outstanding rows.
//
// A cancelled shift WITH a timecard is deliberately NOT removed. If a caregiver
// submitted against a shift that was later cancelled, that timecard is real, it
// still has to be reviewed, and it still has to pay — so it keeps its place in
// Submitted and in Needs attention and simply renders with a Cancelled badge.
// (Needs attention is unaffected either way: computeAttention returns null
// without a timecard, so a cancelled shift with no card never carried a flag.)
export function isPhantomOutstanding(row) {
  return !!row && !!row.cancelled && !row.tc;
}

// ── Has the shift actually HAPPENED yet? ────────────────────────────────────
//
// The bug this answers: /timesheets called a shift "Missing" the moment it had
// no timecard, whether or not the shift had happened. Two days into the
// Aug 22 – Sep 4 period the Missing tile read 488 of 504 expected and the office
// read that as 488 timesheets to chase. 393 of them were days nobody had worked
// yet, and 39 more were shifts still running.
//
// It is the SAME class of bug as the phantom cancelled shifts (PR #656) and the
// phantom "215 no-call no-shows" before it: a screen INFERRING a state from the
// absence of data instead of reading the state that is recorded. The recorded
// facts here are schedule_assignment.shift_start / shift_end — timestamptz, i.e.
// absolute instants — so the test is an instant comparison and needs no timezone
// arithmetic, and does none.
//
// service_date is NOT the test and must never become it. The standard live-in
// shift runs 07:00 to 06:59 the NEXT day, so a service_date of Aug 24 does not
// end until Aug 25 at 06:59; and a caregiver cannot sign until the shift ends.
// Reading service_date would re-create this bug one day narrower.
//
//   past_due     ended, and no timesheet — the only rows that can be chased
//   in_progress  started, not ended — nothing is owed yet, she cannot sign
//   not_due      has not started — links go out ~15h ahead, so "Not sent" here
//                is correct rather than a failure
export const DUE_PAST = 'past_due';
export const DUE_IN_PROGRESS = 'in_progress';
export const DUE_NOT_YET = 'not_due';

// `label` is what the office reads on the screen, in the CSV and in a
// screenshot; `short` is the lower-case form for a running sentence.
export const DUE_STATE_META = {
  [DUE_PAST]: { key: DUE_PAST, label: 'Past due', tone: 'danger', short: 'past due' },
  [DUE_IN_PROGRESS]: { key: DUE_IN_PROGRESS, label: 'In progress', tone: 'info', short: 'in progress' },
  [DUE_NOT_YET]: { key: DUE_NOT_YET, label: 'Not due yet', tone: 'muted', short: 'not due yet' },
};
export function dueStateMeta(key) {
  return DUE_STATE_META[key] || DUE_STATE_META[DUE_NOT_YET];
}

// 'YYYY-MM-DD' for an instant, in Pacific. Derived from the passed `now` rather
// than the wall clock so the fallback below is testable and DST-correct.
function laDateOfInstant(ms) {
  return new Date(ms).toLocaleDateString('en-CA', { timeZone: LA_TZ });
}

// The one predicate. `row` is a loadPeriod-shaped row: scheduledStart /
// scheduledEnd carry shift_start / shift_end verbatim.
//
// Never guesses "past due" from a start alone — that would put a shift that is
// still running back on the chase list, which is the phone call this fix exists
// to stop. When shift_end is unreadable (zero rows in production; shift_start and
// shift_end are both NOT NULL) it falls back to the work date, the only other
// recorded fact, and says so.
export function shiftDueState(row, now = Date.now()) {
  // Accept an epoch ms or a Date, so a caller holding either can pass it straight in.
  const t = typeof now === 'number' ? now : new Date(now).getTime();
  const end = toDate(row?.scheduledEnd);
  const start = toDate(row?.scheduledStart);

  if (end) {
    if (end.getTime() <= t) return DUE_PAST;
    // Not ended. Whether it is underway is a question about the START.
    if (start) return start.getTime() <= t ? DUE_IN_PROGRESS : DUE_NOT_YET;
    // End on file, start missing: the work date is the only thing left to read.
    const wd = row?.workDate || null;
    return wd && wd <= laDateOfInstant(t) ? DUE_IN_PROGRESS : DUE_NOT_YET;
  }

  // No end on file at all. A work date strictly in the past has ended (the
  // longest shift the schedule holds is the live-in, which ends 06:59 the next
  // morning); today's is treated as still running, never as chaseable.
  const wd = row?.workDate || null;
  if (!wd) return DUE_NOT_YET;   // nothing recorded — never assert a chase
  const today = laDateOfInstant(t);
  if (wd < today) return DUE_PAST;
  return wd === today ? DUE_IN_PROGRESS : DUE_NOT_YET;
}

// "Ends Aug 25, 6:59 AM" / "Starts Aug 30, 7:00 AM" — the moment the state is
// about, so "In progress" is a fact a reader can check rather than a claim.
export function dueStateDetail(row, now = Date.now()) {
  const state = shiftDueState(row, now);
  if (state === DUE_IN_PROGRESS && row?.scheduledEnd) return `Ends ${fmtDayTime(row.scheduledEnd)}`;
  if (state === DUE_NOT_YET && row?.scheduledStart) return `Starts ${fmtDayTime(row.scheduledStart)}`;
  if (state === DUE_PAST && row?.scheduledEnd) return `Ended ${fmtDayTime(row.scheduledEnd)}`;
  return '';
}

// The chase list, in one place. A row is chaseable only when the shift ENDED,
// it is not cancelled, and no timecard exists. The tile, the tab, the tab count
// and the CSV all read this, so they cannot drift apart again.
export function isChaseable(row, now = Date.now()) {
  return !!row && !row.tc && !row.cancelled && shiftDueState(row, now) === DUE_PAST;
}

// Split the OWED rows (expected, not cancelled-phantom, no timecard) three ways.
// Returns counts that always sum to the owed total, so a tile that drops from
// 488 to 56 can say where the other 432 went instead of just being smaller.
export function countDueStates(rows, now = Date.now()) {
  const out = { pastDue: 0, inProgress: 0, notDueYet: 0, owed: 0 };
  (rows || []).forEach(r => {
    if (!r || r.tc || isPhantomOutstanding(r)) return;
    out.owed += 1;
    const s = shiftDueState(r, now);
    if (s === DUE_PAST) out.pastDue += 1;
    else if (s === DUE_IN_PROGRESS) out.inProgress += 1;
    else out.notDueYet += 1;
  });
  return out;
}

// The ONE label the status badge, the drawer and the CSV all read, so the
// screen, a screenshot and a spreadsheet can never tell three different stories
// about the same row. Returns { key, label } — `key` also drives the badge tone.
export function rowState(row, now = Date.now()) {
  if (isPhantomOutstanding(row)) return { key: 'cancelled', label: 'Cancelled — no timesheet owed' };
  if (row?.tc) return { key: row.statusKey, label: row.statusLabel };
  const meta = dueStateMeta(shiftDueState(row, now));
  return { key: meta.key, label: meta.label };
}

// ── status + attention ──────────────────────────────────────────────────────
export function deriveStatus(tc) {
  if (!tc) return { key: 'not_submitted', label: 'Not submitted' };
  if (tc.status === 'approved' || tc.status === 'paid') return { key: 'approved', label: 'Approved' };
  if (tc.status === 'rejected') return { key: 'rejected', label: 'Rejected' };
  if (tc.entry_source === 'admin_manual') return { key: 'admin_manual', label: 'Entered by office' };
  return { key: 'submitted', label: 'Submitted' };
}

const BREAK_COLS = [['break1_out', 'break1_in'], ['break2_out', 'break2_in'], ['break3_out', 'break3_in']];

// A submitted break must last at least this long and no longer than this to be
// plausible; outside the band (or ending before it starts, or outside the shift)
// is a red flag a reviewer must see before approving.
const MIN_BREAK_MINUTES = 30;
const MAX_BREAK_MINUTES = 180;

// Compact a list of [out,in] pairs to the non-empty ones, keeping the raw value
// (for display) and a 24h "HH:MM" (for comparison). Mirrors how the caregiver
// portal prefills assigned breaks, so an unchanged submission lines up
// position-for-position with the assignment.
function compactBreakPairs(pairs) {
  return pairs
    .map(([rawOut, rawIn]) => ({ rawOut, rawIn, out: wall24(rawOut), in: wall24(rawIn) }))
    .filter((b) => b.out || b.in);
}

// Detects the "needs attention" conditions for a submitted/entered card.
//
// Time-mismatch flags compare the card to ITS OWN schedule_assignment (never a
// constant): the portal prefills each caregiver's assigned staggered breaks +
// shift window, so a caregiver who changes nothing submits values that match the
// assignment exactly. Four flags result —
//   timesChanged / breakChanged   → amber (differs from what was assigned)
//   breakImplausible / hoursShort → red   (nonsensical, or a fraction of the shift)
// alongside the unchanged note-based flags (sleep / self-report / office / dispute
// / note). `assignment` is the schedule_assignment row (shift_start/end,
// break_N_start/end); when absent (e.g. an unmatched staff-history card) the
// assignment-relative "changed" checks are skipped, but intrinsic implausibility
// is still detected.
// `opts.noShift` is set by the callers that know it: the card has no
// schedule_assignment_id AND nothing matches its (staff, facility, work_date).
// Someone worked a day that was never scheduled — a real situation the office is
// allowed to record, but one a reviewer must see rather than discover in payroll.
export function computeAttention(tc, assignment, opts = {}) {
  if (!tc) return null;
  const asg = assignment || {};
  const haveAsg = !!assignment;
  const noShift = opts.noShift === true;

  // ── breaks: submitted vs assigned, position for position ──
  const assignedBreaks = compactBreakPairs([
    [asg.break_1_start, asg.break_1_end],
    [asg.break_2_start, asg.break_2_end],
    [asg.break_3_start, asg.break_3_end],
  ]);
  const submittedBreaks = compactBreakPairs([
    [tc.break1_out, tc.break1_in],
    [tc.break2_out, tc.break2_in],
    [tc.break3_out, tc.break3_in],
  ]);

  // Shift window (the signed scheduled window; fall back to the assignment's), as
  // wall minutes with the end rolled past midnight for an overnight shift.
  const winStart = wallMinutes(tc.scheduled_start || asg.shift_start);
  let winEnd = wallMinutes(tc.scheduled_end || asg.shift_end);
  if (winStart != null && winEnd != null && winEnd <= winStart) winEnd += 1440;

  let breakChanged = false;
  let breakImplausible = false;
  const breakRows = [];
  const nb = Math.max(assignedBreaks.length, submittedBreaks.length);
  for (let i = 0; i < nb; i++) {
    const a = assignedBreaks[i] || null;
    const s = submittedBreaks[i] || null;
    let changed = false;
    let implausible = false;
    const reasons = [];
    if (haveAsg) {
      if ((a && !s) || (!a && s)) changed = true;
      else if (a && s && (a.out !== s.out || a.in !== s.in)) changed = true;
    }
    if (s) {
      const so = wallMinutes(s.rawOut);
      const si = wallMinutes(s.rawIn);
      if (so == null || si == null) { implausible = true; reasons.push('incomplete break'); }
      else if (si < so) { implausible = true; reasons.push('ends before it starts'); }
      else {
        const dur = si - so;
        if (dur < MIN_BREAK_MINUTES) { implausible = true; reasons.push(`only ${dur} min long`); }
        else if (dur > MAX_BREAK_MINUTES) { implausible = true; reasons.push(`${(dur / 60).toFixed(1)} h long`); }
        if (winStart != null && winEnd != null) {
          let bo = so;
          let bi = si;
          if (bo < winStart) { bo += 1440; bi += 1440; }
          if (bo < winStart || bi > winEnd) { implausible = true; reasons.push('outside the shift'); }
        }
      }
    }
    if (changed) breakChanged = true;
    if (implausible) breakImplausible = true;
    breakRows.push({
      n: i + 1,
      assigned: a ? `${fmtTime(a.rawOut)}–${fmtTime(a.rawIn)}` : null,
      submitted: s ? `${fmtTime(s.rawOut)}–${fmtTime(s.rawIn)}` : null,
      changed,
      implausible,
      reason: reasons.join('; '),
    });
  }

  // ── clock times: submitted vs the signed scheduled window ──
  const timesChanged = !!(
    (tc.clock_in && tc.scheduled_start && wall24(tc.clock_in) !== wall24(tc.scheduled_start)) ||
    (tc.clock_out && tc.scheduled_end && wall24(tc.clock_out) !== wall24(tc.scheduled_end))
  );
  const schedSpanMin = wallSpanMinutes(tc.scheduled_start || asg.shift_start, tc.scheduled_end || asg.shift_end);
  const submittedSpanMin = wallSpanMinutes(tc.clock_in, tc.clock_out);
  const hoursShort = !!(schedSpanMin && submittedSpanMin != null && submittedSpanMin < 0.5 * schedSpanMin);

  // ── note-based flags (unchanged behaviour) ──
  const sleep = tc.sleep_disclosure_ok === false || !!tc.sleep_disclosure_reason;
  const selfReport = tc.self_report_type || tc.self_report_reason || null;
  const adminManual = tc.entry_source === 'admin_manual';
  const dispute = !!tc.dispute_note;
  // A free-text caregiver note isn't otherwise surfaced by the flags above, but a
  // reviewer needs to read it before approving — flag it.
  const note = !!tc.caregiver_note;

  const flags = [];
  if (breakImplausible) flags.push('break_implausible');
  if (hoursShort) flags.push('hours_short');
  if (breakChanged) flags.push('break_changed');
  if (timesChanged) flags.push('times_changed');
  if (sleep) flags.push('sleep');
  if (dispute) flags.push('dispute');
  if (selfReport) flags.push('self_report');
  if (note) flags.push('note');
  if (adminManual) flags.push('admin_manual');
  if (noShift) flags.push('no_shift');
  if (!flags.length) return null;

  return {
    flags,
    // time-mismatch (new)
    timesChanged,
    breakChanged,
    breakImplausible,
    hoursShort,
    breakRows,
    schedSpanMin,
    submittedSpanMin,
    // legacy alias still read by the drawer's "(edited vs scheduled)" hint
    edited: timesChanged || breakChanged,
    // note-based (unchanged)
    sleep,
    selfReport,
    adminManual,
    dispute,
    note,
    noShift,
  };
}

// ── shift ⇄ timecard pairing ────────────────────────────────────────────────
// A timecard is keyed (staff_id, facility_id, work_date) in the database, but
// the thing a screen row IS is a schedule_assignment. Two kinds of link exist:
//
//   1. schedule_assignment_id on the card — written by the caregiver portal and
//      by office manual entry. Authoritative: the card names its own shift, even
//      when someone COVERED that shift and the card's staff_id is therefore a
//      different caregiver than the one the shift was scheduled for.
//   2. the (staff, facility, work_date) triple — the only thing available for a
//      card whose schedule_assignment_id is NULL.
//
// Historically only (2) was used, which meant a covered shift silently read
// "Not submitted" while the covering caregiver's card sat on someone else's row.
// Match on (1) first, then fall back to (2) for cards that carry NO link — a
// linked card is never re-matched by triple, so it can only ever claim its own
// shift.
//
// THIS IS DISPLAY ONLY. Nothing here writes schedule_assignment_id; the fallback
// exists so an unlinked-but-real timecard stops being invisible, not so the
// render path can repair data behind the reviewer's back.
export function timecardKey(staffId, facilityId, workDate) {
  return `${staffId}|${facilityId}|${workDate}`;
}

// Fold the board-guard result into a row's attention object so the shared chip
// list, the Needs-attention tab and its filters pick it up like every other
// flag (see ATTENTION_FLAGS in components/timesheets/timesheetView.jsx).
//
// A blocked card with nothing else wrong has NO attention object of its own, so
// one is created — otherwise the single card a reviewer must not approve is the
// one card that never reaches the Needs-attention tab.
export function withBoardFlag(attention, boardCheck) {
  if (!boardCheck || !boardCheck.blocked) return attention;
  return { ...(attention || {}), boardMismatch: true, boardKind: boardCheck.kind };
}

// The home name used in the board-guard message. `facility.name` already
// carries the '#NN ' prefix the office names homes by, and it is the column the
// database guard reads (timecard_board_block_message), so using it here is what
// keeps the on-screen warning and the database refusal word for word identical.
// The composed fallback covers a facility row with no name.
export function boardHomeName(fac) {
  if (!fac) return null;
  if (fac.name) return fac.name;
  const dn = fac.display_name || null;
  if (!dn) return null;
  return fac.home_number == null ? dn : `#${fac.home_number} ${dn}`;
}

// shiftId -> { tc, matchedBy: 'assignment' | 'work_date' | null }.
// An unlinked card may pair with more than one shift on the same day: the
// database allows only ONE timecard per (staff, facility, date), so a legitimate
// double shift is two schedule_assignments behind a single card. Consuming the
// card on the first shift would invent a phantom missing timesheet for the second.
export function pairTimecardsToShifts(shifts, timecards) {
  const byAssignment = {};
  const unlinkedByKey = {};
  (timecards || []).forEach((tc) => {
    if (!tc) return;
    if (tc.schedule_assignment_id) {
      if (!byAssignment[tc.schedule_assignment_id]) byAssignment[tc.schedule_assignment_id] = tc;
      return;
    }
    const k = timecardKey(tc.staff_id, tc.facility_id, tc.work_date);
    if (!unlinkedByKey[k]) unlinkedByKey[k] = tc;
  });

  const paired = new Map();
  (shifts || []).forEach((sa) => {
    if (!sa?.id) return;
    const linked = byAssignment[sa.id];
    // A REJECTED card filed by a DIFFERENT caregiver does not answer the shift:
    // the person on the board still owes a report (e.g. a shift moved to
    // someone else after the first caregiver got the link and filed it). Without
    // this the shift vanished from the list and the payout screen said
    // "Missing a report" with nothing on the timesheets page to act on.
    const rejectedByOther = linked && linked.status === 'rejected'
      && sa.staff_id && linked.staff_id && linked.staff_id !== sa.staff_id;
    if (linked && !rejectedByOther) { paired.set(sa.id, { tc: linked, matchedBy: 'assignment' }); return; }
    const unlinked = unlinkedByKey[timecardKey(sa.staff_id, sa.facility_id, sa.service_date)];
    paired.set(sa.id, unlinked ? { tc: unlinked, matchedBy: 'work_date' } : { tc: null, matchedBy: null });
  });
  return paired;
}

// The reverse direction: one timecard -> the schedule_assignment behind it.
// Same precedence (explicit link, then triple). Returns null when the card
// records a day that was never scheduled.
export function assignmentForTimecard(tc, { byId = {}, byKey = {} } = {}) {
  if (!tc) return null;
  if (tc.schedule_assignment_id && byId[tc.schedule_assignment_id]) return byId[tc.schedule_assignment_id];
  return byKey[timecardKey(tc.staff_id, tc.facility_id, tc.work_date)] || null;
}

// True when the card names no shift and no shift matches its triple — i.e. it is
// genuinely unscheduled work, not merely an assignment this loader did not fetch.
export function timecardHasNoShift(tc, asg) {
  return !!tc && !asg && !tc.schedule_assignment_id;
}

// Whether the link for a not-submitted shift has expired (valid_until passed
// and it was never used).
export function linkExpired(link) {
  if (!link) return false;
  if (link.status === 'expired' || link.status === 'revoked') return true;
  if (link.used_at) return false;
  const until = toDate(link.valid_until);
  return !!(until && until.getTime() < Date.now());
}
export function reminderCount(link) {
  if (!link) return 0;
  return [link.reminder1_sent_at, link.reminder2_sent_at, link.reminder3_sent_at].filter(Boolean).length;
}

// ── which timesheet_link represents an assignment ───────────────────────────
// An assignment can carry MORE than one link row (27 do in production: 18 with
// two, one with three, eight with fifteen). Most are revoked stubs that were
// never sent — 121 revoked rows have a NULL sent_at.
//
// Picking "the first row of a `-sent_at` ordering" is WRONG for exactly those:
// Postgres sorts DESC as NULLS FIRST, so a revoked never-sent stub outranks the
// real link. Assignment e46d5c45… pairs one of those stubs with a `used` link —
// first-wins reads "Not sent" for a shift the caregiver demonstrably opened and
// submitted, which is the precise wrong answer the Link column exists to stop.
//
// So the pick happens HERE, on the rows the batched query already returned (no
// extra query), ranked by how much the row proves: opened beats sent, sent beats
// never-sent, and the latest timestamp wins within a tier.
function linkTier(l) {
  if (l?.used_at) return 3;
  if (l?.sent_at) return 2;
  return 1;
}
function linkStamp(l) {
  const d = toDate(l?.used_at || l?.sent_at || l?.valid_from || l?.created_date || l?.created_at);
  return d ? d.getTime() : 0;
}
// ── AND ONLY THIS CAREGIVER'S LINKS ─────────────────────────────────────────
// timesheet_link carries its OWN staff_id, snapshotted when the link was minted,
// and nothing ever retired those rows when the shift changed hands. So the links
// hanging off one schedule_assignment can belong to two different people.
//
// The Link column answers "did SHE get it?" — so the rows that are not hers must
// be filtered out BEFORE pickLink ranks them, or the strongest row wins regardless
// of whose it is. That is precisely the 08/31 Legacy Lane II case: Shanice
// Downer's `used` link sat on Deaja Colline Malcolm's shift, so the screen read
// "Opened" for a caregiver who had received nothing, and the shift never appeared
// on any missing or past-due list. Measured 2026-09-01: 28 shifts since 07/01
// carry a live link belonging to somebody other than the person on the board.
//
// A row with no caregiver resolved (an orphan card with no staff_id) claims no
// links at all — asserting somebody else's link for it would be the same mistake.
export function linksForStaff(links, staffId) {
  if (!staffId) return [];
  return (links || []).filter((l) => l && l.staff_id === staffId);
}

export function pickLink(links) {
  return (links || []).reduce((best, l) => {
    if (!l) return best;
    if (!best) return l;
    const tl = linkTier(l), tb = linkTier(best);
    if (tl !== tb) return tl > tb ? l : best;
    return linkStamp(l) > linkStamp(best) ? l : best;
  }, null);
}

// A re-send has to land at least this long after the link was issued to count as
// one — see linkState. Guards against a backfilled last_emailed_at equal to
// sent_at, and against the seconds between minting a link and its first email.
const RESEND_MIN_GAP_MS = 60 * 1000;

// Repeated chasing with nothing to show for it: at this many emails on a link
// whose shift STILL has no timecard, another email is not the answer — see
// isOverEmailed. Four is where "keep trying" becomes "pick up the phone".
export const OVER_EMAILED_THRESHOLD = 4;

// The one-line answer to "did she get it?", derived from the row's timesheet_link.
//
//   not_sent  no link row, or sent_at is null — nothing reached her inbox
//   opened    used_at set — she reached the portal (strongest proof of receipt,
//             so it outranks a later revoke)
//   revoked   status 'revoked' on a link that WAS sent
//   expired   valid_until has passed and it was never used
//   sent      in flight, still valid
//
// `at` is the timestamp the label is about — the moment worth reading, never a
// relative string. `tone` drives colour: not_sent / expired are the two that
// must catch the eye; sent and opened are normal states, not warnings.
//
// NOTE the deliberate split on a revoked link that was never sent: it reports
// `not_sent` (with revokedBeforeSend set for the tooltip), because the question
// this column answers is what the caregiver received, and she received nothing.
// This function NEVER touches the token or the portal URL.
export function linkState(link) {
  const base = {
    reminders: reminderCount(link),
    reissued: !!link?.reissue_of,
    revoked: link?.status === 'revoked',
    revokedBeforeSend: false,
    sentAt: link?.sent_at || null,
    validUntil: link?.valid_until || null,
    expiresPassed: false,
    // How many times the link has been EMAILED (re-sends of the same token
    // included) and when it last was — the office Resend button stamps these on
    // every confirmed send (see stampEmailed in lib/timesheetLinkResend.js).
    // NOT NULL DEFAULT 0 in Postgres, so a plain Number() is always a real count.
    emailCount: Number(link?.email_count) || 0,
    lastEmailedAt: link?.last_emailed_at || null,
    resent: false,
    resentAt: null,
  };
  const until = toDate(link?.valid_until);
  base.expiresPassed = !!(until && until.getTime() < Date.now());

  // A re-send reuses the SAME token and deliberately never moves sent_at
  // (PR #679), so the only trace of it is last_emailed_at running meaningfully
  // later than the issue time. "Meaningfully" = more than a minute, so a backfill
  // that set last_emailed_at == sent_at, and the few seconds between minting and
  // the first email, never read as a re-send. email_count >= 2 is the same fact
  // from the other side — a link only ever sent once is one line, as today.
  const emailedMs = toDate(base.lastEmailedAt)?.getTime();
  const issuedMs = toDate(base.sentAt)?.getTime();
  base.resent = base.emailCount >= 2
    && Number.isFinite(emailedMs) && Number.isFinite(issuedMs)
    && emailedMs - issuedMs > RESEND_MIN_GAP_MS;
  base.resentAt = base.resent ? base.lastEmailedAt : null;

  if (!link || !link.sent_at) {
    return { ...base, key: 'not_sent', label: 'Not sent', at: null, tone: 'danger', revokedBeforeSend: base.revoked };
  }
  if (link.used_at) return { ...base, key: 'opened', label: 'Opened', at: link.used_at, tone: 'ok' };
  if (base.revoked) return { ...base, key: 'revoked', label: 'Revoked', at: null, tone: 'muted' };
  if (base.expiresPassed) return { ...base, key: 'expired', label: 'Expired', at: link.valid_until, tone: 'warn' };
  return { ...base, key: 'sent', label: 'Sent', at: link.sent_at, tone: 'muted' };
}

// "Sent Jul 31, 7:47 AM" / "Not sent" — the rendered cell text, also the CSV value.
export function linkStateText(state) {
  if (!state) return '';
  const when = state.at ? fmtDayTime(state.at) : '';
  return when ? `${state.label} ${when}` : state.label;
}

// "today 1:51 PM" when the instant is today in Pacific, otherwise the plain
// "Sep 8, 1:51 PM" fmtDayTime gives. The re-sent line reads "today" because that
// is what the office says out loud — a link re-sent this afternoon is the case
// the button exists for — while a re-send from last week still carries its date.
export function fmtRelDayTime(ts, now = Date.now()) {
  const d = toDate(ts);
  if (!d) return '';
  const day = d.toLocaleDateString('en-CA', { timeZone: LA_TZ });
  const today = new Date(now).toLocaleDateString('en-CA', { timeZone: LA_TZ });
  if (day !== today) return fmtDayTime(ts);
  const time = d.toLocaleTimeString('en-US', { timeZone: LA_TZ, hour: 'numeric', minute: '2-digit', hour12: true });
  return `today ${time}`;
}

// The Link cell's SECOND line: "Re-sent today 1:51 PM (2x)". Empty unless the
// link has actually been emailed again after it was issued (state.resent). The
// "(Nx)" is email_count — the whole point of showing it is that a re-send reuses
// the same token and cannot move sent_at, so without this line the office reads
// the unchanged "Sent …" and thinks the re-send failed. `now` is threaded only so
// "today" is testable.
export function linkResentText(state, now = Date.now()) {
  if (!state || !state.resent || !state.resentAt) return '';
  const n = state.emailCount || 0;
  const times = n > 1 ? ` (${n}x)` : '';
  const when = fmtRelDayTime(state.resentAt, now);
  return when ? `Re-sent ${when}${times}` : `Re-sent${times}`;
}

// Repeated chasing that is not working: a link emailed OVER_EMAILED_THRESHOLD
// times or more whose shift STILL has no timecard. This is the signal buried in
// the count — one caregiver was emailed nine times for a single date across two
// days — and surfacing it is the point: past this line, another email only makes
// the inbox harder to read, and the answer is a phone call. `hasTimecard` is the
// row's own card; a link that produced a submission is never flagged, however
// many times it was emailed on the way there.
export function isOverEmailed(state, hasTimecard) {
  return !!state && !hasTimecard && (state.emailCount || 0) >= OVER_EMAILED_THRESHOLD;
}

// "Emailed 6 times — not working. Call them." — the words the flag above carries.
export function overEmailedText(state) {
  const n = state?.emailCount || 0;
  return `Emailed ${n} times — not working. Call them.`;
}

// ── loaders ─────────────────────────────────────────────────────────────────
export async function getPayPeriods() {
  const rows = await base44.entities.PayPeriod.list('period_start', 500);
  return rows || [];
}

// The pay period covering `todayISO` (YYYY-MM-DD), else the most recent one.
export function pickDefaultPeriod(periods, todayISO) {
  if (!periods || !periods.length) return null;
  const hit = periods.find(p => p.period_start <= todayISO && p.period_end >= todayISO);
  if (hit) return hit;
  // most recent period that has already started, else the earliest
  const started = periods.filter(p => p.period_start <= todayISO);
  if (started.length) return started[started.length - 1];
  return periods[0];
}

async function fetchLinksFor(shiftIds) {
  const out = [];
  const CHUNK = 80;
  for (let i = 0; i < shiftIds.length; i += CHUNK) {
    const chunk = shiftIds.slice(i, i + CHUNK);
    if (!chunk.length) continue;
    const rows = await filterAll("TimesheetLink", { schedule_assignment_id: { $in: chunk } }, '-sent_at');
    out.push(...(rows || []));
  }
  return out;
}

// llc_id -> that LLC's caregiver-facing document noun ("Time Log",
// "Contractor Activity", …). Built from the SAME llc_sender list every row
// builder already fetches for llcName, so putting doc_noun on the row costs no
// extra query. Callers that render it must apply the "Timesheet" fallback
// themselves (docNounOrDefault in lib/timecardRejectReasons.js) — a blank
// doc_noun stays null here rather than being silently defaulted at load time.
function docNounMap(llcSenders) {
  const byId = {};
  (llcSenders || []).forEach(l => {
    const noun = typeof l.doc_noun === 'string' ? l.doc_noun.trim() : '';
    if (l.llc_id && noun) byId[l.llc_id] = noun;
  });
  return byId;
}

// llc_id -> that LLC's caregiver-facing FROM address. Same already-fetched
// llc_sender list as docNounMap, so it costs no extra query. This is what a
// multi-home caregiver actually sees in her inbox: Samantha works two LLCs and
// gets contractoractivity@vitabellaelderlycare.com ("Contractor Activity") from
// one and taskcompletion@loveandserenityllc.com ("Task Completion") from the
// other — neither of which says "timesheet". The Home and LLC columns cannot
// tell a Team Lead that, which is why she could not be answered.
function senderAddressMap(llcSenders) {
  const byId = {};
  (llcSenders || []).forEach(l => {
    const addr = typeof l.from_address === 'string' ? l.from_address.trim() : '';
    if (l.llc_id && addr) byId[l.llc_id] = addr;
  });
  return byId;
}

// Loads one pay period into a flat row list, TIMECARD-FIRST, plus the derived
// labels, status, attention flags, link state, and a summary. Returns
// { rows, summary }.
//
// WHY TIMECARD-FIRST. This loader used to be `shifts.map(...)` — one row per
// schedule_assignment, with a timecard hung off it. Anything the schedule did not
// account for therefore rendered NOWHERE. Filipe Naikaso worked 7/31/26 at
// #31 Abundant Peace, signed at 08:01 the next morning and was PAID; the 7/31
// schedule row at that home belongs to Atelaite Peti, so his card was paired to
// HER row and displayed under HER name. Searching "Filipe" returned 10 of his 11
// days, the schedule board agreed on 10, and a 12th day was nearly paid to cover
// the "gap". Atelaite's own paid card for that day — unlinked, and beaten to the
// only shift row by his — rendered nowhere at all. Two paid days, both invisible,
// hiding a double payment between them.
//
// So this list is now built the way a timesheets list has to be built:
//   PASS 1 — one row per TIMECARD. The schedule is JOINED ON for context (its
//            span, its link, whether the shift was cancelled) and may be absent,
//            in which case the row says "Not scheduled". Caregiver, home and date
//            all come from the CARD, so a name search returns every timecard that
//            person signed regardless of who holds the schedule row.
//   PASS 2 — one row per shift that no timecard covers: the chase list, exactly
//            as before (pairTimecardsToShifts decides "covered", so a card that
//            legitimately answers two shifts still never invents a phantom).
//
// Nothing here writes: no schedule_assignment_id is repaired, no card is
// re-pointed. This changes only what the screen SHOWS.
export async function loadPeriod(periodStart, periodEnd) {
  const [shifts, timecards, facilities, staff, llcSenders] = await Promise.all([
    filterAll("ScheduleAssignment", { service_date: { $gte: periodStart, $lte: periodEnd } }, 'service_date'),
    filterAll("Timecard", { work_date: { $gte: periodStart, $lte: periodEnd } }, 'work_date'),
    listAll("Facility", 'display_name'),
    listAll("Staff", 'first_name'),
    base44.entities.LlcSender.list('llc_id', 500),
  ]);

  const facById = {};
  (facilities || []).forEach(f => { facById[f.id] = f; });
  const staffById = {};
  (staff || []).forEach(s => {
    staffById[s.id] = {
      name: `${s.first_name || ''} ${s.last_name || ''}`.trim() || s.email || '(unknown)',
      // contact_email is the caregiver's address (blank for ~34 active staff).
      email: (s.contact_email || '').trim() || null,
    };
  });
  const llcNameById = {};
  (llcSenders || []).forEach(l => { if (l.llc_id && l.display_name) llcNameById[l.llc_id] = l.display_name; });
  const docNounById = docNounMap(llcSenders);
  const senderAddressById = senderAddressMap(llcSenders);

  // Explicit link first, (staff, facility, work_date) as the fallback — see
  // pairTimecardsToShifts. Display only: no schedule_assignment_id is written here.
  // Used ONLY to decide which shifts are already answered (pass 2 below).
  const pairs = pairTimecardsToShifts(shifts, timecards);

  // The reverse lookup for pass 1: card -> its shift, same precedence.
  const asgById = {};
  const asgByKey = {};
  (shifts || []).forEach(a => {
    if (a.id) asgById[a.id] = a;
    const k = timecardKey(a.staff_id, a.facility_id, a.service_date);
    if (!asgByKey[k]) asgByKey[k] = a;
  });

  // "Is this caregiver on the board at THIS home on THIS date?" — the screen
  // side of the approval guard (see lib/timecardBoardGuard.js and
  // supabase/migrations/20260905140000_timecard_approval_requires_board.sql).
  // Built from `shifts`, which is every schedule row in the period across every
  // home, so "on the board at another home" and "on the board nowhere" are told
  // apart from complete knowledge rather than guessed at.
  const boardIndex = buildBoardIndex(shifts);
  const boardNames = {
    staffName: (id) => staffById[id]?.name || null,
    homeName: (id) => boardHomeName(facById[id]),
  };

  const shiftIds = (shifts || []).map(s => s.id).filter(Boolean);
  const links = await fetchLinksFor(shiftIds);
  // Group every link per assignment, then let pickLink choose the one that
  // represents it. NOT first-wins on the query's ordering — see pickLink for why
  // that silently reports "Not sent" on shifts the caregiver actually opened.
  const linksByAssignment = {};
  links.forEach(lk => {
    if (!lk.schedule_assignment_id) return;
    (linksByAssignment[lk.schedule_assignment_id] ||= []).push(lk);
  });

  // ONE row, from a timecard and/or the shift behind it. Every identity field
  // (who, where, when) is read from the CARD when there is one — that is the
  // whole point: the card is the record of work, the shift is only context.
  const buildRow = (tc, shift) => {
    const facilityId = (tc ? tc.facility_id : shift?.facility_id) || null;
    const fac = facById[facilityId] || {};
    const llcName = llcNameById[fac.llc_id] || null; // never fall back to a raw id / legal name
    const staffId = (tc ? tc.staff_id : shift?.staff_id) || null;
    const status = deriveStatus(tc);
    // Scoped to THIS row's caregiver — see linksForStaff. Without that filter a
    // link left on the shift by a caregiver who was swapped off it reads as this
    // caregiver's, and their genuinely missing link disappears from the screen.
    const link = shift ? pickLink(linksForStaff(linksByAssignment[shift.id], staffId)) : null;
    // DISPLAY: nothing on the schedule accounts for this row, so the Scheduled
    // column says "Not scheduled" instead of showing a blank span — or, worse,
    // the caregiver's own certified window, which reads like a planned shift.
    // Every shift in the window was loaded, so "no shift resolved" is the
    // complete answer here, including a card naming an assignment since deleted.
    const noShift = !!tc && !shift;
    // ATTENTION keeps the STRICTER test (timecardHasNoShift): it only asserts
    // genuinely unscheduled work — a card that names no shift AND matches none —
    // so the reviewer's amber flag never fires on a row this loader simply could
    // not resolve. Deliberately not merged with the display flag above.
    const attentionNoShift = tc ? timecardHasNoShift(tc, shift) : false;
    // The card's shift belongs to somebody ELSE. Exactly the 7/31 case: the row
    // must still read as this caregiver's day, and must SAY whose shift it was.
    const scheduledForId = (tc && shift && shift.staff_id && shift.staff_id !== tc.staff_id) ? shift.staff_id : null;
    const boardCheck = boardCheckFor(tc, boardIndex, boardNames);
    return {
      // Stable React key. A card row and a shift row can never collide, and an
      // orphan card (no shift at all) still gets one.
      rowKey: tc ? `tc:${tc.id}` : `sa:${shift.id}`,
      // The SCHEDULE row's id, or null when there is none. Never a timecard id:
      // this is what timecardReject issues a correction link against, so putting
      // anything else here would aim a link at a shift that does not exist.
      assignmentId: shift?.id || null,
      staffId,
      facilityId,
      workDate: (tc ? tc.work_date : shift?.service_date) || null,
      caregiverName: staffId ? (staffById[staffId]?.name || '(unknown)') : '(unassigned)',
      caregiverEmail: staffId ? (staffById[staffId]?.email || null) : null,
      homeName: fac.display_name || '(home)',
      // The office names homes by number. Carried on the row so the label,
      // the grouping and the numeric sort all read the same fact — see homeLabel.
      homeNumber: fac.home_number ?? null,
      llcName,
      llcId: fac.llc_id || null,
      docNoun: docNounById[fac.llc_id] || null,
      senderAddress: senderAddressById[fac.llc_id] || null,
      breakCount: fac.break_count || 0,
      scheduledStart: shift?.shift_start || null,
      scheduledEnd: shift?.shift_end || null,
      // No schedule row behind this card — the Scheduled column says so instead
      // of rendering a blank span nobody can interpret.
      noShift,
      // Present ONLY when the shift is held by a different caregiver; the name is
      // resolved here so the screen never has to print a uuid.
      scheduledForName: scheduledForId ? (staffById[scheduledForId]?.name || '(unknown)') : null,
      // The RECORDED shift state, read straight off schedule_assignment — never
      // inferred. `cancelledNote` is schedule_assignment.note, which records who
      // closed the shift and why; it is the entire answer to a caregiver asking
      // "why is this off my list", so the row carries it rather than making
      // someone open the schedule to find out.
      shiftStatus: shift?.status || null,
      cancelled: isCancelledShift(shift),
      cancelledNote: isCancelledShift(shift) ? (shift.note || null) : null,
      tc: tc || null,
      link,
      // Unknown, not "Not sent": a card with no shift never had a link row to
      // look up, and linkState(null) would assert a send that was never due.
      linkState: shift ? linkState(link) : null,
      statusKey: status.key,
      statusLabel: status.label,
      attention: withBoardFlag(computeAttention(tc, shift, { noShift: attentionNoShift }), boardCheck),
      // The approval guard, surfaced BEFORE the reviewer clicks. `blocked` is
      // what disables Approve and drops the row out of the bulk selection;
      // `message` is the same sentence the database raises if anything gets
      // past the screen. Never set on a card that is already approved or paid.
      boardCheck,
      signatureName: tc?.signature_name || null,
      signedAt: tc?.signed_at || null,
      source: tc ? tc.entry_source : null,
      // 'assignment' = the card names this shift; 'work_date' = matched by
      // (staff, facility, date) because the card carries no link; null = no shift
      // at all. Drives the "unlinked" marker in the Source column — never a write.
      tcMatch: tc ? (tc.schedule_assignment_id && shift && shift.id === tc.schedule_assignment_id ? 'assignment' : (shift ? 'work_date' : null)) : null,
    };
  };

  // PASS 1 — the timecards themselves. Every card in the window gets a row under
  // its OWN caregiver, whether or not the schedule agrees it should exist.
  const cardRows = (timecards || []).map(tc => buildRow(tc, assignmentForTimecard(tc, { byId: asgById, byKey: asgByKey })));

  // PASS 2 — expected shifts nobody has submitted against: the chase list.
  const missingRows = (shifts || [])
    .filter(s => !(pairs.get(s.id) || {}).tc)
    .map(shift => buildRow(null, shift));

  // Date order, then name. The page applies its own sort (priority order by
  // default, or the column the user picked), so this only has to be stable and
  // sensible — it stops row order from depending on which pass produced a row.
  const rows = [...cardRows, ...missingRows].sort((a, b) => {
    if (a.workDate !== b.workDate) return String(a.workDate) < String(b.workDate) ? -1 : 1;
    return String(a.caregiverName).localeCompare(String(b.caregiverName));
  });

  // Outstanding-work counts exclude the phantom — a cancelled shift with no
  // timecard, which is not work anyone owes. Everything else is untouched, so
  // the arithmetic still closes exactly: expected = submitted + owed.
  //
  // `cancelledPhantom` is surfaced so the screen can SAY why the tiles moved.
  // A count that silently drops by eight reads as data loss; a count that drops
  // by eight and says "8 cancelled shifts are not counted here" reads as an
  // answer.
  //
  // `owed` REPLACES the old `missing`. It is deliberately not split into past
  // due / in progress / not due yet here: that split moves with the clock (a
  // shift becomes past due at 06:59 tomorrow with no refetch), so it is derived
  // on the screen from a ticking `now` via countDueStates. Keeping it out of the
  // cached payload is what stops the tiles and the tabs disagreeing about a
  // shift that ended while the page sat open.
  //
  // The arithmetic still closes exactly — expected = submitted + owed — but note
  // what "expected" now counts: every day accounted for, which INCLUDES a
  // timecard for a day nobody scheduled. That is the honest number. A worked day
  // that no shift predicted is still a day someone has to pay for, and leaving it
  // out of the total is precisely how it stayed invisible.
  const outstanding = rows.filter(r => !isPhantomOutstanding(r));
  const submitted = outstanding.filter(r => r.tc).length;
  const needsAttention = outstanding.filter(r => r.attention).length;
  const summary = {
    expected: outstanding.length,
    submitted,
    owed: outstanding.length - submitted,
    needsAttention,
    cancelled: rows.filter(r => r.cancelled).length,
    cancelledPhantom: rows.filter(r => isPhantomOutstanding(r)).length,
    // Timecards with no schedule row behind them at all. Surfaced so the screen
    // can SAY that days it is showing were never scheduled, rather than leaving
    // the reader to notice.
    unscheduledCards: rows.filter(r => r.tc && r.noShift).length,
  };
  return { rows, summary };
}

// One caregiver's own timecards, newest first, shaped EXACTLY like loadPeriod's
// rows so the staff profile's Timesheet History can render them and open the
// shared TimecardDetailModal without a second viewer. Unlike loadPeriod (which
// starts from expected shifts), this starts from the caregiver's actual
// timecards, then joins each to its facility (home name + break count), its LLC
// sender (label), and the matching schedule_assignment (scheduled span) on
// (facility_id, work_date) for the scheduled-time reference the viewer needs.
export async function loadStaffTimecards(staffId, limit = 100) {
  if (!staffId) return { rows: [], total: 0 };
  const timecards = await filterAll("Timecard", { staff_id: staffId }, '-work_date') || [];
  if (timecards.length === 0) return { rows: [], total: 0 };

  const dates = timecards.map(t => t.work_date).filter(Boolean);
  const minDate = dates.reduce((a, b) => (a < b ? a : b), dates[0]);
  const maxDate = dates.reduce((a, b) => (a > b ? a : b), dates[0]);

  const [facilities, llcSenders, staffRow, assignments] = await Promise.all([
    listAll("Facility", 'display_name'),
    base44.entities.LlcSender.list('llc_id', 500),
    base44.entities.Staff.filter({ id: staffId }).then(r => r[0] || null),
    filterAll("ScheduleAssignment", { staff_id: staffId, service_date: { $gte: minDate, $lte: maxDate } }, 'service_date'),
  ]);

  const facById = {};
  (facilities || []).forEach(f => { facById[f.id] = f; });
  const llcNameById = {};
  (llcSenders || []).forEach(l => { if (l.llc_id && l.display_name) llcNameById[l.llc_id] = l.display_name; });
  const docNounById = docNounMap(llcSenders);
  const senderAddressById = senderAddressMap(llcSenders);
  const caregiverName =
    `${staffRow?.first_name || ''} ${staffRow?.last_name || ''}`.trim() || staffRow?.email || '(unknown)';

  // Scheduled span lookup. Both directions are needed: a card that names its
  // shift resolves by id (correct even when the shift was covered for someone
  // else), everything else falls back to the triple. Assignments here are
  // already filtered to this caregiver, so the triple reduces to facility|date.
  const asgById = {};
  const asgByKey = {};
  (assignments || []).forEach(a => {
    if (a.id) asgById[a.id] = a;
    const k = timecardKey(a.staff_id, a.facility_id, a.service_date);
    if (!asgByKey[k]) asgByKey[k] = a;
  });

  // Timecards already arrived work_date-descending; keep that as newest-first.
  const rows = timecards.map(tc => {
    const fac = facById[tc.facility_id] || {};
    const llcName = llcNameById[fac.llc_id] || null;
    const status = deriveStatus(tc);
    const breakCount = fac.break_count || 0;
    const asg = assignmentForTimecard(tc, { byId: asgById, byKey: asgByKey });
    const noShift = timecardHasNoShift(tc, asg);
    return {
      assignmentId: asg?.id || tc.id,
      staffId,
      facilityId: tc.facility_id || null,
      workDate: tc.work_date,
      caregiverName,
      caregiverEmail: (staffRow?.contact_email || '').trim() || null,
      homeName: fac.display_name || '(home)',
      homeNumber: fac.home_number ?? null,  // see homeLabel — the office names homes by number
      llcName,
      llcId: fac.llc_id || null,
      docNoun: docNounById[fac.llc_id] || null,
      senderAddress: senderAddressById[fac.llc_id] || null,
      breakCount,
      scheduledStart: asg?.shift_start || null,
      scheduledEnd: asg?.shift_end || null,
      // Same meaning as on a loadPeriod row: the schedule has nothing behind this
      // card, so the viewer says "Not scheduled" rather than showing a bare span.
      noShift,
      tc,
      // This loader starts from timecards and never queries timesheet_link, so
      // the link state is UNKNOWN here — deliberately null, never linkState(null),
      // which would assert a false "Not sent".
      link: null,
      linkState: null,
      statusKey: status.key,
      statusLabel: status.label,
      attention: computeAttention(tc, asg, { noShift }),
      signatureName: tc?.signature_name || null,
      signedAt: tc?.signed_at || null,
      source: tc ? tc.entry_source : null,
      tcMatch: tc.schedule_assignment_id ? 'assignment' : (asg ? 'work_date' : null),
    };
  });

  return { rows: rows.slice(0, limit), total: rows.length };
}

// ── pending-approval queue (Timecard Approval page) ─────────────────────────
// A caregiver-signed card carries status='pending' (there is NO 'submitted'
// status in this DB — the legacy query matched nothing, which is why signed
// cards read as "0 Pending"). 'submitted' is kept defensively for any legacy row.
export const PENDING_APPROVAL_STATUSES = ['pending', 'submitted'];

// A card the reviewer sent back. Written by lib/timecardReject (status='rejected'
// + rejection_note / rejected_by / rejected_at) and cleared back to 'pending' by
// the caregiver portal's compare-and-swap when they resubmit a correction.
export const REJECTED_APPROVAL_STATUSES = ['rejected'];

// Every status the approval queue can load. Used when the reviewer asks for
// "All" — never the default, which stays the pending set alone.
export const ALL_APPROVAL_STATUSES = [...PENDING_APPROVAL_STATUSES, ...REJECTED_APPROVAL_STATUSES];

// The rejection carried by ONE timecard, and whether it is still outstanding.
//
// status IS NOT the whole story. supabase/functions/timesheet-portal deliberately
// leaves rejection_note / rejected_by / rejected_at on the row when a caregiver
// resubmits ("so the rejection survives on the row as history"), and a card can
// also be put back to 'pending' by the office without the caregiver ever acting.
// Production today holds ZERO rows at status='rejected' while four cards
// (Timoci/Sera Nakalevu, Manoa Namusudroko, work dates Jul 26–28) sit at
// 'pending' carrying a rejection nobody answered — reading status alone hides
// exactly the cards a reviewer is hunting for.
//
// So `outstanding` is the real question — "was this sent back and NOT corrected
// since?" — answered by comparing the caregiver's signature to the rejection:
//   • status='rejected'                → outstanding, full stop.
//   • rejected_at, signed_at not later → outstanding (never resubmitted).
//   • rejected_at, signed_at IS later  → history only (corrected and resubmitted).
export function rejectionInfo(tc) {
  const at = tc?.rejected_at || null;
  const isRejectedStatus = tc?.status === 'rejected';
  if (!at && !isRejectedStatus) {
    return { wasRejected: false, outstanding: false, at: null, note: null, by: null };
  }
  // toDate handles the Postgres text form and the ±HH offset these columns come
  // back with — comparing the raw strings would misorder them.
  const signed = toDate(tc?.signed_at);
  const rejected = toDate(at);
  const resubmitted = !!(signed && rejected && signed.getTime() > rejected.getTime());
  return {
    wasRejected: true,
    outstanding: isRejectedStatus || !resubmitted,
    at,
    note: tc?.rejection_note || null,
    by: tc?.rejected_by || null,
  };
}

// The note fields a reviewer must read before approving. Free-text COMMENTS
// (caregiver_note / dispute_note / self_report_reason) drive the amber "Note"
// badge. sleep_disclosure_reason is a COMPLIANCE disclosure, surfaced on its own
// distinct badge — never lumped in with the comment notes. `hasFlag` is the OR
// used to float a flagged card to the top of the pending queue.
export function noteFlags(tc) {
  if (!tc) return { hasNote: false, hasSleep: false, hasFlag: false };
  const hasNote = !!(tc.caregiver_note || tc.dispute_note || tc.self_report_reason);
  const hasSleep = !!tc.sleep_disclosure_reason;
  return { hasNote, hasSleep, hasFlag: hasNote || hasSleep };
}

// Every timecard awaiting approval across EVERY open pay period (never just the
// one being viewed). Rows are shaped EXACTLY like loadPeriod's, so the shared
// TimesheetDrawer / TimecardDetailModal / reject flow render them unchanged: each
// card is joined to its schedule_assignment (scheduled span + computed attention),
// tagged with the pay period its work_date falls in (period + periodKind), and
// carries note flags. Sort order: overdue stragglers from a PREVIOUS (closed)
// period weigh highest, then note/sleep-flagged cards, then newest work_date.
//
// `facilityIds` scopes the queue to a home-scoped reviewer's own homes (Home
// Director / Team Lead — see lib/timecardApprovalAccess.js). It is applied to the
// QUERY, so another home's card never reaches the browser at all; pass null (the
// default) for the all-homes tier. An EMPTY array means "no homes assigned" and
// short-circuits to no rows — never to every row.
//
// `statuses` widens WHICH cards load. It defaults to the pending set, so every
// existing caller keeps issuing the exact query it always did; the approval
// page's Status filter passes ALL_APPROVAL_STATUSES to also pull rows the
// reviewer sent back (there is no other screen from which a rejected card can be
// re-rejected to re-issue a correction link). Note that a rejection is visible
// on a PENDING row too — see rejectionInfo() — so the reviewer's "Rejected" view
// is a filter over the loaded rows, not this status list alone.
export async function loadPendingApprovals({ facilityIds = null, statuses = PENDING_APPROVAL_STATUSES } = {}) {
  const scoped = Array.isArray(facilityIds);
  if (scoped && facilityIds.length === 0) return [];

  const wanted = Array.isArray(statuses) && statuses.length ? statuses : PENDING_APPROVAL_STATUSES;
  const timecardQuery = { status: { $in: wanted } };
  if (scoped) timecardQuery.facility_id = { $in: facilityIds };

  const [timecards, facilities, staff, llcSenders, payPeriods] = await Promise.all([
    filterAll("Timecard", timecardQuery, '-work_date'),
    listAll("Facility", 'display_name'),
    listAll("Staff", 'first_name'),
    base44.entities.LlcSender.list('llc_id', 500),
    getPayPeriods(),
  ]);

  const list = timecards || [];
  const facById = {};
  (facilities || []).forEach(f => { facById[f.id] = f; });
  const staffById = {};
  (staff || []).forEach(s => {
    staffById[s.id] = {
      name: `${s.first_name || ''} ${s.last_name || ''}`.trim() || s.email || '(unknown)',
      email: (s.contact_email || '').trim() || null,
    };
  });
  const llcNameById = {};
  (llcSenders || []).forEach(l => { if (l.llc_id && l.display_name) llcNameById[l.llc_id] = l.display_name; });
  const docNounById = docNounMap(llcSenders);
  const senderAddressById = senderAddressMap(llcSenders);

  // Scheduled span + attention need each card's schedule_assignment. Fetch the
  // assignments covering the pending set's date range and resolve exactly as
  // loadPeriod does: the card's own schedule_assignment_id first, then the
  // staff_id | facility_id | service_date triple.
  //
  // A HOME-SCOPED REVIEWER NEEDS ONE EXTRA QUERY. The fetch above narrows to
  // this reviewer's own facilities, which is right for spans and attention but
  // leaves the board-guard question unanswerable: with only their homes loaded,
  // a caregiver the board has at a home outside their scope is
  // indistinguishable from one the board has nowhere, and the on-screen warning
  // would assert "no shift at any home" without knowing it. So when the fetch
  // IS scoped, a second, narrow query pulls the loaded cards' OWN caregivers
  // across every home — a handful of people over a two-week window. The
  // all-homes tier already has every assignment in the range and issues exactly
  // the one query it always did.
  //
  // This widens nothing about which TIMECARDS load; that scoping is untouched
  // above, and the only fact it adds to the screen is the name of the home the
  // reviewer's own caregiver is on the board at.
  const dates = list.map(t => t.work_date).filter(Boolean);
  const staffIds = Array.from(new Set(list.map(t => t.staff_id).filter(Boolean)));
  const asgById = {};
  const asgByKey = {};
  let assignments = [];
  if (dates.length) {
    const minDate = dates.reduce((a, b) => (a < b ? a : b), dates[0]);
    const maxDate = dates.reduce((a, b) => (a > b ? a : b), dates[0]);
    const range = { $gte: minDate, $lte: maxDate };
    const assignmentQuery = { service_date: range };
    if (scoped) assignmentQuery.facility_id = { $in: facilityIds };
    const fetched = await Promise.all([
      filterAll("ScheduleAssignment", assignmentQuery, 'service_date'),
      scoped && staffIds.length
        ? filterAll("ScheduleAssignment", { service_date: range, staff_id: { $in: staffIds } }, 'service_date')
        : Promise.resolve([]),
    ]);
    const seen = new Set();
    assignments = fetched.flatMap(x => x || []).filter(a => {
      if (!a?.id || seen.has(a.id)) return false;
      seen.add(a.id);
      return true;
    });
    assignments.forEach(a => {
      if (a.id) asgById[a.id] = a;
      const k = timecardKey(a.staff_id, a.facility_id, a.service_date);
      if (!asgByKey[k]) asgByKey[k] = a;
    });
  }

  // The approval guard, same index and same wording as /timesheets — see
  // lib/timecardBoardGuard.js. Every row this queue holds is a card that can
  // still move into 'approved', so this is exactly the screen that must say so
  // before the reviewer clicks.
  const boardIndex = buildBoardIndex(assignments);
  const boardNames = {
    staffName: (id) => staffById[id]?.name || null,
    homeName: (id) => boardHomeName(facById[id]),
  };

  const periods = (payPeriods || []).slice().sort((a, b) => String(a.period_start).localeCompare(String(b.period_start)));
  const periodFor = (workDate) => periods.find(p => p.period_start <= workDate && p.period_end >= workDate) || null;
  const today = todayLA();

  // Who rejected each sent-back card. `rejected_by` is a user_profile id, and a
  // bare uuid on a card tells a reviewer nothing. Fetched ONLY when some loaded
  // card actually carries one, so the ordinary all-pending load issues not a
  // single extra query, and best-effort — a lookup failure falls back to the id.
  const reviewerNameById = {};
  const reviewerIds = Array.from(new Set(list.map(t => t.rejected_by).filter(Boolean)));
  if (reviewerIds.length) {
    try {
      const profiles = await base44.entities.User.filter({ id: { $in: reviewerIds } }, 'last_name', 500) || [];
      profiles.forEach(p => {
        const name = (p.display_name || `${p.first_name || ''} ${p.last_name || ''}`.trim() || p.email || '').trim();
        if (p.id && name) reviewerNameById[p.id] = name;
      });
    } catch (e) {
      console.warn('[loadPendingApprovals] reviewer name lookup failed', e);
    }
  }

  const rows = list.map(tc => {
    const fac = facById[tc.facility_id] || {};
    const asg = assignmentForTimecard(tc, { byId: asgById, byKey: asgByKey });
    const noShift = timecardHasNoShift(tc, asg);
    const status = deriveStatus(tc);
    const period = periodFor(tc.work_date);
    const periodKind = period ? classifyPeriod(period) : (tc.work_date && tc.work_date < today ? 'previous' : null);
    const flags = noteFlags(tc);
    const rej = rejectionInfo(tc);
    const boardCheck = boardCheckFor(tc, boardIndex, boardNames);
    return {
      // `id` is the TIMECARD id — the approve/reject/PDF actions all key off it.
      id: tc.id,
      assignmentId: asg?.id || tc.id,
      staffId: tc.staff_id || null,
      facilityId: tc.facility_id || null,
      workDate: tc.work_date,
      caregiverName: tc.staff_id ? (staffById[tc.staff_id]?.name || '(unknown)') : '(unassigned)',
      caregiverEmail: tc.staff_id ? (staffById[tc.staff_id]?.email || null) : null,
      homeName: fac.display_name || '(home)',
      homeNumber: fac.home_number ?? null,  // see homeLabel — the office names homes by number
      llcName: llcNameById[fac.llc_id] || null,
      llcId: fac.llc_id || null,
      docNoun: docNounById[fac.llc_id] || null,
      senderAddress: senderAddressById[fac.llc_id] || null,
      breakCount: fac.break_count || 0,
      scheduledStart: asg?.shift_start || tc.scheduled_start || null,
      scheduledEnd: asg?.shift_end || tc.scheduled_end || null,
      noShift,
      tc,
      // Not queried by this loader — unknown, not "Not sent". See loadStaffTimecards.
      link: null,
      linkState: null,
      statusKey: status.key,
      statusLabel: status.label,
      attention: withBoardFlag(computeAttention(tc, asg, { noShift }), boardCheck),
      // The approval guard, surfaced BEFORE the reviewer clicks — see
      // lib/timecardBoardGuard.js and the migration it mirrors.
      boardCheck,
      signatureName: tc.signature_name || null,
      signedAt: tc.signed_at || null,
      source: tc ? tc.entry_source : null,
      tcMatch: tc.schedule_assignment_id ? 'assignment' : (asg ? 'work_date' : null),
      period,
      periodKind,
      hasNote: flags.hasNote,
      hasSleep: flags.hasSleep,
      // Rejection history, carried on the row so the card can render it without
      // reaching back into tc. `rejectionOutstanding` — NOT statusKey — is what
      // the page's Rejected view filters on; see rejectionInfo().
      wasRejected: rej.wasRejected,
      rejectionOutstanding: rej.outstanding,
      rejectedAt: rej.at,
      rejectionNote: rej.note,
      rejectedBy: rej.by,
      rejectedByName: rej.by ? (reviewerNameById[rej.by] || null) : null,
    };
  });

  // Overdue (previous, closed period) weighs highest, then note/sleep-flagged,
  // then newest work_date first.
  const score = (r) => (r.periodKind === 'previous' ? 2 : 0) + ((r.hasNote || r.hasSleep) ? 1 : 0);
  rows.sort((a, b) => {
    const d = score(b) - score(a);
    if (d !== 0) return d;
    return String(b.workDate).localeCompare(String(a.workDate));
  });
  return rows;
}

// ── end-of-period recaps ────────────────────────────────────────────────────
// The recap emails themselves are composed + delivered by the send-period-recaps
// edge function (never rebuilt here); the app only previews, queues, and reads
// back the resulting timesheet_recap rows to show delivery progress.

// Join key for a recap row against a screen row (one recap per staff+llc+period).
export function recapKey(staffId, llcId) {
  return `${staffId || ''}|${llcId || ''}`;
}

// Presentation metadata for a recap row's status. `null`/missing -> "Not sent".
// tone drives the badge colour; never surfaces money or a pay rate.
export function recapStatusMeta(status) {
  switch (status) {
    case 'sent': return { key: 'sent', label: 'Sent', tone: 'ok' };
    case 'queued': return { key: 'queued', label: 'Queued', tone: 'info' };
    case 'failed': return { key: 'failed', label: 'Failed', tone: 'danger' };
    case 'skipped': return { key: 'skipped', label: 'Skipped', tone: 'muted' };
    default: return { key: 'not_sent', label: 'Not sent', tone: 'muted' };
  }
}

// Preview which recaps would send for a period + scope. Never sends. Returns the
// edge function body: { ok, ready_count, ready[], blocked_count, blocked[],
// already_sent_count, already[] }.
export async function previewRecaps({ periodStart, periodEnd, scope }) {
  const { data } = await base44.functions.invoke('sendPeriodRecaps', {
    action: 'preview', period_start: periodStart, period_end: periodEnd, ...scope,
  });
  return data;
}

// Queue the recaps for a period + scope; the cron delivers them staggered.
// Returns the edge function body (note + counts) unchanged.
export async function queueRecaps({ periodStart, periodEnd, scope }) {
  const { data } = await base44.functions.invoke('sendPeriodRecaps', {
    action: 'queue', period_start: periodStart, period_end: periodEnd, ...scope,
  });
  return data;
}

// Read the recap ledger for a period. Returns { rows, byKey } where byKey is
// keyed by recapKey(staff_id, llc_id) for O(1) per-row lookup on the screen.
export async function loadRecapStatus(periodStart, periodEnd) {
  const rows = await filterAll("TimesheetRecap", { period_start: periodStart, period_end: periodEnd }, '-sent_at') || [];
  const byKey = {};
  rows.forEach(r => { byKey[recapKey(r.staff_id, r.llc_id)] = r; });
  return { rows, byKey };
}

// ── timesheet PDF downloads ─────────────────────────────────────────────────
// The PDFs are rendered by the read-only render-timesheet-pdf EDGE function
// (never rebuilt here). Each call returns { ok, path, signed_url } on success or
// { ok:false, error } on failure. The signed_url targets the PRIVATE `timesheets`
// bucket and is valid for 7 days — always open it as-is; NEVER construct a
// storage URL by hand.

// One signed daily timesheet for a single timecard.
export async function renderDailyTimesheetPdf(timecardId) {
  const { data } = await base44.functions.invoke('renderTimesheetPdf', {
    type: 'daily', timecard_id: timecardId,
  });
  return data;
}

// One caregiver's pay-period timesheet at one LLC.
export async function renderPeriodTimesheetPdf({ staffId, llcId, periodStart, periodEnd }) {
  const { data } = await base44.functions.invoke('renderTimesheetPdf', {
    type: 'period', staff_id: staffId, llc_id: llcId,
    period_start: periodStart, period_end: periodEnd,
  });
  return data;
}

// Human-readable text for a render-timesheet-pdf error code. 'no_days_worked'
// means that caregiver has no timecards at that LLC in the period.
export function timesheetPdfErrorText(error) {
  if (error === 'no_days_worked') return 'No timecards at this LLC in this pay period.';
  return error ? String(error) : 'Could not generate the PDF.';
}

// The unique caregiver+LLC pairs in a set of screen rows (for bulk period
// downloads). Deduped by staff_id+llc_id; rows missing either are skipped.
// `hasTimecard` is true when at least one row for the pair carries a submitted
// timecard — i.e. render-timesheet-pdf will actually produce a sheet rather
// than returning `no_days_worked`. Pairs without one should not be sent.
export function caregiverLlcPairs(rows) {
  const seen = new Map();
  (rows || []).forEach(r => {
    if (!r.staffId || !r.llcId) return;
    const key = recapKey(r.staffId, r.llcId);
    let entry = seen.get(key);
    if (!entry) {
      entry = { key, staffId: r.staffId, llcId: r.llcId, name: r.caregiverName, llcName: r.llcName || null, hasTimecard: false };
      seen.set(key, entry);
    }
    if (r.tc) entry.hasTimecard = true;
  });
  return Array.from(seen.values()).sort((a, b) => a.name.localeCompare(b.name));
}

// ── writes (timecard only) ──────────────────────────────────────────────────
export function userDisplayName(user) {
  if (!user) return 'Office';
  const n = `${user.first_name || ''} ${user.last_name || ''}`.trim();
  return n || user.email || user.id || 'Office';
}

// Office enters a timecard on a caregiver's behalf. Pre-filled from the shift;
// times are Pacific wall-clock "HH:MM" strings. Leaves signature_name/signed_at
// NULL — the office did not sign it.
//
// schedule_assignment_id is PASSED THROUGH from the shift row the office clicked
// "Enter" on — never re-derived from (staff, facility, date), which cannot tell
// two shifts on one day apart. A card saved without it is an orphan: real, paid,
// and invisible to every screen that starts from the schedule. When the row
// genuinely has no shift behind it the column stays NULL and the save still goes
// through — someone worked a day nobody scheduled, which is a real situation and
// must not be blocked. The card is flagged "No scheduled shift" instead.
export async function createManualTimecard({ row, reasonCode, reasonNote, times, breaks, user }) {
  const startHHMM = laHHMM(row.scheduledStart);
  const admin_entry_reason = reasonNote ? `${reasonCode}: ${reasonNote}` : reasonCode;
  const payload = {
    work_date: row.workDate,
    staff_id: row.staffId,
    facility_id: row.facilityId,
    schedule_assignment_id: row.assignmentId || null,
    scheduled_start: row.scheduledStart,
    scheduled_end: row.scheduledEnd,
    clock_in: anchorWall(row.workDate, times.clock_in, null),
    clock_out: anchorWall(row.workDate, times.clock_out, startHHMM),
    entry_source: 'admin_manual',
    admin_entry_reason,
    entered_by: user?.id || null,
    entered_by_llc_name: row.llcName || null,
    status: 'pending',
    signature_name: null,
    signed_at: null,
  };
  // Write only fully-populated break pairs. A row with just one side filled is a
  // data-entry slip, not a break — drop it rather than persist a half break
  // (break_out set with a NULL break_in, or vice-versa). Blank rows save as NULL.
  //
  // The break columns are Postgres `time` (no date, no zone), NOT timestamptz
  // like clock_in/clock_out above, so they take a bare "HH:MM:SS" via
  // toTimeOnly — never the anchorWall timestamp, which Postgres rejects with
  // "invalid input syntax for type time".
  BREAK_COLS.forEach(([outCol, inCol], i) => {
    const b = breaks && breaks[i];
    const out = toTimeOnly(b?.out);
    const back = toTimeOnly(b?.in);
    const full = Boolean(out && back);
    payload[outCol] = full ? out : null;
    payload[inCol] = full ? back : null;
  });
  try {
    return await base44.entities.Timecard.create(payload);
  } catch (err) {
    // UNIQUE (staff_id, facility_id, work_date) — one card per caregiver, per
    // home, per day. The office hits this when a card already exists for the day
    // (often the caregiver submitted one in the meantime). Say that, rather than
    // surfacing the raw constraint name in a toast.
    if (isDuplicateTimecardError(err)) {
      throw new Error(
        'A timecard already exists for this caregiver at this home on this date. Open the existing card and edit it instead of entering a second one.',
      );
    }
    throw err;
  }
}

// Postgres 23505 on the (staff_id, facility_id, work_date) unique index, however
// PostgREST/supabase-js happens to surface it.
export function isDuplicateTimecardError(err) {
  if (!err) return false;
  if (err.code === '23505') return true;
  const text = `${err.message || ''} ${err.details || ''}`;
  return /duplicate key value/i.test(text) || /timecard_staff_id_facility_id_work_date_key/i.test(text);
}

// Approve / reject a submitted card. Stamps approved_by + approved_at.
export async function setTimecardStatus(id, status, user) {
  return base44.entities.Timecard.update(id, {
    status,
    approved_by: user?.id || null,
    approved_at: new Date().toISOString(),
  });
}
export async function bulkSetStatus(ids, status, user) {
  const approved_at = new Date().toISOString();
  const approved_by = user?.id || null;
  return Promise.all((ids || []).map(id => base44.entities.Timecard.update(id, { status, approved_by, approved_at })));
}

// ── Double shift (2× daily rate for one work_date) ──────────────────────────
// Once a caregiver has already been paid for a card, its pay must never move.
// A card is pay-locked when it is attached to a disbursement batch, already
// marked paid, OR its pay period is locked/finalized. The double-shift control
// is disabled in that state, and this predicate is ALSO enforced inside
// setDoubleShift so a stale UI can never slip a change past the lock.
// NOTE: this is deliberately NOT `timecard.is_locked` — that flag is set on
// signed/office-edited cards that are still fully approvable (the Edit modal
// keeps is_locked=true while editing), so it is not a pay-settlement lock.
export function isTimecardPayLocked(tc, period) {
  if (!tc) return true;
  if (tc.disbursement_batch_id) return true;
  if (tc.status === 'paid') return true;
  if (period && (period.status === 'locked' || period.status === 'finalized')) return true;
  return false;
}

// Approve (on=true) or revert (on=false) a double shift on ONE timecard.
//   on=true  → pay_days=2.0, double_shift=true, reason + approver + timestamp.
//   on=false → pay_days=1.0, double_shift=false, reason/approver/timestamp cleared.
// A reason is REQUIRED to approve. Refuses outright on a pay-locked card.
export async function setDoubleShift(tc, { on, reason }, user, period = null) {
  if (!tc?.id) throw new Error('Missing timecard.');
  if (isTimecardPayLocked(tc, period)) {
    throw new Error('This timecard is locked or already on a disbursement batch — its pay can no longer be changed.');
  }
  if (on) {
    const r = (reason || '').trim();
    if (!r) throw new Error('A reason is required to approve a double shift.');
    return base44.entities.Timecard.update(tc.id, {
      pay_days: 2.0,
      double_shift: true,
      double_shift_reason: r,
      double_shift_approved_by: user?.id || null,
      double_shift_approved_at: new Date().toISOString(),
    });
  }
  return base44.entities.Timecard.update(tc.id, {
    pay_days: 1.0,
    double_shift: false,
    double_shift_reason: null,
    double_shift_approved_by: null,
    double_shift_approved_at: null,
  });
}

function auditValue(field, v) {
  if (v == null || v === '') return '∅';
  if (/^(clock_|scheduled_|break\d_|expected_arrival|signed_at)/.test(field)) return fmtTime(v) || String(v);
  return String(v);
}

// Edit a (possibly signed) timecard WITHOUT overwriting the signature. Appends a
// timestamped audit line per changed field to `notes`, keeps is_locked true.
// `changes` is a map of column -> new value (already ISO for time columns).
export async function updateTimecardWithAudit(tc, changes, user) {
  const changed = {};
  Object.entries(changes || {}).forEach(([field, val]) => {
    const before = tc[field] ?? null;
    const after = val ?? null;
    if (String(before) !== String(after)) changed[field] = val;
  });
  if (!Object.keys(changed).length) return tc; // nothing actually changed
  const stamp = fmtDateTime(new Date().toISOString());
  const who = userDisplayName(user);
  const lines = Object.entries(changed).map(([field, val]) =>
    `[${stamp} PT] ${who} changed ${field} from ${auditValue(field, tc[field])} to ${auditValue(field, val)}`
  );
  const notes = [tc.notes, ...lines].filter(Boolean).join('\n');
  return base44.entities.Timecard.update(tc.id, { ...changed, notes, is_locked: true });
}

// ── CSV export ──────────────────────────────────────────────────────────────
function csvCell(v) {
  const s = v == null ? '' : String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
// The Link columns carry the SAME facts as the on-screen Link cell so the
// "did she get it?" question can be answered off a spreadsheet. The token and
// the /t/{token} portal URL are NEVER exported — that token is the caregiver's
// entire authentication, and a spreadsheet travels further than a screen does.
//
// `now` is passed in by the screen so the export is stamped with the SAME
// instant the tiles and the tabs were counted at — a CSV pulled at 06:58 and a
// screen read at 07:00 must not disagree about which shifts had ended.
export function rowsToCsv(rows, { now = Date.now() } = {}) {
  const header = [
    'Caregiver', 'Home #', 'Home', 'LLC', 'Date',
    'Scheduled start', 'Scheduled end', 'Schedule', 'Actual start', 'Actual end',
    'Break 1 out', 'Break 1 in', 'Break 2 out', 'Break 2 in', 'Break 3 out', 'Break 3 in',
    'Status', 'Due state', 'Shift cancelled', 'Cancellation note',
    'Link', 'Link sent', 'Link opened', 'Link expires', 'Reminders sent', 'Link reissued',
    'Re-sent', 'Times emailed',
    'Sent from', 'Called (as caregiver sees it)',
    'Signature name', 'Signed at', 'Source', 'Pay days', 'Double shift', 'Double shift reason',
  ];
  const lines = [header.map(csvCell).join(',')];
  rows.forEach(r => {
    const tc = r.tc || {};
    // Status is EXACTLY what the screen's badge says, via the shared rowState:
    // a cancelled shift with no timecard exports "Cancelled — no timesheet owed"
    // and a shift that has not happened yet exports "Not due yet", never
    // "Not submitted". Anyone tallying this column off the spreadsheet has to
    // land on the same Past due figure the screen shows, or the CSV re-creates
    // the exact phantom the screen just stopped reporting.
    const statusLabel = rowState(r, now).label;
    // The due state on its OWN column, filled for every non-cancelled row
    // whether or not a timesheet exists, so the office can sort, filter and
    // pivot on "which of these had actually happened" without re-deriving it.
    const dueLabel = r.cancelled ? '' : dueStateMeta(shiftDueState(r, now)).label;
    // Fall back to deriving from r.link so a row shaped by any loader exports
    // consistently; a row with no link data at all exports blank Link cells
    // rather than a false "Not sent".
    const ls = r.linkState !== undefined ? r.linkState : linkState(r.link);
    lines.push([
      // Home carries the number the way the screen shows it ("#12 Golden
      // Heritage Senior Care III"); Home # repeats it bare so a spreadsheet
      // can sort and filter on it numerically.
      r.caregiverName, homeNumberOf(r) || '', homeLabel(r), r.llcName || '', fmtDate(r.workDate),
      fmtTime(r.scheduledStart), fmtTime(r.scheduledEnd),
      // Whether the schedule accounts for this row at all. Blank on an ordinary
      // row; anyone tallying the spreadsheet has to be able to see the days that
      // were worked without a shift, and whose shift a card was submitted against.
      r.noShift ? 'Not scheduled' : (r.scheduledForName ? `Shift scheduled to ${r.scheduledForName}` : ''),
      fmtTime(tc.clock_in), fmtTime(tc.clock_out),
      fmtTime(tc.break1_out), fmtTime(tc.break1_in), fmtTime(tc.break2_out), fmtTime(tc.break2_in), fmtTime(tc.break3_out), fmtTime(tc.break3_in),
      statusLabel,
      dueLabel,
      r.cancelled ? 'YES' : '',
      r.cancelledNote || '',
      ls ? ls.label : '',
      ls ? fmtDayTime(ls.sentAt) : '',
      ls && ls.key === 'opened' ? fmtDayTime(ls.at) : '',
      ls ? fmtDayTime(ls.validUntil) : '',
      ls ? String(ls.reminders) : '',
      ls && ls.reissued ? 'YES' : '',
      // The re-send the screen shows as a second line, so a spreadsheet tally
      // sees it too: when it was last emailed again, and how many times in all.
      ls && ls.resent ? fmtDayTime(ls.resentAt) : '',
      ls ? String(ls.emailCount) : '',
      r.senderAddress || '',
      r.docNoun || '',
      r.signatureName || '', fmtDateTime(r.signedAt),
      r.source === 'admin_manual' ? 'Entered by office' : (r.source === 'caregiver_self' ? 'Caregiver' : ''),
      tc.double_shift ? '2.0' : (tc.id ? '1.0' : ''),
      tc.double_shift ? 'YES' : '',
      tc.double_shift ? (tc.double_shift_reason || '') : '',
    ].map(csvCell).join(','));
  });
  return lines.join('\n');
}
export function downloadCsv(filename, csv) {
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}
