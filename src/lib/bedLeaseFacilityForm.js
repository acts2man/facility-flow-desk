// Edit-form contract for a bed-lease home (`bed_lease_facility`).
//
// Pure helpers, kept out of the dialog so the rules are unit-testable and so
// the add form on /bed-lease and the edit form on the detail page can't drift
// apart silently.
//
// SEVEN COLUMNS ARE NOT NULL in Postgres: name, address, city, state, zip,
// phone, facility_number. (`state` carries a 'CA' default, but a DEFAULT only
// applies on INSERT — an UPDATE that writes an empty string or null still
// lands, storing blank or raising 23502.) Blanking one from the UI would take
// out the home's identity on every screen that renders it, so the form rejects
// it before the write. Everything else on the record is nullable and may be
// cleared.

import { emailError } from "@/lib/emailValidation";

/** NOT NULL columns — a save may never blank these. */
export const REQUIRED_FIELDS = [
  "name",
  "address",
  "city",
  "state",
  "zip",
  "phone",
  "facility_number",
];

/** Nullable columns the edit form owns. Blank clears them (written as null). */
export const OPTIONAL_FIELDS = [
  "licensee_name",
  "contact_person",
  "contact_email",
  "notes",
];

/** Every field the edit form writes back. */
export const EDITABLE_FIELDS = [...REQUIRED_FIELDS, ...OPTIONAL_FIELDS];

/** Inline copy for a blanked NOT NULL field. */
export const REQUIRED_ERROR_MESSAGE = "Required";

/**
 * Seed form state from a bed_lease_facility record. Absent columns become ""
 * so every input stays controlled.
 */
export function bedLeaseFacilityFormValues(facility) {
  const values = {};
  for (const field of EDITABLE_FIELDS) {
    values[field] = facility?.[field] ?? "";
  }
  return values;
}

/**
 * Validate a form. Returns a { field: message } map — empty when the form is
 * clean. Whitespace-only counts as blank, so " " can't slip past a NOT NULL.
 */
export function validateBedLeaseFacilityForm(form) {
  const errors = {};
  for (const field of REQUIRED_FIELDS) {
    if (!String(form?.[field] ?? "").trim()) errors[field] = REQUIRED_ERROR_MESSAGE;
  }
  const email = emailError(form?.contact_email);
  if (email) errors.contact_email = email;
  return errors;
}

/**
 * Build the update payload: trimmed values for the required columns, trimmed
 * or null for the optional ones. Only the fields the form owns are included —
 * outreach_status, capacity, languages_spoken and the rest of the record are
 * never touched by an edit.
 *
 * Call only on a form that validated; a blank required field would otherwise
 * be handed straight to Postgres.
 */
export function bedLeaseFacilityUpdatePayload(form) {
  const payload = {};
  for (const field of REQUIRED_FIELDS) {
    payload[field] = String(form?.[field] ?? "").trim();
  }
  for (const field of OPTIONAL_FIELDS) {
    const trimmed = String(form?.[field] ?? "").trim();
    payload[field] = trimmed === "" ? null : trimmed;
  }
  return payload;
}
