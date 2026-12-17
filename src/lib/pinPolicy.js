// The app's ONE PIN: 6 digits, one per person, stored hashed in
// sensitive_doc_pin (never in user_profile). It unlocks SSNs, tax IDs,
// Administrative Personnel secrets, facility passwords, Cheema / Social
// Security Card documents and ACH / Credit Card Forms. 5 wrong tries on ANY of
// those lock all of them for 15 minutes. Set or change it in the profile
// dialog; an exec clears it from Admin Users.
//
// Server side: supabase/migrations/20261007021931_unified_six_digit_pin.sql
// (_check_sensitive_doc_pin is the one check) and 20261007222445_weak_pin_guard.sql
// (too-simple PINs refused when set). Every PIN box reads from here.
export const PIN_LENGTH = 6;

export const PIN_RE = new RegExp(`^\\d{${PIN_LENGTH}}$`);

/** Keep digits only, cut to PIN_LENGTH. For onChange handlers. */
export const pinDigits = (value) => String(value ?? "").replace(/\D/g, "").slice(0, PIN_LENGTH);

export const PIN_WRONG_LENGTH_MESSAGE = `PIN must be ${PIN_LENGTH} digits`;

// Where staff set it. Same words as the staff notice.
export const PIN_WHERE = "Profile, next to your name, bottom left";

// What every screen says to someone who has no PIN yet.
export const PIN_NOT_SET_MESSAGE =
  `Set your ${PIN_LENGTH}-digit PIN first: ${PIN_WHERE}.`;

// The rule, shown on the PIN setup screen before they submit.
export const PIN_RULE_TEXT =
  `${PIN_LENGTH} digits. Not all one number (000000), not a straight run (123456, 654321), ` +
  "not a repeating pattern (121212, 123123).";

// Shown when a PIN breaks the rule (screen check, or the server's PIN_TOO_SIMPLE).
export const PIN_TOO_SIMPLE_MESSAGE =
  "That PIN is too easy to guess. Don't use the same digit six times (000000), a straight run " +
  "(123456 or 654321), or a repeating pattern (121212, 123123). Choose a different 6-digit PIN.";

/**
 * True for a PIN the server refuses as too simple. MUST match
 * public._sensitive_doc_pin_is_weak() in 20261007222445_weak_pin_guard.sql;
 * both are tested against supabase/tests/one_pin/weak_pin_examples.json.
 *   all one digit, repeating pair (121212), repeating triple (123123),
 *   straight run up or down, including only the wrap-arounds 567890 / 098765.
 */
export function isWeakPin(pin) {
  const p = String(pin ?? "");
  if (!PIN_RE.test(p)) return false;
  return /^(\d)\1{5}$/.test(p)
    || /^(\d\d)\1\1$/.test(p)
    || /^(\d{3})\1$/.test(p)
    || "01234567890".includes(p)
    || "09876543210".includes(p);
}

/**
 * The locked documents a Team Lead (compliance_manager) and Home Director may open with the PIN:
 * the ones that carry an SSN. Owner decision 2026-12-11. The bank / card ones
 * (resident ach_cc_form, staff ach) opened to her 2026-12-17 (owner decision). Staff passport and
 * photo ID added 2026-12-16 (owner decision).
 *
 * SQL twin: public.can_open_pin_locked_doc() in
 * the newest migration that redefines it (20261217030000_team_lead_home_director_ach_forms.sql). Change both
 * together; teamLeadDocTypes.test.js fails if they differ.
 */
export const TEAM_LEAD_DOC_TYPES = ["social_security_card", "cheema_packet", "w9", "passport", "photo_id", "ach", "ach_cc_form"];

/**
 * Can this person open PIN-locked DOCUMENTS (any type)?
 *
 * `sensitive_doc_pin_status()` returns two flags (migration
 * 20261211060758): `can_access` = documents OR SSN (the SSN / credential
 * screens and setting the one PIN), `can_access_docs` = the document
 * allow-list ONLY. A Team Lead has `can_access` true and `can_access_docs`
 * false. Before that migration the field is absent and `can_access` still
 * meant documents, so fall back to it. For a screen about ONE document type use
 * canOpenLockedDocType().
 */
export function canOpenLockedDocs(status) {
  if (!status) return false;
  return (status.can_access_docs ?? status.can_access) === true;
}

/**
 * Can this person open a locked document of this type? The allow-list seats open
 * every type; a Team Lead (SSN PIN, not the allow-list) opens only
 * TEAM_LEAD_DOC_TYPES. The server decides again on every call
 * (can_open_pin_locked_doc), so this only keeps a PIN box off screens that
 * would refuse.
 */
export function canOpenLockedDocType(status, docType) {
  if (!status) return false;
  if (canOpenLockedDocs(status)) return true;
  return status.can_access === true && TEAM_LEAD_DOC_TYPES.includes(docType);
}
