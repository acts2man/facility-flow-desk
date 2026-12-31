// Resident pages for the Administrator Overseer seat (primary functional role `home_overseer`).
// Contract: docs/overseer-portal/CONTRACT_RESIDENT.md.
//
// Everything here is a pure rule so it can be tested without a browser. These are SCREEN rules: the database still decides
// what a login can really read or write (see the header of src/lib/limitedResidentView.js for the same caveat).
import { limitedResidentAccess, LIMITED_DENIED_TEXT } from "@/lib/limitedResidentView";
import { isInactiveResident } from "@/lib/residentStatus";

export const OVERSEER_RESIDENT_ROLE = "home_overseer";

/** True for the overseer seat. Takes the primary functional role only: additional roles and tab grants never widen it. */
export function isOverseerResidentViewer(functionalRole) {
  return functionalRole === OVERSEER_RESIDENT_ROLE;
}

// Order is the order on screen.
export const OVERSEER_RESIDENT_TABS = [
  "notes", "mar", "assessments", "compliance", "documents", "contacts", "alerts", "tasks", "insurance", "transportation", "holds", "history",
];

// Tabs that must be impossible to reach, including by ?tab= deep link.
export const OVERSEER_BLOCKED_TABS = ["billing", "income", "communications"];

export const OVERSEER_TAB_LABELS = {
  notes: "Notes", mar: "MAR", assessments: "Assessments", compliance: "Compliance", documents: "Documents",
  contacts: "Contacts", alerts: "Alerts", tasks: "Tasks", insurance: "Insurance",
  transportation: "PCP & Transportation", holds: "Hold History", history: "Assignment History",
};

/** Any tab id that is not in the allowed list (billing, income, communications, junk) falls back to the first tab. */
export function overseerTabOrDefault(tab) {
  return OVERSEER_RESIDENT_TABS.includes(tab) ? tab : OVERSEER_RESIDENT_TABS[0];
}

/** Notes: the only type she may list or create. */
export const OVERSEER_NOTE_TYPE = "care";
export function overseerNoteTypes(types = []) {
  return types.filter((t) => t === OVERSEER_NOTE_TYPE);
}

/** The overview card: what she may edit and what is shown read-only. */
export const OVERSEER_OVERVIEW_EDITABLE = ["responsible_party", "care_navigator", "case_worker", "health_flags"];
export const OVERSEER_OVERVIEW_READONLY = ["medi_cal_cin", "billing_flags"];

/** Her homes' active assignment only (a former or ended assignment never counts as "her home"). */
export function overseerResidentHomeId(assignments = [], bedMap = {}, roomMap = {}) {
  const active = assignments.find((a) => a.status === "active");
  return roomMap[bedMap[active?.bed_id]?.room_id]?.facility_id || null;
}

/**
 * Whether she may open this resident: the resident must be active in one of her homes.
 * Returns { ok: true } or { ok: false, reason } (same reasons and texts as the limited view).
 */
export function overseerResidentAccess({ resident, assignments, bedMap, roomMap, allowedFacilityIds }) {
  const homeId = overseerResidentHomeId(assignments, bedMap, roomMap);
  return limitedResidentAccess({ functionalRole: OVERSEER_RESIDENT_ROLE, resident, homeId, allowedFacilityIds });
}
export const OVERSEER_DENIED_TEXT = LIMITED_DENIED_TEXT;

/**
 * Residents list: only residents who are current AND have an active assignment in one of her homes.
 * `facilityIdOf(residentId)` returns the facility id of the resident's active assignment (or null).
 */
export function filterResidentsForOverseer(residents = [], facilityIdOf, allowedFacilityIds) {
  if (!Array.isArray(allowedFacilityIds) || allowedFacilityIds.length === 0) return [];
  const allowed = new Set(allowedFacilityIds);
  return residents.filter((r) => {
    const fid = facilityIdOf(r.id);
    if (!fid || !allowed.has(fid)) return false;
    return limitedResidentAccess({ functionalRole: OVERSEER_RESIDENT_ROLE, resident: r, homeId: fid, allowedFacilityIds }).ok;
  });
}

/**
 * Insurance: a WHITELIST of columns. ssn_encrypted, ssn_last4 and everything else are dropped here, so the screen cannot
 * show them even if the row carries them.
 */
export const OVERSEER_INSURANCE_FIELDS = [
  "policy_name", "insurance_start_date", "insurance_expiration_date", "is_primary", "status",
  "policy_number", "case_number", "mailing_address",
];
// SSN (TKT-01083, answers 2026-12-16): she sees the LAST FOUR only, never the stored ciphertext, and may add a number only
// on a policy that has none (overseer_add_resident_ssn). `ssn_last4` is the one SSN column a row carries; `has_ssn` says
// whether any number is saved, so a policy whose last four is blank but has a stored number is never offered "Add".
export function overseerInsuranceRows(policies = []) {
  return policies.map((p) => {
    const row = { id: p.id };
    for (const f of OVERSEER_INSURANCE_FIELDS) row[f] = p[f] ?? null;
    const last4 = String(p.ssn_last4 ?? "").replace(/\D/g, "").slice(-4);
    row.ssn_last4 = last4.length === 4 ? last4 : null;
    row.has_ssn = !!(String(p.ssn_encrypted ?? "").trim() || String(p.ssn_last4 ?? "").trim());
    return row;
  });
}

/** The masked line shown to her: "●●●-●●-1234", or null when no number is saved. */
export function overseerSsnMask(row) {
  if (!row?.has_ssn) return null;
  return row.ssn_last4 ? `●●●-●●-${row.ssn_last4}` : "Saved (last four not on file)";
}

/** Digits only. */
export function ssnDigits(value) {
  return String(value ?? "").replace(/\D/g, "");
}

/** Why Save is disabled, or null when the typed number can be saved. */
export function overseerSsnBlocker(value) {
  const d = ssnDigits(value);
  if (d.length === 0) return "Type the 9-digit number.";
  if (d.length !== 9) return `An SSN has 9 digits (${d.length} typed).`;
  return null;
}

/**
 * Which hold control the overseer's resident page shows: "place" (Place on Hold), "return" (Mark Returned) or null (none).
 * It reuses the staff page's rule word for word (ResidentDetail: an active hold shows the return control, otherwise Place on
 * Hold unless the resident is inactive) and adds the two overseer gates: the primary role is home_overseer and the resident is
 * in one of her homes (`access` is overseerResidentAccess's answer). Update Hold is never offered here. The database decides
 * what is really written: resident_hold_event_overseer_home_lock refuses a hold for a resident outside her homes.
 */
export function overseerHoldAction({ functionalRole, access, resident, activeHoldEvent }) {
  if (!isOverseerResidentViewer(functionalRole) || !access?.ok || !resident) return null;
  if (activeHoldEvent) return "return";
  if (isInactiveResident(resident.status)) return null;
  return "place";
}

/**
 * Discharge for the Administrator Overseer (owner request 2026-12-31, migration 20270103181700).
 * The button shows only for her (primary role home_overseer), for an active resident in one of her homes with an
 * active placement. The database function overseer_discharge_resident() repeats every check and is the real gate.
 */
export const OVERSEER_DISCHARGE_MAX_DAYS_BACK = 31;
export const OVERSEER_DISCHARGE_MIN_REASON = 5;

export function overseerCanDischarge({ functionalRole, access, resident, activeAssignment }) {
  if (!isOverseerResidentViewer(functionalRole) || !access?.ok || !resident || !activeAssignment) return false;
  return resident.status === "active";
}

/** Plain-date arithmetic on YYYY-MM-DD strings (no time zone involved). */
function shiftIsoDate(iso, days) {
  const [y, m, d] = iso.split("-").map(Number);
  const t = new Date(Date.UTC(y, m - 1, d + days));
  return `${t.getUTCFullYear()}-${String(t.getUTCMonth() + 1).padStart(2, "0")}-${String(t.getUTCDate()).padStart(2, "0")}`;
}

/** The earliest discharge date she may pick: 31 days back or the placement start, whichever is later. */
export function overseerDischargeMinDate(today, placementStart) {
  const back = shiftIsoDate(today, -OVERSEER_DISCHARGE_MAX_DAYS_BACK);
  return placementStart && placementStart > back ? placementStart : back;
}

/** Why Confirm is disabled, or null. Same rules as the database function. */
export function overseerDischargeBlocker({ date, type, reason }, today, placementStart, validTypes) {
  if (!date) return "Pick the discharge date.";
  if (date > today) return "The discharge date cannot be in the future.";
  if (date < shiftIsoDate(today, -OVERSEER_DISCHARGE_MAX_DAYS_BACK)) return "More than 31 days ago. Ask the office to enter it.";
  if (placementStart && date < placementStart) return "The date is before this placement started.";
  if (!type || !validTypes.includes(type)) return "Pick a discharge type.";
  if (String(reason ?? "").trim().length < OVERSEER_DISCHARGE_MIN_REASON) return "Write a short reason.";
  return null;
}
