/**
 * Shared presentation + ordering rules for `collection_case.aging_bucket`.
 *
 * The bucket set is: 'current', '0-30', '31-60', '61-90', '91-120', '120+'.
 *
 * 'current' is NOT an aging bucket in the collections sense — it means the
 * resident carries an open balance but nothing is actually past due yet
 * (every open invoice is still inside its payer's net terms + grace period).
 * It must therefore render NEUTRAL (slate), never amber/orange/red, and it
 * must never be mixed into a "past due" total or sorted alongside genuinely
 * delinquent cases.
 *
 * Every consumer should read its badge classes / weights from here instead of
 * hardcoding a bucket map, so an unrecognized bucket value degrades to the
 * neutral treatment rather than falling through to a warning/destructive one.
 */

export const AGING_BUCKET_CURRENT = "current";

/** Past-due buckets, most delinquent first. Excludes 'current' by design. */
export const PAST_DUE_BUCKETS = ["120+", "91-120", "61-90", "31-60", "0-30"];

/** Every bucket the DB can emit, worst → best. */
export const ALL_AGING_BUCKETS = [...PAST_DUE_BUCKETS, AGING_BUCKET_CURRENT];

export const AGING_BUCKET_LABELS = {
  current:  "Current",
  "0-30":   "0-30",
  "31-60":  "31-60",
  "61-90":  "61-90",
  "91-120": "91-120",
  "120+":   "120+",
};

/**
 * Badge classes. 'current' shares the muted/neutral family used by low-priority
 * and inactive badges elsewhere in the app — it is explicitly NOT a warning.
 */
const NEUTRAL_BADGE = "bg-slate-100 text-slate-600 border-slate-200";

export const AGING_BUCKET_BADGE = {
  current:  NEUTRAL_BADGE,
  "0-30":   "bg-yellow-50 text-yellow-700 border-yellow-200",
  "31-60":  "bg-orange-50 text-orange-700 border-orange-200",
  "61-90":  "bg-orange-100 text-orange-800 border-orange-300",
  "91-120": "bg-red-50 text-red-700 border-red-200",
  "120+":   "bg-red-100 text-red-800 border-red-300",
};

/**
 * Sort weight for past-due buckets. 'current' is deliberately absent — callers
 * must tier it out separately (see `isCurrentBucket`) so that it sorts to the
 * bottom of a worklist regardless of priority, follow-up date, or balance.
 */
export const AGING_BUCKET_WEIGHT = {
  "120+":   6,
  "91-120": 5,
  "61-90":  4,
  "31-60":  3,
  "0-30":   2,
};

/** Dropdown options for an aging filter, including 'current'. */
export const AGING_FILTER_OPTIONS = [
  { value: "all",     label: "All ages" },
  { value: "120+",    label: "120+" },
  { value: "91-120",  label: "91-120" },
  { value: "61-90",   label: "61-90" },
  { value: "31-60",   label: "31-60" },
  { value: "0-30",    label: "0-30" },
  { value: "current", label: "Current (not yet due)" },
];

export function isCurrentBucket(bucket) {
  return String(bucket || "").trim().toLowerCase() === AGING_BUCKET_CURRENT;
}

/** True when the case actually has something past due. */
export function isPastDueBucket(bucket) {
  return !!bucket && !isCurrentBucket(bucket);
}

export function agingBucketLabel(bucket) {
  if (!bucket) return "";
  return AGING_BUCKET_LABELS[bucket] || (isCurrentBucket(bucket) ? "Current" : String(bucket));
}

/** Neutral fallback on purpose: an unknown bucket must not look like an alarm. */
export function agingBucketBadgeClass(bucket) {
  return AGING_BUCKET_BADGE[bucket] || NEUTRAL_BADGE;
}

/** Weight for sorting past-due cases. 'current' and unknowns score 0. */
export function agingBucketWeight(bucket) {
  return AGING_BUCKET_WEIGHT[bucket] || 0;
}

/**
 * Split a set of collection cases into past-due vs not-yet-due, with summed
 * balances for each side. Callers must never present the combined sum as a
 * single "total balance" — overdue money and not-yet-due money are different
 * numbers and mixing them overstates collectible AR.
 */
export function splitCasesByDueness(cases = []) {
  const pastDue = [];
  const notYetDue = [];
  for (const c of cases) {
    (isCurrentBucket(c.aging_bucket) ? notYetDue : pastDue).push(c);
  }
  const sum = (rows) => Math.round(rows.reduce((s, c) => s + (c.balance_due || 0), 0) * 100) / 100;
  return {
    pastDueCases: pastDue,
    notYetDueCases: notYetDue,
    pastDueCount: pastDue.length,
    notYetDueCount: notYetDue.length,
    pastDueBalance: sum(pastDue),
    notYetDueBalance: sum(notYetDue),
  };
}
