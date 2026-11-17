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

// ── "Who's Off" tab ─────────────────────────────────────────────────────────
// A day-by-day view of ACKNOWLEDGED requests. Pure functions over 'YYYY-MM-DD'
// strings (same text-only date handling as the Past check and the date filter);
// `today` always comes from todayLA(). Nothing here reads or writes saved data.

export const WHOS_OFF_DAYS = 14;
const OPEN_END = '9999-12-31';
const MAX_DAYS_PER_REQUEST = 731; // safety cap against a bad/huge date range

/** 'YYYY-MM-DD' plus n days (n may be negative), as 'YYYY-MM-DD'. */
export function addDaysISO(iso, n) {
  const [y, m, d] = String(iso).split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + n));
  return `${dt.getUTCFullYear()}-${pad2(dt.getUTCMonth() + 1)}-${pad2(dt.getUTCDate())}`;
}

const SHORT_FMT = { month: 'short', day: 'numeric', timeZone: 'UTC' };
const SHORT_YEAR_FMT = { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' };
const utcDate = (iso) => {
  const [y, m, d] = String(iso).split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d));
};
/** "Nov 11" (or "Nov 11, 2027" with withYear). '' for an invalid date. */
export function formatShortDate(iso, withYear = false) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(iso || ''))) return '';
  return utcDate(iso).toLocaleDateString('en-US', withYear ? SHORT_YEAR_FMT : SHORT_FMT);
}

/** "Wed Nov 11" */
function weekdayMonthDay(iso) {
  const wd = utcDate(iso).toLocaleDateString('en-US', { weekday: 'short', timeZone: 'UTC' });
  return `${wd} ${formatShortDate(iso)}`;
}

/** "TODAY · Wed Nov 11" for today, "THU · Nov 14" for any other day. */
export function dayHeaderLabel(iso, today) {
  if (iso === today) return `TODAY · ${weekdayMonthDay(iso)}`;
  const wd = utcDate(iso).toLocaleDateString('en-US', { weekday: 'short', timeZone: 'UTC' }).toUpperCase();
  return `${wd} · ${formatShortDate(iso)}`;
}

/**
 * Resolve the tab's current view.
 *   picked dates (From and/or To) → exactly that range ('range'; one date = one day)
 *   else mode 'all'                → today forward, no end date
 *   else                           → 'next14': today through today + 13
 * Returns { kind, range: {from,to}, label }. For 'all', range.to is an open end.
 */
export function resolveWhosOffView({ mode, from, to }, today) {
  const picked = normalizeFilterRange(from, to);
  if (picked) {
    const sameYear = picked.from.slice(0, 4) === picked.to.slice(0, 4);
    const label = picked.from === picked.to
      ? `Showing ${formatShortDate(picked.from, true)}`
      : `Showing ${formatShortDate(picked.from, !sameYear)} - ${formatShortDate(picked.to, !sameYear)}`;
    return { kind: 'range', range: picked, label };
  }
  if (mode === 'all') {
    return { kind: 'all', range: { from: today, to: OPEN_END }, label: 'Showing all upcoming' };
  }
  const end = addDaysISO(today, WHOS_OFF_DAYS - 1);
  return {
    kind: 'next14',
    range: { from: today, to: end },
    label: `Showing the next ${WHOS_OFF_DAYS} days: ${formatShortDate(today)} - ${formatShortDate(end)}`,
  };
}

/**
 * Build the Who's Off list.
 *   rows  — any requests; only STATUS.ACKNOWLEDGED ones are used
 *   view  — from resolveWhosOffView
 * Returns { label, count, days: [{ date, label, rows }], months: [{ key, label,
 * days, requestCount }] }.
 *   `count` = acknowledged requests with any day inside the view.
 *   next14 lists all 14 days (rows may be empty → "Nobody off"); every other
 *   view lists only days where someone is off, and `months` groups them.
 */
export function buildWhosOff(rows, view, today) {
  const { range, kind } = view;
  const inView = (rows || []).filter(
    (r) => r.status === STATUS.ACKNOWLEDGED && overlapsRange(r, range),
  );

  const byDay = new Map();
  inView.forEach((r) => {
    const start = String(r.starts_on);
    const end = lastDayOf(r);
    let d = start > range.from ? start : range.from;
    const stop = end < range.to ? end : range.to;
    for (let i = 0; d <= stop && i < MAX_DAYS_PER_REQUEST; i += 1) {
      if (!byDay.has(d)) byDay.set(d, []);
      byDay.get(d).push(r);
      d = addDaysISO(d, 1);
    }
  });
  const byName = (a, b) => String(a.staffName || '').localeCompare(String(b.staffName || ''));

  let dates;
  if (kind === 'next14') {
    dates = Array.from({ length: WHOS_OFF_DAYS }, (_, i) => addDaysISO(range.from, i));
  } else {
    dates = [...byDay.keys()].sort();
  }
  const days = dates.map((date) => ({
    date,
    label: dayHeaderLabel(date, today),
    rows: (byDay.get(date) || []).slice().sort(byName),
  }));

  const months = [];
  if (kind !== 'next14') {
    const byKey = new Map();
    days.forEach((day) => {
      const key = day.date.slice(0, 7);
      let g = byKey.get(key);
      if (!g) {
        g = { key, label: monthHeader(day.date), days: [], ids: new Set() };
        byKey.set(key, g);
        months.push(g);
      }
      g.days.push(day);
      day.rows.forEach((r) => g.ids.add(r.id));
    });
    months.forEach((g) => { g.requestCount = g.ids.size; delete g.ids; });
  }

  return { label: view.label, count: inView.length, days, months };
}

// ── Who's Off: "List" view, overlap warning, saved view choice ──────────────

/** Whole days from isoA to isoB (isoB - isoA). Text dates only, no time zones. */
export function daysBetween(isoA, isoB) {
  const a = String(isoA).split('-').map(Number);
  const b = String(isoB).split('-').map(Number);
  return Math.round((Date.UTC(b[0], b[1] - 1, b[2]) - Date.UTC(a[0], a[1] - 1, a[2])) / 86400000);
}

/** The person a request belongs to: staff id, else the exact name, else null. */
export function personKey(row) {
  if (row?.staff_id) return `id:${row.staff_id}`;
  const name = String(row?.staffName || '');
  return name ? `name:${name}` : null;
}

/**
 * Ids of acknowledged requests whose dates overlap ANOTHER acknowledged request
 * of the same person. Display only — nothing is merged or deleted. Pass every
 * acknowledged request (not just those in view) so the tag is true in any view.
 */
export function findOverlappingRequestIds(rows) {
  const byPerson = new Map();
  (rows || []).forEach((r) => {
    if (r.status !== STATUS.ACKNOWLEDGED || !r.starts_on) return;
    const key = personKey(r);
    if (!key) return;
    if (!byPerson.has(key)) byPerson.set(key, []);
    byPerson.get(key).push(r);
  });
  const ids = new Set();
  byPerson.forEach((list) => {
    for (let i = 0; i < list.length; i += 1) {
      for (let j = i + 1; j < list.length; j += 1) {
        const a = list[i];
        const b = list[j];
        if (String(a.starts_on) <= lastDayOf(b) && String(b.starts_on) <= lastDayOf(a)) {
          ids.add(a.id);
          ids.add(b.id);
        }
      }
    }
  });
  return ids;
}

/** "Nov 14" for one day, "Nov 11 - Dec 3" for a range (year only outside this year). */
export function formatRequestDates(row, today) {
  const start = String(row.starts_on || '');
  const end = lastDayOf(row);
  const thisYear = String(today).slice(0, 4);
  const withYear = start.slice(0, 4) !== thisYear || end.slice(0, 4) !== thisYear;
  if (!end || end === start) return formatShortDate(start, withYear);
  return `${formatShortDate(start, withYear)} - ${formatShortDate(end, withYear)}`;
}

/**
 * "Back Nov 22" (the day after the last day) plus how many days remain.
 *   already under way → "Back Nov 22 · 12 days left"  (today through the last day)
 *   starts later      → "Back Nov 22 · 3 days off"
 *   already over      → "Returned Nov 10" (only possible in a range picked in the past)
 */
export function backLabel(row, today) {
  const start = String(row.starts_on || '');
  const end = lastDayOf(row);
  const back = addDaysISO(end, 1);
  const word = (n) => `${n} day${n === 1 ? '' : 's'}`;
  if (end < today) return `Returned ${formatShortDate(back, back.slice(0, 4) !== String(today).slice(0, 4))}`;
  const y = back.slice(0, 4) !== String(today).slice(0, 4);
  const backText = `Back ${formatShortDate(back, y)}`;
  if (start <= today) return `${backText} · ${word(daysBetween(today, end) + 1)} left`;
  return `${backText} · ${word(daysBetween(start, end) + 1)} off`;
}

/**
 * One row per acknowledged request in the view (same view, overlap rule and
 * count as buildWhosOff). Sorted by start date, then end date, then name.
 * next14 → flat list (months = []); any other view → grouped by START month.
 */
export function buildWhosOffList(rows, view, today) {
  const inView = sortByStart(
    (rows || []).filter((r) => r.status === STATUS.ACKNOWLEDGED && overlapsRange(r, view.range)),
  );
  const items = inView.map((row) => ({
    row,
    datesLabel: formatRequestDates(row, today),
    backLabel: backLabel(row, today),
  }));
  const months = [];
  if (view.kind !== 'next14') {
    const byKey = new Map();
    items.forEach((it) => {
      const key = String(it.row.starts_on).slice(0, 7);
      let g = byKey.get(key);
      if (!g) {
        g = { key, label: monthHeader(it.row.starts_on), items: [] };
        byKey.set(key, g);
        months.push(g);
      }
      g.items.push(it);
    });
  }
  return { label: view.label, count: items.length, items, months };
}

// The person's last "Timeline" / "List" / "By day" choice, kept in the browser.
// Storage can be blocked or throw (private windows, cleared site data), so every
// access is wrapped and anything unexpected means "Timeline" (the default).
export const WHOS_OFF_VIEW_KEY = 'unavailability.whosOff.view';
export const WHOS_OFF_VIEWS = ['timeline', 'list', 'day'];
export const WHOS_OFF_DEFAULT_VIEW = 'timeline';

function defaultStorage() {
  try { return globalThis.localStorage || null; } catch { return null; }
}

export function readWhosOffViewPref(storage = defaultStorage()) {
  try {
    const v = storage?.getItem(WHOS_OFF_VIEW_KEY);
    return WHOS_OFF_VIEWS.includes(v) ? v : WHOS_OFF_DEFAULT_VIEW;
  } catch {
    return WHOS_OFF_DEFAULT_VIEW;
  }
}

export function writeWhosOffViewPref(value, storage = defaultStorage()) {
  if (!WHOS_OFF_VIEWS.includes(value)) return;
  try { storage?.setItem(WHOS_OFF_VIEW_KEY, value); } catch { /* blocked: keep working */ }
}

// ── Who's Off: "Timeline" view ──────────────────────────────────────────────
// Same acknowledged-only rows, range, overlap rule and Los Angeles "today" as
// the other two views; only the drawing differs. Used only for ranges of 31
// days or less — longer ranges fall back to the List (see whosOffEffectiveView).

export const TIMELINE_MAX_DAYS = 31;

/** Number of days in the view's range (inclusive). Open-ended ("all") = Infinity. */
export function viewDayCount(view) {
  if (!view?.range || view.range.to === OPEN_END) return Infinity;
  return daysBetween(view.range.from, view.range.to) + 1;
}

/**
 * Which view to DRAW. The saved choice is never changed here: a "timeline"
 * choice over a range longer than 31 days is drawn as the List, with
 * `fellBack: true` so the page can say so.
 */
export function whosOffEffectiveView(choice, view) {
  const picked = WHOS_OFF_VIEWS.includes(choice) ? choice : WHOS_OFF_DEFAULT_VIEW;
  if (picked === 'timeline' && viewDayCount(view) > TIMELINE_MAX_DAYS) {
    return { view: 'list', fellBack: true };
  }
  return { view: picked, fellBack: false };
}

const WEEKDAY_LETTERS = ['S', 'M', 'T', 'W', 'T', 'F', 'S'];

/**
 * One row per acknowledged request in the view (same requests, count, label and
 * sort as buildWhosOffList), plus one column per day of the range.
 *   days[]  { date, weekday: 'M', dayNum: 11, month: 'Nov'|'' (set on the first
 *           column and wherever the month changes), isWeekend, isToday }
 *   items[] { row, datesLabel, startCol, endCol (0-based, clipped to the range),
 *           continuesBefore, continuesAfter }
 * Only call for ranges of 31 days or less.
 */
export function buildWhosOffTimeline(rows, view, today) {
  const list = buildWhosOffList(rows, view, today);
  const { from } = view.range;
  const n = Math.min(viewDayCount(view), TIMELINE_MAX_DAYS);
  const last = addDaysISO(from, n - 1);

  const days = [];
  let prevMonth = '';
  for (let i = 0; i < n; i += 1) {
    const date = addDaysISO(from, i);
    const dow = utcDate(date).getUTCDay();
    const monthKey = date.slice(0, 7);
    days.push({
      date,
      weekday: WEEKDAY_LETTERS[dow],
      dayNum: Number(date.slice(8, 10)),
      month: monthKey !== prevMonth
        ? utcDate(date).toLocaleDateString('en-US', { month: 'short', timeZone: 'UTC' })
        : '',
      isWeekend: dow === 0 || dow === 6,
      isToday: date === today,
    });
    prevMonth = monthKey;
  }

  const items = list.items.map((it) => {
    const start = String(it.row.starts_on);
    const end = lastDayOf(it.row);
    const clippedStart = start < from ? from : start;
    const clippedEnd = end > last ? last : end;
    return {
      row: it.row,
      datesLabel: it.datesLabel,
      startCol: daysBetween(from, clippedStart),
      endCol: daysBetween(from, clippedEnd),
      continuesBefore: start < from,
      continuesAfter: end > last,
    };
  });

  return { label: view.label, count: list.count, days, items };
}
