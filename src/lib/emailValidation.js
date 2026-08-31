// Shared email-format check for the two contact fields that invoices are
// actually sent to: resident.responsible_party_email and
// billing_profile.billing_contact_email.
//
// Some existing records carry free-text notes in these columns (e.g. a payment
// instruction typed where an address belonged). Validation is applied ON SAVE
// ONLY — nothing here reads or rewrites stored data, and no bulk clean-up is
// performed. A blank value stays legal: these fields are optional.
//
// Same permissive shape the app already uses in src/lib/paymentReceipt.js —
// one "@", no whitespace, a dot in the domain. Deliberately not RFC-5322: the
// goal is to catch prose, not to adjudicate exotic-but-valid addresses.
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** The inline error copy shown on a rejected save. */
export const EMAIL_ERROR_MESSAGE = "Enter a valid email address, or leave blank";

/** True when `value` is blank/absent or parses as an email address. */
export function isBlankOrValidEmail(value) {
  const trimmed = (value ?? "").toString().trim();
  if (!trimmed) return true;
  return EMAIL_RE.test(trimmed);
}

/** EMAIL_ERROR_MESSAGE when `value` is present but not an email, else null. */
export function emailError(value) {
  return isBlankOrValidEmail(value) ? null : EMAIL_ERROR_MESSAGE;
}
