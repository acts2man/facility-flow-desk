/**
 * collectionsCadence — the scheduling brain behind the "Today in collections"
 * worklist.
 *
 * WHAT DECIDES WHEN A CASE IS WORKED
 * Every payer carries a `payer_alias.collections_track`; every track has one row
 * in `collections_cadence`:
 *
 *   track          pre_due_days  post_due_days  repeat  floor  weekly_dow  age_by_due_date
 *   private_pay    [7,3,1]       [1,7,14,30]    14      0      —           true
 *   program_fast   —             [14]           14      14     —           true
 *   program_slow   —             [45]           14      45     —           true
 *   mastercare     —             [45]           14      45     5 (Fri)     FALSE
 *   excluded       —             —              —       0      —           true
 *
 * The DB rows are the source of truth — nothing here hardcodes a ladder. The
 * table above is a reading aid for whoever opens this file next; if it and the
 * database disagree, the database is right.
 *
 * THREE RULES THAT ARE EASY TO GET WRONG
 *
 * 1. An operator-set follow-up ALWAYS wins over the ladder. When a case carries
 *    `next_follow_up_date`, that date IS its cadence date — the case is held
 *    until then and does not resurface, however overdue the invoices are. This
 *    is what makes "holds them until <date>" in the bulk dialog true.
 *
 * 2. `contact_floor_days` is a floor on PAST-DUE contact, not on the case. A
 *    Kaiser invoice 20 days past due is inside a normal claims cycle; chasing
 *    it wastes a call and trains the payer to ignore us. Nothing on a
 *    program/MasterCare track becomes actionable before its floor.
 *
 * 3. `age_by_due_date = false` (MasterCare) means aging buckets are MEANINGLESS
 *    for that track and must never be rendered for it. MasterCare is a Friday
 *    batch measured in days-since-last-follow-up, not in 0-30/31-60/61-90.
 *
 * DATE ARITHMETIC
 * Everything here is 'YYYY-MM-DD' string math via UTC-anchored Date objects, so
 * no value ever passes through a local-timezone rendering. Callers must pass a
 * Pacific `today` from todayLA() (see CLAUDE.md rule 10) — this module never
 * calls `new Date()` for the current day itself.
 */

// ── ISO date helpers ────────────────────────────────────────────────────────
// Deliberately local rather than imported from lib/timesheetsData.js: a
// collections module has no business pulling in the scheduling data layer for
// two lines of arithmetic.

/** 'YYYY-MM-DD' + n days, in UTC so no local-timezone shift can occur. */
export function addDaysISO(iso, days) {
  if (!iso) return null;
  const [y, m, d] = String(iso).slice(0, 10).split("-").map(Number);
  if (!y || !m || !d) return null;
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  const mm = String(dt.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(dt.getUTCDate()).padStart(2, "0");
  return `${dt.getUTCFullYear()}-${mm}-${dd}`;
}

/** Whole days from `from` to `to` ('YYYY-MM-DD'). Negative when `to` is earlier. */
export function diffDaysISO(to, from) {
  if (!to || !from) return null;
  const parse = (iso) => {
    const [y, m, d] = String(iso).slice(0, 10).split("-").map(Number);
    if (!y || !m || !d) return null;
    return Date.UTC(y, m - 1, d);
  };
  const a = parse(to);
  const b = parse(from);
  if (a === null || b === null) return null;
  return Math.round((a - b) / 86_400_000);
}

/** Day of week for an ISO date, 0=Sunday … 6=Saturday (matches weekly_report_dow). */
export function dowOfISO(iso) {
  if (!iso) return null;
  const [y, m, d] = String(iso).slice(0, 10).split("-").map(Number);
  if (!y || !m || !d) return null;
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

// ── Track constants ─────────────────────────────────────────────────────────

export const TRACK_PRIVATE_PAY = "private_pay";
export const TRACK_PROGRAM_FAST = "program_fast";
export const TRACK_PROGRAM_SLOW = "program_slow";
export const TRACK_MASTERCARE = "mastercare";
export const TRACK_EXCLUDED = "excluded";

/**
 * Track used when a case's payer carries none. Five open cases today have no
 * payer_alias_id at all, and silently dropping them would hide real money.
 * They are scheduled on the private-pay ladder (the most attentive one, so we
 * under-wait rather than over-wait) and flagged `trackFallback: true` so the
 * row can say the track is unset instead of pretending it is Private Pay.
 */
export const FALLBACK_TRACK = TRACK_PRIVATE_PAY;

/** Cadence rows -> { [track]: row }, enabled rows only. */
export function indexCadenceByTrack(rows = []) {
  const map = {};
  for (const row of rows) {
    if (!row?.track) continue;
    if (row.enabled === false) continue;
    map[row.track] = row;
  }
  return map;
}

/**
 * The collections track for a case, from its payer alias.
 * @returns {{ track: string|null, trackFallback: boolean }}
 */
export function resolveTrack(collectionCase, aliasById = {}) {
  const alias = collectionCase?.payer_alias_id ? aliasById[collectionCase.payer_alias_id] : null;
  const track = alias?.collections_track || null;
  if (track) return { track, trackFallback: false };
  return { track: FALLBACK_TRACK, trackFallback: true };
}

// ── Collections due date ────────────────────────────────────────────────────

/**
 * The date collections actually works an invoice from: issue date + net terms +
 * the payer's grace period.
 *
 * This MIRRORS the `coll_due` expression inside the Postgres function
 * `get_collection_case_invoices` — same term precedence (explicit invoice
 * `terms` first, then a recuperative special-case, then the alias's
 * payment_terms_days, then 30), same `coalesce(grace_period_days, 5)`. It exists
 * because the worklist scores ~150 cases in one pass and cannot make 150 RPC
 * calls; the RPC remains the authority for the per-case invoice list rendered
 * when a row is expanded.
 *
 * If you change one, change the other. A divergence shows up as a case that the
 * worklist says is due and the expanded invoice list says is not.
 */
export function collectionsDueDateOf(invoice, alias) {
  const issued = invoice?.date ? String(invoice.date).slice(0, 10) : null;
  if (!issued) return null;

  const terms = String(invoice?.terms || "").toLowerCase();
  let net;
  if (terms.includes("net_15")) net = 15;
  else if (terms.includes("net_30")) net = 30;
  else if (terms.includes("net_45")) net = 45;
  else if (String(alias?.canonical || "").toLowerCase().includes("recuperative")) net = 45;
  else if (Number.isFinite(alias?.payment_terms_days)) net = alias.payment_terms_days;
  else net = 30;

  const grace = Number.isFinite(alias?.grace_period_days) ? alias.grace_period_days : 5;
  return addDaysISO(issued, net + grace);
}

/** The unpaid, non-credit, not-soft-deleted, not-on-hold predicate. */
export function isWorkableInvoice(invoice, today) {
  if (!invoice) return false;
  if (invoice.is_soft_deleted) return false;
  if (invoice.invoice_type === "credit_memo") return false;
  if ((Number(invoice.balance) || 0) <= 0) return false;
  if (["paid", "void", "voided"].includes(String(invoice.status || ""))) return false;
  const hold = invoice.collections_hold_until;
  if (hold && String(hold).slice(0, 10) >= today) return false;
  return true;
}

/**
 * Reduce a resident's unpaid invoices to what the worklist needs.
 *
 * `oldestCollectionsDue` drives the post-due ladder; `nextUpcomingDue` drives
 * the pre-due ladder. They are different invoices and both matter: a resident
 * can be 40 days late on March and have April coming due in 3 days.
 */
export function summarizeInvoices(invoices = [], aliasById = {}, today) {
  let openCount = 0;
  let balance = 0;
  let oldestCollectionsDue = null;
  let nextUpcomingDue = null;
  let oldestPeriodStart = null;
  let oldestPeriodEnd = null;
  let nextPeriodStart = null;
  let nextPeriodEnd = null;

  const period = (inv, which) =>
    inv[which] ? String(inv[which]).slice(0, 10) : null;

  for (const inv of invoices) {
    if (!isWorkableInvoice(inv, today)) continue;
    openCount += 1;
    balance += Number(inv.balance) || 0;

    const collDue = collectionsDueDateOf(inv, aliasById[inv.payer_alias_id]);
    if (!collDue) continue;

    if (collDue < today) {
      if (!oldestCollectionsDue || collDue < oldestCollectionsDue) {
        oldestCollectionsDue = collDue;
        oldestPeriodStart = period(inv, "period_start");
        oldestPeriodEnd = period(inv, "period_end");
      }
    } else if (!nextUpcomingDue || collDue < nextUpcomingDue) {
      nextUpcomingDue = collDue;
      nextPeriodStart = period(inv, "period_start");
      nextPeriodEnd = period(inv, "period_end");
    }
  }

  return {
    openCount,
    balance: Math.round(balance * 100) / 100,
    oldestCollectionsDue,
    nextUpcomingDue,
    oldestPeriodStart,
    oldestPeriodEnd,
    nextPeriodStart,
    nextPeriodEnd,
    daysOverdue: oldestCollectionsDue ? diffDaysISO(today, oldestCollectionsDue) : 0,
  };
}

// ── Ladder ──────────────────────────────────────────────────────────────────

/** Hard stop so a malformed cadence row (repeat_interval_days = 0) can't spin. */
const MAX_LADDER_STEPS = 400;

/**
 * Ladder offsets in days-past-collections-due, ascending, honouring the floor
 * and extending past the last fixed step by `repeat_interval_days`.
 *
 * private_pay: 1, 7, 14, 30, 44, 58, …   mastercare: 45, 59, 73, …
 */
export function ladderOffsets(cadence, upToDays) {
  const floor = Number(cadence?.contact_floor_days) || 0;
  const fixed = (cadence?.post_due_days || [])
    .map(Number)
    .filter((n) => Number.isFinite(n))
    .sort((a, b) => a - b);
  const repeat = Number(cadence?.repeat_interval_days) || 0;

  const out = [];
  for (const day of fixed) {
    if (day >= floor) out.push(day);
  }
  // A floor above every fixed step still produces a first contact — at the floor.
  if (out.length === 0 && (fixed.length > 0 || repeat > 0)) out.push(floor);
  if (repeat <= 0) return out;

  let next = (out.length ? out[out.length - 1] : floor) + repeat;
  const ceiling = Number.isFinite(upToDays) ? upToDays : next;
  for (let i = 0; i < MAX_LADDER_STEPS && next <= ceiling; i += 1) {
    out.push(next);
    next += repeat;
  }
  return out;
}

/**
 * When this case should next be worked, and why.
 *
 * @returns {{ date: string|null, source: 'manual'|'ladder'|'floor'|null,
 *             stepDays: number|null }}
 */
export function nextCadenceDate({ collectionCase, cadence, oldestCollectionsDue, today }) {
  // Rule 1 — an operator-set follow-up outranks the ladder, always.
  const manual = collectionCase?.next_follow_up_date
    ? String(collectionCase.next_follow_up_date).slice(0, 10)
    : null;
  if (manual) return { date: manual, source: "manual", stepDays: null };

  if (!cadence || !oldestCollectionsDue) return { date: null, source: null, stepDays: null };

  const daysOverdue = diffDaysISO(today, oldestCollectionsDue) ?? 0;
  const floor = Number(cadence.contact_floor_days) || 0;

  // Rule 2 — nothing past-due is actionable before the track's floor.
  if (daysOverdue < floor) {
    return { date: addDaysISO(oldestCollectionsDue, floor), source: "floor", stepDays: floor };
  }

  // Walk the ladder far enough to cover today plus one unclaimed step.
  const horizon = Math.max(daysOverdue, floor) + (Number(cadence.repeat_interval_days) || 0) + 1;
  const offsets = ladderOffsets(cadence, horizon);
  if (offsets.length === 0) return { date: null, source: null, stepDays: null };

  const lastAttempt = collectionCase?.last_attempt_date
    ? String(collectionCase.last_attempt_date).slice(0, 10)
    : null;

  for (const step of offsets) {
    const stepDate = addDaysISO(oldestCollectionsDue, step);
    // Never re-fire a rung the operator already answered: the next rung is the
    // first one falling strictly after the last logged contact.
    if (lastAttempt && stepDate <= lastAttempt) continue;
    return { date: stepDate, source: "ladder", stepDays: step };
  }

  // Every generated rung is already answered — schedule one repeat out.
  const repeat = Number(cadence.repeat_interval_days) || 0;
  if (repeat > 0 && lastAttempt) {
    return { date: addDaysISO(lastAttempt, repeat), source: "ladder", stepDays: null };
  }
  return { date: null, source: null, stepDays: null };
}

/**
 * Pre-due ladder position for a track that has one (private pay: 7/3/1).
 *
 * @returns {{ active: boolean, daysUntilDue: number|null, rung: number|null,
 *             rungs: number[] }}
 */
export function preDueStatus({ cadence, nextUpcomingDue, today }) {
  const rungs = (cadence?.pre_due_days || [])
    .map(Number)
    .filter((n) => Number.isFinite(n))
    .sort((a, b) => b - a); // 7, 3, 1
  if (rungs.length === 0 || !nextUpcomingDue) {
    return { active: false, daysUntilDue: null, rung: null, rungs };
  }
  const daysUntilDue = diffDaysISO(nextUpcomingDue, today);
  if (daysUntilDue === null || daysUntilDue < 0) {
    return { active: false, daysUntilDue, rung: null, rungs };
  }
  // Reached rungs are those at or above the remaining days; the tightest one wins.
  const reached = rungs.filter((r) => daysUntilDue <= r);
  if (reached.length === 0) return { active: false, daysUntilDue, rung: null, rungs };
  return { active: true, daysUntilDue, rung: reached[reached.length - 1], rungs };
}

// ── Worklist item ───────────────────────────────────────────────────────────

export const BUCKET_OVERDUE = "overdue";
export const BUCKET_DUE_SOON = "due_soon";
export const BUCKET_MASTERCARE = "mastercare";
export const BUCKET_SCHEDULED = "scheduled";
export const BUCKET_EXCLUDED = "excluded";

/**
 * Build one worklist item from a case plus everything already loaded for it.
 * Pure — every input is passed in, nothing is fetched.
 */
export function buildWorklistItem({
  collectionCase,
  aliasById = {},
  cadenceByTrack = {},
  invoices = [],
  ptps = [],
  today,
}) {
  const { track, trackFallback } = resolveTrack(collectionCase, aliasById);
  const cadence = cadenceByTrack[track] || null;
  const summary = summarizeInvoices(invoices, aliasById, today);

  const { date: cadenceDate, source: cadenceSource, stepDays } = nextCadenceDate({
    collectionCase,
    cadence,
    oldestCollectionsDue: summary.oldestCollectionsDue,
    today,
  });

  const preDue = preDueStatus({ cadence, nextUpcomingDue: summary.nextUpcomingDue, today });

  const activePTP = ptps.find((p) => p.status === "pending") || null;
  const brokenPTP = ptps.some((p) => p.status === "broken");

  const lastAttemptDate = collectionCase?.last_attempt_date
    ? String(collectionCase.last_attempt_date).slice(0, 10)
    : null;
  const daysSinceLastContact = lastAttemptDate ? diffDaysISO(today, lastAttemptDate) : null;

  const cadenceDue = !!cadenceDate && cadenceDate <= today;

  let bucket;
  if (track === TRACK_EXCLUDED) bucket = BUCKET_EXCLUDED;
  else if (track === TRACK_MASTERCARE) bucket = BUCKET_MASTERCARE;
  else if (cadenceDue) bucket = BUCKET_OVERDUE;
  else if (preDue.active && !summary.oldestCollectionsDue) bucket = BUCKET_DUE_SOON;
  else bucket = BUCKET_SCHEDULED;

  return {
    id: collectionCase.id,
    collectionCase,
    track,
    trackFallback,
    cadence,
    cadenceDate,
    cadenceSource,
    cadenceStepDays: stepDays,
    cadenceDue,
    bucket,
    preDue,
    // `age_by_due_date` false (MasterCare) means aging buckets are meaningless
    // for this row — consumers must read this instead of testing the track name.
    agesByDueDate: cadence ? cadence.age_by_due_date !== false : true,
    daysOverdue: summary.daysOverdue,
    openInvoiceCount: summary.openCount,
    invoiceBalance: summary.balance,
    oldestCollectionsDue: summary.oldestCollectionsDue,
    nextUpcomingDue: summary.nextUpcomingDue,
    oldestPeriodStart: summary.oldestPeriodStart,
    oldestPeriodEnd: summary.oldestPeriodEnd,
    nextPeriodStart: summary.nextPeriodStart,
    nextPeriodEnd: summary.nextPeriodEnd,
    lastAttemptDate,
    lastAttemptMethod: collectionCase?.last_attempt_method || null,
    daysSinceLastContact,
    workedToday: lastAttemptDate === today,
    activePTP,
    brokenPTP,
    balanceDue: Number(collectionCase?.balance_due) || 0,
  };
}

/**
 * Order inside a section: most overdue against its own cadence first, then
 * never-contacted, then broken promises, then money.
 */
export function compareWorklistItems(a, b) {
  // Earliest cadence date first (the most overdue against its own schedule).
  // A case with no cadence date at all sorts last, never between two dated ones.
  const da = a.cadenceDate || null;
  const db = b.cadenceDate || null;
  if (da !== db) {
    if (!da) return 1;
    if (!db) return -1;
    return da < db ? -1 : 1;
  }
  if (!!a.lastAttemptDate !== !!b.lastAttemptDate) return a.lastAttemptDate ? 1 : -1;
  if (a.brokenPTP !== b.brokenPTP) return a.brokenPTP ? -1 : 1;
  return (b.balanceDue || 0) - (a.balanceDue || 0);
}

/** Split built items into the three rendered sections plus what's held back. */
export function partitionWorklist(items = []) {
  const overdue = [];
  const dueSoon = [];
  const mastercare = [];
  const scheduled = [];
  for (const item of items) {
    if (item.bucket === BUCKET_EXCLUDED) continue;
    if (item.bucket === BUCKET_OVERDUE) overdue.push(item);
    else if (item.bucket === BUCKET_DUE_SOON) dueSoon.push(item);
    else if (item.bucket === BUCKET_MASTERCARE) mastercare.push(item);
    else scheduled.push(item);
  }
  overdue.sort(compareWorklistItems);
  dueSoon.sort(compareWorklistItems);
  mastercare.sort(compareWorklistItems);
  scheduled.sort(compareWorklistItems);
  return { overdue, dueSoon, mastercare, scheduled };
}

/**
 * Day progress. The denominator is everything that was on today's list —
 * what still needs action PLUS what has already been contacted today — so it
 * does not shrink as the operator works and the bar cannot run backwards.
 */
export function worklistProgress({ overdue = [], dueSoon = [], mastercare = [], scheduled = [] }) {
  const onList = [...overdue, ...dueSoon, ...mastercare];
  const needsAction = onList.filter((i) => !i.workedToday && (i.cadenceDue || i.bucket === BUCKET_DUE_SOON));
  const doneCount = onList.filter((i) => i.workedToday).length +
    scheduled.filter((i) => i.workedToday).length;
  const total = needsAction.length + doneCount;
  return {
    needsActionCount: needsAction.length,
    doneCount,
    total,
    pct: total > 0 ? Math.round((doneCount / total) * 100) : 100,
    allClear: needsAction.length === 0,
  };
}

/** True when today is the track's weekly batch day (MasterCare: Friday). */
export function isWeeklyReportDay(cadence, today) {
  const dow = Number(cadence?.weekly_report_dow);
  if (!Number.isFinite(dow)) return false;
  return dowOfISO(today) === dow;
}
