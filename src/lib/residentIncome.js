// Resident monthly income — the shared vocabulary for a REFERENCE field.
//
// WHAT THIS IS FOR. When a resident or family says "there is no money", the
// collector needs to see, on screen, what the resident actually receives every
// month. That is the whole job: a number a human reads before a phone call.
//
// WHAT THIS IS NOT. resident.monthly_income_amount MUST NEVER feed a rate, an
// invoice, a proration, or a billing profile. Billing is
// BillingProfile x Assignment segments (CLAUDE.md §3.6) and nothing here
// participates in it. Anyone tempted to multiply by a percentage and call it a
// resident portion should add a BillingProfile instead.

const LA_TIMEZONE = "America/Los_Angeles";

/**
 * The income sources seen in practice. `value` is what the column stores
 * (lowercase, stable); `label` is the only thing a human ever sees.
 */
export const INCOME_SOURCE_OPTIONS = [
  { value: "ssi", label: "SSI" },
  { value: "ssa", label: "SSA / Social Security" },
  { value: "ssdi", label: "SSDI" },
  { value: "pension", label: "Pension" },
  { value: "va", label: "VA Benefits" },
  { value: "wages", label: "Wages" },
  { value: "family", label: "Family Contribution" },
  { value: "other", label: "Other" },
];

const INCOME_SOURCE_LABELS = Object.fromEntries(
  INCOME_SOURCE_OPTIONS.map(o => [o.value, o.label]),
);

/** Human label for a stored income_source; the raw value if it is unknown. */
export function incomeSourceLabel(value) {
  if (!value) return null;
  return INCOME_SOURCE_LABELS[value] || String(value);
}

/**
 * "$1,214" / "$1,214.50" — cents only when there are cents, because a monthly
 * benefit is usually a round figure and ".00" on every line is noise.
 * Returns null for a missing or unparseable amount, so callers can render
 * nothing rather than "$0".
 */
export function formatIncomeAmount(amount) {
  if (amount === null || amount === undefined || amount === "") return null;
  const n = Number(amount);
  if (!Number.isFinite(n)) return null;
  return n.toLocaleString("en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: Number.isInteger(n) ? 0 : 2,
    maximumFractionDigits: 2,
  });
}

/** "$1,214/mo", or null when there is no amount on file. */
export function formatMonthlyIncome(amount) {
  const money = formatIncomeAmount(amount);
  return money ? `${money}/mo` : null;
}

/**
 * True when the verification is more than 12 months old — benefit amounts move
 * every January, so a year-old figure is a number to re-check, not a fact.
 *
 * The comparison is done on Pacific calendar dates (CLAUDE.md §3.10): a UTC
 * "today" would flip the verdict for the eight hours either side of midnight
 * on the anniversary. Unset / unparseable dates are NOT stale — there is
 * nothing to re-verify until someone verifies it once.
 */
export function needsReverification(verifiedOn, today = todayInLA()) {
  if (!verifiedOn) return false;
  const day = String(verifiedOn).slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return false;
  const [y, m, d] = day.split("-").map(Number);
  // The same calendar day one year later; anything strictly before today is stale.
  const cutoff = `${String(y + 1).padStart(4, "0")}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
  return cutoff < today;
}

// Local copy of todayLA()'s rule so this module stays a leaf (no import cycle
// risk from lib -> lib). Same formatter, same timezone, same output shape.
function todayInLA() {
  return new Date().toLocaleDateString("en-CA", { timeZone: LA_TIMEZONE });
}
