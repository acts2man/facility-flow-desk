// Appointment type helpers for resident_transportation.
//
// `transport_type` discriminates Modivcare broker appointments ('motivecare',
// the column default) from rides arranged with a private company ('private')
// and appointments family / a responsible party drives ('family').
// The column ships in migration *_transportation_private_company_type.sql;
// until it is live the column is absent from every row, so a missing or NULL
// value must read as MotiveCare. Every reader goes through these helpers so
// that rule lives in one place.

export const TRANSPORT_TYPE_MOTIVECARE = "motivecare";
export const TRANSPORT_TYPE_PRIVATE = "private";
// Family or a responsible party takes the resident (owner rule 2026-12-23): the
// row is only a reminder so the resident is ready for pickup. No driver, no
// pay, no charge, no Modivcare fields; payer 'family'.
export const TRANSPORT_TYPE_FAMILY = "family";

export const PRIVATE_COMPANIES = [
  { value: "compass",           label: "Compass" },
  { value: "gina_walker",       label: "Gina Walker" },
  { value: "gabriela_enriquez", label: "Gabriela Enriquez" },
  { value: "other",             label: "Other" },
];
const PRIVATE_COMPANY_LABEL = Object.fromEntries(PRIVATE_COMPANIES.map(c => [c.value, c.label]));

/** Normalised type for a saved row or form state. Missing/NULL → 'motivecare'. */
export function transportType(record) {
  if (record?.transport_type === TRANSPORT_TYPE_PRIVATE) return TRANSPORT_TYPE_PRIVATE;
  if (record?.transport_type === TRANSPORT_TYPE_FAMILY) return TRANSPORT_TYPE_FAMILY;
  return TRANSPORT_TYPE_MOTIVECARE;
}

export function isFamilyAppointment(record) {
  return transportType(record) === TRANSPORT_TYPE_FAMILY;
}

export function isPrivateAppointment(record) {
  return transportType(record) === TRANSPORT_TYPE_PRIVATE;
}

/**
 * MotiveCare rows are everything that is not explicitly private — including
 * rows read before the transport_type column existed. The Transportation
 * report filters on this so private rides never enter its counts.
 */
export function isMotiveCareAppointment(record) {
  return transportType(record) === TRANSPORT_TYPE_MOTIVECARE;
}

/**
 * Display name for a private appointment's company: the catalogue label, or
 * the typed name when the company is "Other" (falling back to "Other" when no
 * name was typed). Returns "" for non-private rows.
 */
export function privateCompanyName(record) {
  if (!isPrivateAppointment(record)) return "";
  const code = record?.private_company || "";
  if (code === "other") return (record?.private_company_other || "").trim() || "Other";
  return PRIVATE_COMPANY_LABEL[code] || code;
}

// ── Modivcare notice (owner rule 2026-12-23) ────────────────────────────────
// Modivcare needs 6 business days' notice. This is a soft WARNING only: a
// shorter-notice appointment still saves, and its day-before / day-after
// tasks are made as usual.
export const MODIVCARE_NOTICE_BUSINESS_DAYS = 6;
export const MODIVCARE_NOTICE_WARNING =
  "Don't forget: Modivcare requires a minimum of 6 business days notice for appointments.";

/**
 * Mon-Fri days after `fromDate` up to and including `toDate` (both
 * 'YYYY-MM-DD', parsed at UTC midnight so there is no timezone drift).
 * Returns null when either date is missing or unparseable, 0 or less when the
 * appointment is today or earlier.
 */
export function businessDaysBetween(fromDate, toDate) {
  if (!fromDate || !toDate) return null;
  const a = Date.parse(`${fromDate}T00:00:00Z`);
  const b = Date.parse(`${toDate}T00:00:00Z`);
  if (Number.isNaN(a) || Number.isNaN(b)) return null;
  if (b <= a) return 0;
  let n = 0;
  for (let t = a + 86400000; t <= b; t += 86400000) {
    const d = new Date(t).getUTCDay();
    if (d !== 0 && d !== 6) n += 1;
  }
  return n;
}

/** True when a Modivcare appointment is fewer than 6 business days away. */
export function needsModivcareNoticeWarning(appointmentDate, today) {
  const n = businessDaysBetween(today, appointmentDate);
  return n != null && n < MODIVCARE_NOTICE_BUSINESS_DAYS;
}
