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
  AVFS: "a_voice_for_seniors",
  // Anthem Blue Cross Community Supports, Recuperative Care (contract held directly with Anthem, NOT MasterCare).
  ANTHEM_RECUP: "anthem_recuperative",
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
export const isAVoiceForSeniors = (a) => getCanonical(a) === PAYER_CANONICAL.AVFS;
export const isAnthemRecup = (a) => getCanonical(a) === PAYER_CANONICAL.ANTHEM_RECUP;

// Short customer-facing BRAND label for a payer, dispatched off the canonical
// (the same signal invoices use) — never the raw alias variant. Both MasterCare
// Long-Term and Recuperative read "MasterCare"; both Private Pay aliases read
// "Private Pay". Used by the resident statement's payer disambiguation.
export function payerBrandLabel(alias) {
  if (isMasterCare(alias)) return "MasterCare";
  if (isPrivatePay(alias)) return "Private Pay";
  if (isCalAIM(alias)) return "CalAIM";
  if (isASC(alias)) return "ASC";
  if (isILS(alias)) return "ILS";
  if (isKaiser(alias)) return "Kaiser";
  if (isSutter(alias)) return "Sutter";
  if (isAlta(alias)) return "Alta";
  if (isCharity(alias)) return "Charity";
  if (isAVoiceForSeniors(alias)) return "A Voice for Seniors";
  // Unknown payer: clean the raw alias (drop any "(variant)" parenthetical).
  return String(alias?.alias || "")
    .replace(/\s*\(.*?\)\s*/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

// Single source of truth for rate_type stamping (mirrors ActivationWizard).
// Only MasterCare Recuperative and A Voice for Seniors (its form lists the days
// and a per-day rate) bill on a true DAILY rate. EVERY other payer —
// including CalAIM, MC Long-Term, Kaiser, Sutter, ILS, Alta, Private Pay, and
// Charity — bills on a flat MONTHLY rate. billing_type="usage_based" governs
// hold/absence adjustments, NOT rate granularity; never derive rate_type from
// it ("usage_based ⇒ daily" 31x-overbills the monthly payers).
export const isDailyRateAlias = (a) => isMCRecup(a) || isAVoiceForSeniors(a);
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
  a_voice_for_seniors: PAYER_CANONICAL.AVFS,
  "a voice for seniors": PAYER_CANONICAL.AVFS,
  avfs: PAYER_CANONICAL.AVFS,
};

export function findAliasByPayerText(payerText, payerAliases) {
  if (!payerText || !Array.isArray(payerAliases) || payerAliases.length === 0) return null;
  const key = payerText.trim().toLowerCase();
  const canonical = PAYER_TEXT_TO_CANONICAL[key];
  if (!canonical) return null;
  return payerAliases.find((a) => getCanonical(a) === canonical) || null;
}

// ── Intake-checklist primary/secondary detection ──────────────────────────
// "Secondary" payers are resident-contribution payers that sit alongside a
// primary payer (the primary covers the bulk of the bill; the secondary covers
// the resident's portion or a charity subsidy). These are exactly the
// Private Pay (Resident's Portion) and Charity aliases.
//
// NOTE ON CANONICAL VALUES: the build spec referenced literal canonicals
// 'private_pay_residents_portion' and 'charity', but the canonical source of
// truth above defines these as PRIVATE_PAY_RESIDENT ("private_pay") and
// CHARITY ("charity_subsidy"). To stay correct against real PayerAlias.canonical
// data we bind to the existing predicates (isPrivatePayResident / isCharity)
// rather than re-hardcoding the spec's strings, per FILE 1's "reuse the existing
// predicates" instruction.
export const isSecondaryAlias = (a) => isPrivatePayResident(a) || isCharity(a);

// Primary = a real alias that is NOT one of the secondary "resident portion" payers.
export const isPrimaryAlias = (a) => !!a && !isSecondaryAlias(a);

// Resolve the PayerAlias record backing a billing profile, given a list of aliases.
export function aliasForProfile(profile, aliases) {
  if (!profile || !Array.isArray(aliases)) return null;
  return aliases.find((x) => x && x.id === profile.payer_alias_id) || null;
}

// Among status==='active' profiles whose alias is a PRIMARY payer, prefer the
// one flagged is_primary===true, else the first. Secondary-alias profiles are
// excluded so a resident's-portion profile is never mistaken for the primary.
export function getPrimaryProfile(profiles, aliases) {
  if (!Array.isArray(profiles)) return null;
  const candidates = profiles.filter(
    (p) => p && p.status === "active" && isPrimaryAlias(aliasForProfile(p, aliases)),
  );
  return candidates.find((p) => p.is_primary === true) || candidates[0] || null;
}

// First status==='active' profile whose alias is a SECONDARY ("resident portion") payer.
export function getSecondaryProfile(profiles, aliases) {
  if (!Array.isArray(profiles)) return null;
  return (
    profiles.find(
      (p) => p && p.status === "active" && isSecondaryAlias(aliasForProfile(p, aliases)),
    ) || null
  );
}

// NOTE: isPrivatePayFull is already exported above (canonical
// PRIVATE_PAY_FULL = "private_pay_full_private_pay"), a distinct canonical from
// the resident's-portion private pay. The intake checklist reuses it directly —
// no TODO needed, no fallback-to-false required.

// True when ANY of the resident's billing profiles is active and backed by a
// MasterCare alias (Long-Term or Recuperative), primary or not. Drives the
// "MasterCare Care Navigator" header card. Dispatches off the alias canonical;
// only when a profile has no resolvable alias does it fall back to the
// profile's payer_name text.
export function hasActiveMasterCareProfile(profiles, aliases) {
  if (!Array.isArray(profiles)) return false;
  return profiles.some((p) => {
    if (!p || p.status !== "active") return false;
    const alias = aliasForProfile(p, aliases);
    if (alias) return isMasterCare(alias);
    return /mastercare/i.test(String(p.payer_name || "").replace(/\s+/g, ""));
  });
}
