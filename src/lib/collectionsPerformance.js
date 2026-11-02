/**
 * collectionsPerformance — shaping helpers for `get_collections_performance()`.
 *
 * WHAT THIS MODULE IS NOT
 * It does not compute a single performance number. Every figure on the
 * Collections > Performance tab comes from ONE Postgres call:
 *
 *   get_collections_performance(p_start date, p_end date, p_llc text)
 *
 * The screen used to add these up in the browser from `CollectionCase.list()`
 * and `CollectionEffort.list()`, keyed on `collection_case.collector` /
 * `collector_id` — columns that are NULL on all 338 case rows and are written by
 * nothing. Every tile therefore read $0 / 0 against 142 real active cases and
 * $792,917 genuinely outstanding. Re-deriving any of it here would put the same
 * disagreement back; the database is the authority.
 *
 * WHAT SURVIVES HERE
 * Presentation only, over the jsonb the RPC returns: default the shape so a
 * partial payload cannot crash a chart, coerce numerics that arrive as strings,
 * and turn machine values into labels (`payment_promised` → "Payment promised",
 * a week's Monday `2026-08-10` → "Aug 10"). Pure functions, no fetching.
 *
 * WHAT "RECOVERED" MEANS
 * `total_recovered` / `recovered_count` count only payments where ALL THREE of
 * these held: the invoice was past its due date PLUS its grace period when paid,
 * a non-statement contact was logged on the case within `attribution_days` days
 * before the payment, and the payment is counted once even when several calls
 * preceded it. The MasterCare weekly statement is a report sent to every case
 * automatically, not a collections approach, so it never qualifies a payment.
 * This is a much narrower figure than the old "any payment after the case
 * opened" — a routine on-time payment no longer reads as a recovery. The window
 * length lives in the payload as `attribution_days`; never hardcode it.
 *
 * ATTRIBUTION
 * The leaderboard is keyed on `collection_effort.performed_by`, a TEXT display
 * name, because that is the only attribution the data actually carries. There is
 * no way to attribute a PAYMENT to a person, so recovery is a company-level
 * figure and never appears in a per-person row. `performed_by` is empty on 42
 * efforts logged before attribution was enforced; the RPC surfaces those as the
 * person "Unattributed", which is real data and must be rendered, not dropped.
 *
 * Statements (MasterCare weekly reports) are surfaced per person as their own
 * leaderboard column. They are real work but are NOT calls or emails, so they
 * are never folded into either count.
 */

/** The person bucket the RPC uses for efforts logged with no `performed_by`. */
export const UNATTRIBUTED = "Unattributed";

/** Tooltip shown against the Unattributed row. */
export const UNATTRIBUTED_NOTE = "Logged before contact attribution was enforced";

/** Empty payload — the shape every consumer can render without guarding. */
export const EMPTY_PERFORMANCE = {
  total_recovered: 0,
  recovered_count: 0,
  attribution_days: 0,
  active_cases: 0,
  closed_cases: 0,
  outstanding_balance: 0,
  total_efforts: 0,
  cases_touched: 0,
  weekly_recovery: [],
  outcomes: [],
  leaderboard: [],
  past_cadence: [],
  promises: {
    keep_rate: 0,
    kept: 0,
    kept_late: 0,
    partial: 0,
    broken: 0,
    broken_amount: 0,
    pending: 0,
  },
};

/** Number coercion that tolerates the strings Postgres numerics arrive as. */
function num(value) {
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) ? n : 0;
}

function arr(value) {
  return Array.isArray(value) ? value : [];
}

/**
 * Promise-outcome rollup for the period.
 *
 * The RPC may carry these either nested under a `promises` object or flat at the
 * top level; read whichever is present so a shape change on the database side
 * cannot silently zero the card. `keep_rate` is a fraction (0–1); the rest are
 * counts, except `broken_amount`, which is the dollars sitting in broken
 * promises. `kept_late` is kept distinct from `kept` on purpose — a promise
 * honoured late is not the same as one honoured on time.
 */
function normalizePromises(p) {
  const nested = p?.promises;
  const src = nested && typeof nested === "object" && !Array.isArray(nested) ? nested : p;
  return {
    keep_rate: num(src?.keep_rate),
    kept: num(src?.kept),
    kept_late: num(src?.kept_late),
    partial: num(src?.partial),
    broken: num(src?.broken),
    broken_amount: num(src?.broken_amount),
    pending: num(src?.pending),
  };
}

/**
 * Normalize the RPC's jsonb into a fully-defaulted, numerically-typed object.
 *
 * Supabase hands a jsonb-returning RPC back as the object itself; a null result
 * (or a shape missing a key) must still render as zeros rather than throwing.
 */
export function normalizePerformance(raw) {
  const p = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  return {
    total_recovered: num(p.total_recovered),
    recovered_count: num(p.recovered_count),
    attribution_days: num(p.attribution_days),
    active_cases: num(p.active_cases),
    closed_cases: num(p.closed_cases),
    outstanding_balance: num(p.outstanding_balance),
    total_efforts: num(p.total_efforts),
    cases_touched: num(p.cases_touched),
    weekly_recovery: arr(p.weekly_recovery).map((w) => ({
      week: String(w?.week || "").slice(0, 10),
      amount: num(w?.amount),
    })),
    outcomes: arr(p.outcomes).map((o) => ({
      outcome: String(o?.outcome || "unrecorded"),
      count: num(o?.count),
    })),
    leaderboard: arr(p.leaderboard).map((l) => ({
      person: String(l?.person || UNATTRIBUTED),
      efforts: num(l?.efforts),
      cases_touched: num(l?.cases_touched),
      calls: num(l?.calls),
      emails: num(l?.emails),
      statements: num(l?.statements),
      promises: num(l?.promises),
    })),
    past_cadence: arr(p.past_cadence).map((t) => ({
      track: String(t?.track || "Unlabelled track"),
      cases: num(t?.cases),
      balance: num(t?.balance),
    })),
    promises: normalizePromises(p),
  };
}

/**
 * 'YYYY-MM-DD' → "Aug 10", optionally "Aug 10, 2026".
 *
 * Parsed as UTC so the label cannot slide a day backwards for a browser west of
 * Greenwich — the same rule the rest of the collections date helpers follow.
 */
export function formatDayLabel(iso, { withYear = false } = {}) {
  const [y, m, d] = String(iso || "").slice(0, 10).split("-").map(Number);
  if (!y || !m || !d) return String(iso || "");
  return new Intl.DateTimeFormat("en-US", {
    timeZone: "UTC",
    month: "short",
    day: "numeric",
    ...(withYear ? { year: "numeric" } : {}),
  }).format(new Date(Date.UTC(y, m - 1, d)));
}

/** The week's Monday (from date_trunc) as an axis label: "Aug 10". */
export function formatWeekLabel(iso) {
  return formatDayLabel(iso);
}

/** Chart-ready weekly series: `{ week: "Aug 10", amount }`, order preserved. */
export function weeklySeries(perf) {
  return arr(perf?.weekly_recovery).map((w) => ({
    week: formatWeekLabel(w.week),
    amount: num(w.amount),
  }));
}

/**
 * Display labels for `collection_effort.outcome`.
 *
 * Keys are the values LogContactDialog's dispositions actually write (see
 * src/lib/collectionEffort.js), plus 'unrecorded' for the rows the RPC buckets
 * when `outcome` is null.
 */
export const OUTCOME_LABELS = {
  spoke_to_rp: "Spoke to contact",
  left_voicemail: "Left voicemail",
  no_answer: "No answer",
  payment_promised: "Payment promised",
  payment_received: "Payment received",
  disputed: "Disputed",
  refused: "Refused",
  bad_contact: "Bad contact",
  statement_sent: "Weekly statement sent",
  reminder_resent: "Reminder resent",
  other: "Other",
  unrecorded: "Not recorded",
};

/** Slice colors, keyed on the raw outcome value. */
export const OUTCOME_COLORS = {
  payment_received: "#10b981",
  payment_promised: "#f59e0b",
  spoke_to_rp: "#3b82f6",
  left_voicemail: "#8b5cf6",
  no_answer: "#94a3b8",
  disputed: "#ef4444",
  refused: "#991b1b",
  bad_contact: "#b45309",
  reminder_resent: "#a1a1aa",
  other: "#6b7280",
  unrecorded: "#cbd5e1",
};

/** "payment_promised" → "Payment promised"; unknown values humanize gracefully. */
export function outcomeLabel(outcome) {
  const key = String(outcome || "unrecorded");
  if (OUTCOME_LABELS[key]) return OUTCOME_LABELS[key];
  const words = key.replace(/_/g, " ").trim();
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : "Not recorded";
}

/** Chart-ready outcome slices: `{ key, name, value, color }`. */
export function outcomeSlices(perf) {
  return arr(perf?.outcomes)
    .filter((o) => num(o.count) > 0)
    .map((o) => ({
      key: o.outcome,
      name: outcomeLabel(o.outcome),
      value: num(o.count),
      color: OUTCOME_COLORS[o.outcome] || OUTCOME_COLORS.other,
    }));
}

/** Totals across the past-cadence tracks, for the tile's headline figures. */
export function pastCadenceTotals(perf) {
  return arr(perf?.past_cadence).reduce(
    (acc, t) => ({ cases: acc.cases + num(t.cases), balance: acc.balance + num(t.balance) }),
    { cases: 0, balance: 0 }
  );
}

// ── Reporting period ────────────────────────────────────────────────────────
// Ranges are built by string arithmetic on a Pacific `today` (todayLA()), never
// from `new Date()` month/year getters, which read the BROWSER's timezone and
// can hand back the wrong month for eight hours a day (CLAUDE.md rule 10).

export const PERIODS = [
  { value: "mtd", label: "Month to date" },
  { value: "ytd", label: "Year to date" },
];

/**
 * @param {string} period 'mtd' | 'ytd'
 * @param {string} today  'YYYY-MM-DD' in Pacific, from todayLA()
 * @returns {{start: string, end: string}} inclusive range for the RPC
 */
export function periodRange(period, today) {
  const iso = String(today || "").slice(0, 10);
  const [year, month] = iso.split("-");
  if (!year || !month) return { start: iso, end: iso };
  if (period === "ytd") return { start: `${year}-01-01`, end: iso };
  return { start: `${year}-${month}-01`, end: iso };
}
