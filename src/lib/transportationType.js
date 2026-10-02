// Appointment type helpers for resident_transportation.
//
// `transport_type` discriminates MotiveCare broker appointments ('motivecare',
// the column default) from rides arranged with a private company ('private').
// The column ships in migration *_transportation_private_company_type.sql;
// until it is live the column is absent from every row, so a missing or NULL
// value must read as MotiveCare. Every reader goes through these helpers so
// that rule lives in one place.

export const TRANSPORT_TYPE_MOTIVECARE = "motivecare";
export const TRANSPORT_TYPE_PRIVATE = "private";

export const PRIVATE_COMPANIES = [
  { value: "compass",           label: "Compass" },
  { value: "gina_walker",       label: "Gina Walker" },
  { value: "gabriela_enriquez", label: "Gabriela Enriquez" },
  { value: "other",             label: "Other" },
];
const PRIVATE_COMPANY_LABEL = Object.fromEntries(PRIVATE_COMPANIES.map(c => [c.value, c.label]));

/** Normalised type for a saved row or form state. Missing/NULL → 'motivecare'. */
export function transportType(record) {
  return record?.transport_type === TRANSPORT_TYPE_PRIVATE ? TRANSPORT_TYPE_PRIVATE : TRANSPORT_TYPE_MOTIVECARE;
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
