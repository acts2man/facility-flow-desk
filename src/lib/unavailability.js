// ============================================================================
// Caregiver unavailability — the SINGLE source of truth for this feature's
// vocabulary, its storage mapping, and the notice-period rule.
//
// WHY THIS MODULE EXISTS
// ----------------------
// Caregivers here are 1099 contractors. They do not REQUEST leave and nobody
// APPROVES it: they give NOTICE of days they are not available, and the office
// acknowledges it and staffs around it. Every caregiver-facing and staff-facing
// string in this feature is therefore "unavailability" vocabulary, never
// "time off" / "PTO" / "vacation" / "approve" / "deny" — that wording is an
// employer-employee signal under California's ABC test, the same reason
// "timesheet" was removed from caregiver-facing copy.
//
// STORAGE vs DISPLAY — READ THIS BEFORE CHANGING A VALUE
// -----------------------------------------------------
// The rows still live in public.time_off (the table name is NOT renamed — a
// rename is not additive and nothing user-facing reads it). Two live CHECK
// constraints on that table bound what may be STORED, and this change adds no
// migration, so the new vocabulary is a DISPLAY layer over the legal codes:
//
//   time_off_status_chk : status IN ('requested','approved','denied','cancelled')
//   chk_scope           : scope  IN ('today','week','range','indefinite','permanent')
//
// Consequences, both of which are why nothing has ever reached the queue:
//
//   1. `status` cannot hold 'pending' / 'submitted' / 'acknowledged' /
//      'conflict'. The caregiver-portal insert shipped in PR #542 wrote
//      status='pending' and was rejected by the constraint on every attempt.
//      Mapping used here:
//          Submitted     → 'requested'
//          Acknowledged  → 'approved'
//          Conflict      → 'denied'
//      Office-authored scheduler "mark off" rows default to 'approved', i.e.
//      already Acknowledged — which is exactly right, because the office
//      writing the block IS the acknowledgement, and it is what makes the
//      schedule guard fire for those dates with no backfill.
//
//   2. `scope` is a DURATION column ('today' / 'range' / …), NOT a leave
//      category. The category list PR #542 wrote into it
//      ('vacation','sick','bereavement','jury_duty','unpaid') was rejected by
//      chk_scope on every attempt — and those are leave categories, i.e. the
//      exact employment vocabulary this change removes. The caregiver's reason
//      is therefore stored in `reason` (free text, unconstrained) and `scope`
//      carries the legal duration the dates describe. The queue renders
//      `reason` as the reason, which is what it was always showing.
//
// If a migration ever widens those constraints, change STATUS / SCOPE below and
// nothing else — every read, write, filter and label in the feature routes
// through this module.
// ============================================================================

// ── Status ──────────────────────────────────────────────────────────────────
// Keys are the vocabulary; values are the codes stored in time_off.status.
export const STATUS = {
  SUBMITTED: 'requested',
  ACKNOWLEDGED: 'approved',
  CONFLICT: 'denied',
  WITHDRAWN: 'cancelled',
};

// Stored code → the word the office and the caregiver both see.
export const STATUS_LABEL = {
  [STATUS.SUBMITTED]: 'Submitted',
  [STATUS.ACKNOWLEDGED]: 'Acknowledged',
  [STATUS.CONFLICT]: 'Conflict',
  [STATUS.WITHDRAWN]: 'Withdrawn',
};

// The three tabs of the CRM queue, in order.
export const QUEUE_TABS = [
  { key: 'submitted', status: STATUS.SUBMITTED, label: 'Submitted' },
  { key: 'acknowledged', status: STATUS.ACKNOWLEDGED, label: 'Acknowledged' },
  { key: 'conflict', status: STATUS.CONFLICT, label: 'Conflict' },
];

// ── Reason (the caregiver's own words for why) ──────────────────────────────
// Stored in time_off.reason. Replaces the leave categories
// (vacation / sick / bereavement / jury_duty / unpaid) that PR #542 proposed:
// those name an employment benefit, which is precisely the classification
// signal being removed. None of these five imply an entitlement.
export const REASONS = [
  { value: 'not_available', label: 'Not available' },
  { value: 'committed_elsewhere', label: 'Already committed elsewhere' },
  { value: 'personal', label: 'Personal' },
  { value: 'medical', label: 'Medical' },
  { value: 'other', label: 'Other' },
];

export const REASON_VALUES = REASONS.map((r) => r.value);

/**
 * Display label for a stored reason.
 *
 * `reason` holds two shapes, both legitimate:
 *   • a machine value from the caregiver portal   → 'committed_elsewhere'
 *   • a human label from the scheduler v7 drawer  → 'No-show'
 * A known machine value maps to its label; a snake_case one is humanised; and
 * anything that already reads as a label is passed through UNTOUCHED (blanket
 * title-casing would turn "No-show" into "No-Show").
 */
export function reasonLabel(value) {
  if (!value) return null;
  const hit = REASONS.find((r) => r.value === value);
  if (hit) return hit.label;
  const raw = String(value);
  if (!/^[a-z0-9]+(_[a-z0-9]+)*$/.test(raw)) return raw; // already a human label
  return raw.replace(/_/g, ' ').replace(/^\w/, (c) => c.toUpperCase());
}

// ── Scope (duration — constrained by chk_scope) ─────────────────────────────
export const SCOPE = {
  SINGLE_DAY: 'today',
  RANGE: 'range',
  INDEFINITE: 'indefinite',
  PERMANENT: 'permanent',
};

/** The legal `scope` for a notice covering [startsOn, endsOn]. */
export function scopeForDates(startsOn, endsOn) {
  if (!endsOn || endsOn === startsOn) return SCOPE.SINGLE_DAY;
  return SCOPE.RANGE;
}

// ── Notice period — EXPECTED, NEVER ENFORCED ────────────────────────────────
// Caregivers are asked for at least 14 days' notice. That is guidance, not a
// gate. A caregiver who cannot work tomorrow must still be able to say so: a
// blocked form means they tell nobody, and controlling WHEN a contractor may
// decline work is a worse classification signal than the expectation itself.
// So: nothing here blocks, auto-rejects, or hides a row. It only makes the
// short-notice ones visible first, because those are the ones that put coverage
// at risk.
export const EXPECTED_NOTICE_DAYS = 14;

/**
 * Whole days between the submission date and the first unavailable date.
 * Both sides are CALENDAR dates in Pacific time (see CLAUDE.md rule 10) — the
 * caller passes `submittedOn` already reduced to a YYYY-MM-DD LA date.
 *
 * Same-day notice is 0. A date already in the past is negative.
 *
 * @param {string} startsOn    'YYYY-MM-DD' — first unavailable day
 * @param {string} submittedOn 'YYYY-MM-DD' — LA calendar date of submission
 * @returns {number|null} whole days, or null if either date is missing/invalid
 */
export function noticeDays(startsOn, submittedOn) {
  const a = parseYmd(submittedOn);
  const b = parseYmd(startsOn);
  if (a === null || b === null) return null;
  return Math.round((b - a) / 86_400_000);
}

/** Parse 'YYYY-MM-DD' to a UTC epoch ms, or null. UTC keeps the diff exact. */
function parseYmd(iso) {
  if (!iso || !/^\d{4}-\d{2}-\d{2}$/.test(String(iso))) return null;
  const [y, m, d] = String(iso).split('-').map(Number);
  const t = Date.UTC(y, m - 1, d);
  return Number.isNaN(t) ? null : t;
}

/** True when the notice given falls short of the 14-day expectation. */
export function isShortNotice(days) {
  return typeof days === 'number' && days < EXPECTED_NOTICE_DAYS;
}

/**
 * The notice given, as shown on every queue row: "6 days' notice".
 * Rendering it on each row is what makes a pattern visible over time without
 * anybody having to build a report.
 */
export function formatNotice(days) {
  if (typeof days !== 'number') return 'Notice unknown';
  if (days < 0) return 'Submitted after the date';
  if (days === 0) return 'Same-day notice';
  // Singular takes "day's", not "day'" — the possessive moves, it doesn't vanish.
  if (days === 1) return "1 day's notice";
  return `${days} days' notice`;
}

// ── Date label ──────────────────────────────────────────────────────────────
// ONE formatter for the dates a notice covers, shared by the office queue and
// by the emails the caregiver gets back (lib/unavailabilityNotify.js). They MUST
// agree: a reviewer's toast saying "Aug 12 – Aug 14" and an email saying
// something else about the same row is how a coverage conversation goes wrong.
//
// starts_on / ends_on are DATE columns, not timestamps. They are parsed and
// formatted in UTC on purpose: a bare 'YYYY-MM-DD' fed to `new Date()` is UTC
// midnight, which renders as the PREVIOUS day in Pacific. This is not the
// CLAUDE.md rule-10 case (no "now" is involved) — there is no clock here, only a
// calendar date that must print as itself.
const DATE_FMT = { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' };

/** 'YYYY-MM-DD' → "Aug 12, 2026". Returns '' for a missing/invalid date. */
export function formatNoticeDate(iso) {
  if (!iso || !/^\d{4}-\d{2}-\d{2}$/.test(String(iso))) return '';
  const [y, m, d] = String(iso).split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('en-US', DATE_FMT);
}

/**
 * The dates a notice covers, as one caregiver-readable label:
 *   single day → "Aug 12, 2026"
 *   range      → "Aug 12, 2026 – Aug 14, 2026"
 */
export function formatNoticeDates(startsOn, endsOn) {
  const from = formatNoticeDate(startsOn);
  if (!endsOn || endsOn === startsOn) return from || 'these dates';
  const to = formatNoticeDate(endsOn);
  if (!from) return to || 'these dates';
  if (!to) return from;
  return `${from} – ${to}`;
}

/**
 * Submitted-tab ordering: SHORT NOTICE first (soonest start first), then
 * everything else newest-first. The office needs to see the ones that put
 * coverage at risk before the ones that don't. Nothing is dropped.
 *
 * Rows are expected to carry `noticeDays` (see decorateNotice) plus the raw
 * starts_on / requested_at columns. Returns a NEW array.
 */
export function sortSubmitted(rows) {
  return [...(rows || [])].sort((a, b) => {
    const aShort = isShortNotice(a.noticeDays);
    const bShort = isShortNotice(b.noticeDays);
    if (aShort !== bShort) return aShort ? -1 : 1;
    if (aShort) return String(a.starts_on || '').localeCompare(String(b.starts_on || ''));
    return String(b.requested_at || b.created_at || '').localeCompare(
      String(a.requested_at || a.created_at || ''),
    );
  });
}

// ── Past / upcoming split, date order and month groups ──────────────────────
// A request is "past" when its LAST day (ends_on, or starts_on for a single
// day) is before `today` — the Pacific calendar date (pass todayLA()). A request
// that ends today is NOT past yet. Plain string compare is safe: both are
// 'YYYY-MM-DD'. Display only — nothing is written back.
export function lastDayOf(row) {
  return String(row?.ends_on || row?.starts_on || '');
}

export function isPastNotice(row, today) {
  const last = lastDayOf(row);
  return !!last && !!today && last < today;
}

/**
 * Soonest start first; same start → earlier end first; then by name.
 * `newestFirst` reverses the date part (Past tab) and keeps name A–Z.
 * Returns a NEW array.
 */
export function sortByStart(rows, { newestFirst = false } = {}) {
  const dir = newestFirst ? -1 : 1;
  return [...(rows || [])].sort((a, b) => {
    const s = String(a.starts_on || '').localeCompare(String(b.starts_on || ''));
    if (s) return dir * s;
    const e = lastDayOf(a).localeCompare(lastDayOf(b));
    if (e) return dir * e;
    return String(a.staffName || '').localeCompare(String(b.staffName || ''));
  });
}

const MONTH_ABBR = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];

/** 'YYYY-MM-DD' → "NOV 2026" ('' when missing/invalid). */
export function monthHeader(iso) {
  const m = /^(\d{4})-(\d{2})-\d{2}$/.exec(String(iso || ''));
  if (!m) return '';
  return `${MONTH_ABBR[Number(m[2]) - 1] || ''} ${m[1]}`;
}

/**
 * Sort then group by the month of the START date. Months follow the row order,
 * so nearest-first (default) or newest-first (Past) both read top to bottom.
 * Returns [{ key: '2026-11', label: 'NOV 2026', rows: [...] }].
 */
export function groupByMonth(rows, { newestFirst = false } = {}) {
  const groups = [];
  const byKey = new Map();
  sortByStart(rows, { newestFirst }).forEach((row) => {
    const key = String(row.starts_on || '').slice(0, 7) || 'unknown';
    let g = byKey.get(key);
    if (!g) {
      g = { key, label: monthHeader(row.starts_on) || 'NO DATE', rows: [] };
      byKey.set(key, g);
      groups.push(g);
    }
    g.rows.push(row);
  });
  return groups;
}

// ── Date-range filter ───────────────────────────────────────────────────────
// All dates are 'YYYY-MM-DD' strings compared as strings (no Date objects, no
// time zones), so nothing can shift by a day. "Today" comes from todayLA().

/**
 * The filter range from the two pickers. Both blank → null (no filter). Only one
 * filled → a single day (From = To). From after To → swapped.
 */
export function normalizeFilterRange(from, to) {
  const f = String(from || '');
  const t = String(to || '');
  if (!f && !t) return null;
  const a = f || t;
  const b = t || f;
  return a <= b ? { from: a, to: b } : { from: b, to: a };
}

/**
 * Overlap rule: show a request when ANY of its days falls inside the range —
 * start <= range.to AND end >= range.from. A single-date request is its own
 * start and end. No range → everything matches.
 */
export function overlapsRange(row, range) {
  if (!range) return true;
  const start = String(row?.starts_on || '');
  const end = lastDayOf(row);
  if (!start) return false;
  return start <= range.to && end >= range.from;
}

const pad2 = (n) => String(n).padStart(2, '0');

function monthRange(year, monthIndex) {
  const y = year + Math.floor(monthIndex / 12);
  const m = ((monthIndex % 12) + 12) % 12;
  const last = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  return { from: `${y}-${pad2(m + 1)}-01`, to: `${y}-${pad2(m + 1)}-${pad2(last)}` };
}

/** First–last day of the month `today` ('YYYY-MM-DD', Pacific) falls in. */
export function thisMonthRange(today) {
  const [y, m] = String(today).split('-').map(Number);
  return monthRange(y, m - 1);
}

/** First–last day of the month after `today`'s. */
export function nextMonthRange(today) {
  const [y, m] = String(today).split('-').map(Number);
  return monthRange(y, m);
}
