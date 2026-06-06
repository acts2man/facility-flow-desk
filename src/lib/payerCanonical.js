// Canonical PayerAlias identifiers — single source of truth for payer-type
// dispatch. Mirrors the TARGET_SPEC in
// base44/functions/verifyPayerAliasConfig/entry.ts.
//
// Use these constants and predicates instead of substring includes() checks.
// Substring matching let ILS/ASC/CalAIM/Charity fall through every render
// branch in Step 2 of the activation wizard, breaking rate entry and
// downstream validation. Canonical-equality dispatch turns the next missing
// alias into a fail-fast warning rather than a silent null render.

export const PAYER_CANONICAL = Object.freeze({
  MC_RECUP: "mastercare_recuperative",
  MC_LONG_TERM: "mastercare_long_term",
  PRIVATE_PAY_FULL: "private_pay_full_private_pay",
  PRIVATE_PAY_RESIDENT: "private_pay",
  ASC: "asc",
  ILS: "ils",
  KAISER: "kaiser",
  SUTTER: "sutter",
  CALAIM: "calaim",
  ALTA: "alta",
  CHARITY: "charity_subsidy",
});

export function getCanonical(alias) {
  return alias?.canonical?.toLowerCase() || "";
}

export const isMCRecup = (a) => getCanonical(a) === PAYER_CANONICAL.MC_RECUP;
export const isMCLongTerm = (a) => getCanonical(a) === PAYER_CANONICAL.MC_LONG_TERM;
export const isMasterCare = (a) => isMCRecup(a) || isMCLongTerm(a);
export const isPrivatePayFull = (a) => getCanonical(a) === PAYER_CANONICAL.PRIVATE_PAY_FULL;
export const isPrivatePayResident = (a) => getCanonical(a) === PAYER_CANONICAL.PRIVATE_PAY_RESIDENT;
export const isPrivatePay = (a) => isPrivatePayFull(a) || isPrivatePayResident(a);
export const isASC = (a) => getCanonical(a) === PAYER_CANONICAL.ASC;
export const isILS = (a) => getCanonical(a) === PAYER_CANONICAL.ILS;
export const isKaiser = (a) => getCanonical(a) === PAYER_CANONICAL.KAISER;
export const isSutter = (a) => getCanonical(a) === PAYER_CANONICAL.SUTTER;
export const isCalAIM = (a) => getCanonical(a) === PAYER_CANONICAL.CALAIM;
export const isAlta = (a) => getCanonical(a) === PAYER_CANONICAL.ALTA;
export const isCharity = (a) => getCanonical(a) === PAYER_CANONICAL.CHARITY;

// Single source of truth for rate_type stamping (mirrors ActivationWizard).
// Only MasterCare Recuperative bills on a true DAILY rate. EVERY other payer —
// including CalAIM, MC Long-Term, Kaiser, Sutter, ILS, Alta, Private Pay, and
// Charity — bills on a flat MONTHLY rate. billing_type="usage_based" governs
// hold/absence adjustments, NOT rate granularity; never derive rate_type from
// it ("usage_based ⇒ daily" 31x-overbills the monthly payers).
export const isDailyRateAlias = (a) => isMCRecup(a);
export const rateTypeForAlias = (a) => (isDailyRateAlias(a) ? "daily" : "monthly");

// Auto-select on lead conversion: map free-text payer_type_confirmed (from the
// pre-assessment form) to a canonical id. Handles both legacy enum values
// (PAYER_TYPE_TO_CANONICAL keys in billingProfileDefaults.js) and free-form
// text the placement coordinator may type.
const PAYER_TEXT_TO_CANONICAL = {
  mastercare_long_term: PAYER_CANONICAL.MC_LONG_TERM,
  mastercare_recuperative: PAYER_CANONICAL.MC_RECUP,
  "mc long term": PAYER_CANONICAL.MC_LONG_TERM,
  "mc long-term": PAYER_CANONICAL.MC_LONG_TERM,
  "mc recuperative": PAYER_CANONICAL.MC_RECUP,
  "mc recup": PAYER_CANONICAL.MC_RECUP,
  mastercare: PAYER_CANONICAL.MC_LONG_TERM,
  privatepay: PAYER_CANONICAL.PRIVATE_PAY_FULL,
  "private pay": PAYER_CANONICAL.PRIVATE_PAY_FULL,
  private_pay: PAYER_CANONICAL.PRIVATE_PAY_FULL,
  kaiser: PAYER_CANONICAL.KAISER,
  sutter: PAYER_CANONICAL.SUTTER,
  alta: PAYER_CANONICAL.ALTA,
  asc: PAYER_CANONICAL.ASC,
  ils: PAYER_CANONICAL.ILS,
  calaim: PAYER_CANONICAL.CALAIM,
  charity: PAYER_CANONICAL.CHARITY,
  charity_subsidy: PAYER_CANONICAL.CHARITY,
  subsidy: PAYER_CANONICAL.CHARITY,
};

export function findAliasByPayerText(payerText, payerAliases) {
  if (!payerText || !Array.isArray(payerAliases) || payerAliases.length === 0) return null;
  const key = payerText.trim().toLowerCase();
  const canonical = PAYER_TEXT_TO_CANONICAL[key];
  if (!canonical) return null;
  return payerAliases.find((a) => getCanonical(a) === canonical) || null;
}
