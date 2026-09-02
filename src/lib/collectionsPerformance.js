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
 * PAST DUE vs NOT YET DUE
 * `outstanding_balance` counts PAST-DUE cases only. It used to include the 24
 * cases whose aging_bucket is 'current' — open balances whose invoices simply
 * have not come due — which inflated it by $138,539 (21%) and made it useless
 * for tracking whether collections was improving. Those cases are still real
 * money and are reported alongside it as `not_yet_due_balance` /
 * `not_yet_due_cases`, never folded back into one number.
 *
 * WHAT SURVIVES HERE
 * Presentation only, over the jsonb the RPC returns: default the shape so a
 * partial payload cannot crash a chart, coerce numerics that arrive as strings,
 * and turn machine values into labels (`payment_promised` → "Payment promised",
 * a week's Monday `2026-08-10` → "Aug 10"). Pure functions, no fetching.
 *
 * ATTRIBUTION
 * The leaderboard is keyed on `collection_effort.performed_by`, a TEXT display
 * name, because that is the only attribution the data actually carries. There is
 * no way to attribute a PAYMENT to a person, so recovery is a company-level
 * figure and never appears in a per-person row. `performed_by` is empty on 42
 * efforts logged before attribution was enforced; the RPC surfaces those as the
 * person "Unattributed", which is real data and must be rendered, not dropped.
 */

import { PAST_DUE_BUCKETS, isCurrentBucket, agingBucketLabel } from "@/lib/collectionsAging";

/** The person bucket the RPC uses for efforts logged with no `performed_by`. */
export const UNATTRIBUTED = "Unattributed";

/** Tooltip shown against the Unattributed row. */
export const UNATTRIBUTED_NOTE = "Logged before contact attribution was enforced";

/** Bucket name for an aging row the RPC returns with no `bucket` value. */
export const UNBUCKETED = "unbucketed";

/** Empty payload — the shape every consumer can render without guarding. */
export const EMPTY_PERFORMANCE = {
  total_recovered: 0,
  active_cases: 0,
  closed_cases: 0,
  outstanding_balance: 0,
  not_yet_due_balance: 0,
  not_yet_due_cases: 0,
  total_efforts: 0,
  cases_touched: 0,
  weekly_recovery: [],
  outcomes: [],
  leaderboard: [],
  past_cadence: [],
  aging: [],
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
 * Normalize the RPC's jsonb into a fully-defaulted, numerically-typed object.
 *
 * Supabase hands a jsonb-returning RPC back as the object itself; a null result
 * (or a shape missing a key) must still render as zeros rather than throwing.
 */
export function normalizePerformance(raw) {
  const p = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  return {
    total_recovered: num(p.total_recovered),
    active_cases: num(p.active_cases),
    closed_cases: num(p.closed_cases),
    outstanding_balance: num(p.outstanding_balance),
    not_yet_due_balance: num(p.not_yet_due_balance),
    not_yet_due_cases: num(p.not_yet_due_cases),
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
      promises: num(l?.promises),
    })),
    past_cadence: arr(p.past_cadence).map((t) => ({
      track: String(t?.track || "Unlabelled track"),
      cases: num(t?.cases),
      balance: num(t?.balance),
    })),
    aging: arr(p.aging).map((a) => ({
      bucket: String(a?.bucket || UNBUCKETED),
      cases: num(a?.cases),
      balance: num(a?.balance),
    })),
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

// ── Aging ───────────────────────────────────────────────────────────────────
// `outstanding_balance` is PAST DUE ONLY — the RPC excludes cases whose
// aging_bucket is 'current'. Those are reported separately as
// `not_yet_due_balance` / `not_yet_due_cases`, and the `aging` array carries the
// per-bucket split. Never add the two together into one "outstanding" figure:
// that is the 21% overstatement ($792,917 against a real $654,378) this split
// exists to remove, and the same rule `splitCasesByDueness` enforces on the
// worklist side.

/**
 * Bucket render order, youngest debt first: 0-30 → 120+.
 *
 * Derived from PAST_DUE_BUCKETS (which is worst-first, for sorting) so the two
 * cannot drift apart. 'current' is deliberately absent — it is appended last by
 * `agingRows` and rendered apart from the past-due buckets.
 */
export const AGING_DISPLAY_ORDER = [...PAST_DUE_BUCKETS].reverse();

/**
 * The `aging` array as ordered, labelled rows.
 *
 * Ordering is by AGING_DISPLAY_ORDER, then any bucket value the client does not
 * know, then 'current' last. Buckets the RPC omitted are NOT filled in with
 * zero rows — an absent bucket means the RPC reported nothing there, and
 * inventing a $0 row would claim knowledge of a bucket the payload never
 * mentioned. Rows carry `isCurrent` so the caller can separate the not-yet-due
 * row visually instead of listing it as another stage of delinquency.
 *
 * @returns {Array<{bucket: string, label: string, cases: number, balance: number, isCurrent: boolean}>}
 */
export function agingRows(perf) {
  const rows = arr(perf?.aging).map((a) => {
    const bucket = String(a?.bucket || UNBUCKETED);
    return {
      bucket,
      // Unknown bucket values render as themselves (agingBucketLabel's neutral
      // fallback); only the sentinel for a bucket-less row gets a written label.
      label: bucket === UNBUCKETED ? "Unbucketed" : agingBucketLabel(bucket) || "Unbucketed",
      cases: num(a?.cases),
      balance: num(a?.balance),
      isCurrent: isCurrentBucket(bucket),
    };
  });

  const rank = (row) => {
    if (row.isCurrent) return AGING_DISPLAY_ORDER.length + 1;
    const i = AGING_DISPLAY_ORDER.indexOf(row.bucket);
    return i === -1 ? AGING_DISPLAY_ORDER.length : i;
  };

  return rows
    .map((row, i) => ({ row, rank: rank(row), i }))
    .sort((a, b) => a.rank - b.rank || a.i - b.i)
    .map(({ row }) => row);
}

/** Cases + balance across the past-due buckets only ('current' excluded). */
export function agingPastDueTotals(perf) {
  return agingRows(perf)
    .filter((r) => !r.isCurrent)
    .reduce(
      (acc, r) => ({ cases: acc.cases + r.cases, balance: acc.balance + r.balance }),
      { cases: 0, balance: 0 }
    );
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
