// ── Payer authorization periods (billing_profile.authorization_*) ────────────
//
// Some payers authorize a resident for a FIXED WINDOW and stop paying the day
// it lapses. Those windows have to be captured at profile-setup time or the
// first anyone hears about an expiry is a rejected invoice — so for those
// payers the dates are REQUIRED, not optional.
//
// This module is the single source of truth for three questions every
// authorization editor asks:
//   1. Which of the two date fields does this payer even have?
//   2. Which of them must be filled in before the profile can be saved?
//   3. What are they called on screen?
//
// Dispatch is by PayerAlias.canonical (see src/lib/payerCanonical.js) — never a
// substring match on the alias name, and never `billing_type`.
//
// ── WHY MASTERCARE IS SPLIT ──────────────────────────────────────────────────
// The two MasterCare aliases look alike and behave oppositely here:
//
//   • mastercare_long_term is authorized by an SBA. AN SBA HAS NO EXPIRATION
//     DATE AND IS NEVER RENEWED. Only the start date is recorded; the end-date
//     field is not shown, and no expiry badge, renewal prompt or
//     "renewal_period_months" auto-derivation applies to it.
//
//   • mastercare_recuperative DOES carry an end date, and it is not an
//     authorization expiry at all — it is the 90-DAY RECUPERATIVE STOP DATE,
//     read by the `recuperative_stop_date()` Postgres function that caps the
//     program. Hiding or clearing it would uncap live billing, so it stays
//     visible AND required.
//
// If you are here to "clean up SBA expirations", the recuperative end date is
// not one. Leave it alone.

import { getCanonical } from "./payerCanonical";

export const AUTH_START_LABEL = "Authorization start date";
export const AUTH_END_LABEL = "Authorization end date";
export const AUTH_SBA_START_LABEL = "SBA authorization start date";
export const AUTH_REFERENCE_LABEL = "Authorization / LOA number";

// Payers with no authorization concept at all — the resident (or a charity
// subsidy) simply pays. Both date fields are hidden.
const NO_AUTHORIZATION = new Set([
  "private_pay",
  "private_pay_full_private_pay",
  "charity_subsidy",
]);

// Authorized by a document that does not expire (the MasterCare SBA). Start
// date only.
const START_DATE_ONLY = new Set(["mastercare_long_term"]);

// Ongoing approval with no end date (owner decision 2026-12-28), but not an SBA.
const ONGOING_APPROVAL = new Set(["a_voice_for_seniors"]);

// Payers that authorize a bounded window. BOTH dates are required — this is the
// enforcement the module exists for.
const WINDOWED = new Set([
  "mastercare_recuperative",
  "ils",
  "asc",
  "calaim",
  "alta",
  "kaiser",
  "sutter",
]);

/**
 * How the authorization fields behave for a given PayerAlias.
 *
 * An alias this module has no rule for (a new canonical, or no alias selected
 * yet) falls back to "show both, and require them only if the alias itself says
 * authorization is required" — so a payer flagged `authorization_required` in
 * the database is enforced from the moment it is flagged, with no code change.
 *
 * @param {object|null|undefined} alias PayerAlias row
 * @returns {{
 *   canonical: string,
 *   showStart: boolean, showEnd: boolean, showReference: boolean,
 *   startRequired: boolean, endRequired: boolean,
 *   startLabel: string, endLabel: string, referenceLabel: string,
 *   note: string|null,
 * }}
 */
export function authorizationPolicy(alias) {
  const canonical = getCanonical(alias);
  const aliasRequires = alias?.authorization_required === true;
  const base = {
    canonical,
    showReference: true,
    startLabel: AUTH_START_LABEL,
    endLabel: AUTH_END_LABEL,
    referenceLabel: AUTH_REFERENCE_LABEL,
    note: null,
  };

  if (NO_AUTHORIZATION.has(canonical)) {
    return {
      ...base,
      showStart: false,
      showEnd: false,
      showReference: false,
      startRequired: false,
      endRequired: false,
    };
  }

  if (START_DATE_ONLY.has(canonical)) {
    return {
      ...base,
      showStart: true,
      showEnd: false,
      startRequired: aliasRequires,
      endRequired: false,
      startLabel: AUTH_SBA_START_LABEL,
      note: "An SBA has no expiration date and is never renewed — only the start date is recorded.",
    };
  }

  if (ONGOING_APPROVAL.has(canonical)) {
    return {
      ...base,
      showStart: true,
      showEnd: false,
      startRequired: aliasRequires,
      endRequired: false,
      note: "This approval is ongoing, so only the start date is recorded.",
    };
  }

  if (WINDOWED.has(canonical)) {
    return {
      ...base,
      showStart: true,
      showEnd: true,
      startRequired: true,
      endRequired: true,
      note:
        canonical === "mastercare_recuperative"
          ? "The end date is the 90-day recuperative stop date — the billing engine reads it to cap the program."
          : "This payer authorizes a fixed window. Billing stops when it lapses, so both dates are required.",
    };
  }

  return {
    ...base,
    showStart: true,
    showEnd: true,
    startRequired: aliasRequires,
    endRequired: aliasRequires,
  };
}

/** True when this payer requires an authorization window to be recorded. */
export function requiresAuthorizationDates(alias) {
  const p = authorizationPolicy(alias);
  return p.startRequired || p.endRequired;
}

/**
 * Blocking, field-level validation for an authorization editor.
 *
 * Both dates are plain 'YYYY-MM-DD' strings, so the lexicographic comparison
 * below is date-correct and timezone-free.
 *
 * @param {{authorization_start_date?: string, authorization_exp_date?: string}} values
 * @param {ReturnType<typeof authorizationPolicy>} policy
 * @returns {Record<string, string>} field name → message ({} when valid)
 */
export function validateAuthorizationDates(values, policy) {
  const errors = {};
  const start = (values?.authorization_start_date || "").trim();
  const end = (values?.authorization_exp_date || "").trim();

  if (policy.showStart && policy.startRequired && !start) {
    errors.authorization_start_date = `${policy.startLabel} is required for this payer.`;
  }
  if (policy.showEnd && policy.endRequired && !end) {
    errors.authorization_exp_date = `${policy.endLabel} is required for this payer.`;
  }
  // Ordering is checked whenever both are present, required or not.
  if (policy.showEnd && start && end && end <= start) {
    errors.authorization_exp_date = `${policy.endLabel} must be after the start date.`;
  }
  return errors;
}
