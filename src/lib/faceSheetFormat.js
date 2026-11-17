import { contactTypeLabel } from "@/lib/residentContactTypes";

// Pure formatting helpers for the Resident Face Sheet (src/pages/ResidentFaceSheet.jsx).
//
// TIMEZONE RULE — the fields these format (date_of_birth, move_in_date,
// insurance_start_date, insurance_expiration_date) are Postgres `date` columns:
// plain calendar dates with NO instant attached. Running one through
// `new Date(...)` parses it as UTC midnight, which renders as the PREVIOUS day
// for a Pacific reader. These helpers therefore read the literal Y-M-D parts and
// never construct a Date from the value, never call a timezone converter, and
// never use the endsWith("Z") / includes("+") normalizer that exists elsewhere
// in this repo for timestamptz values — that guard is wrong for column-backed
// calendar dates.

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

const DATE_PARTS = /^(\d{4})-(\d{2})-(\d{2})/;

/**
 * Format a plain calendar date ("YYYY-MM-DD") as "Mon D, YYYY".
 *
 * @param {string|null|undefined} value
 * @returns {string|null} null when empty/unparseable, so callers render their
 *   own "Not on file" treatment rather than a blank space.
 */
export function formatPlainDate(value) {
  const m = DATE_PARTS.exec(String(value ?? "").trim());
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  return `${MONTHS[month - 1]} ${day}, ${year}`;
}

/**
 * Age in whole years from a plain date of birth, as of the calendar date
 * `asOf` ("YYYY-MM-DD" — callers pass todayLA() so "today" is Pacific).
 * String-part math only; see the timezone note above.
 *
 * @param {string|null|undefined} dob
 * @param {string} asOf
 * @returns {number|null} null when either date is missing/unparseable or the
 *   result is outside a plausible human range.
 */
export function calcAgePlain(dob, asOf) {
  const b = DATE_PARTS.exec(String(dob ?? "").trim());
  const t = DATE_PARTS.exec(String(asOf ?? "").trim());
  if (!b || !t) return null;
  const [by, bm, bd] = [Number(b[1]), Number(b[2]), Number(b[3])];
  const [ty, tm, td] = [Number(t[1]), Number(t[2]), Number(t[3])];
  let age = ty - by;
  if (tm < bm || (tm === bm && td < bd)) age -= 1;
  if (age < 0 || age > 130) return null;
  return age;
}

/**
 * Display name for an insurance policy. `policy_name_custom` stands in when
 * policy_name is the literal "Other" or is blank — the same resolution the
 * Insurance tab uses (InsuranceTab.jsx / InsuranceWorkflowPanel.jsx).
 *
 * @param {{policy_name?: string, policy_name_custom?: string}|null} policy
 * @returns {string|null}
 */
export function policyDisplayName(policy) {
  const name = (policy?.policy_name || "").trim();
  if (!name || name === "Other") return (policy?.policy_name_custom || "").trim() || null;
  return name;
}

/**
 * Rows for the face sheet's Additional Contacts table (resident_contact).
 * Copies only the five printed fields, so a contact's notes can never reach
 * the printed sheet. Oldest contact first.
 *
 * @param {Array<object>|null|undefined} contacts
 * @returns {Array<{id, name, relationship, type, phone, email}>}
 */
export function faceSheetContactRows(contacts) {
  if (!Array.isArray(contacts)) return [];
  return contacts
    .filter(Boolean)
    .slice()
    .sort((a, b) => String(a.created_at || "").localeCompare(String(b.created_at || "")))
    .map(c => ({
      id: c.id,
      name: c.name || null,
      relationship: c.relationship || null,
      type: contactTypeLabel(c.type) || null,
      phone: c.phone || null,
      email: c.email || null,
    }));
}
