// Limited resident profile for caregiver-type seats (owner decision 2026-11-25).
//
// A caregiver, care-home staff, care-home admin or home admin may open the profile of a resident at ONE OF THEIR OWN
// HOMES and see only the care tabs below. Billing, Income, Insurance, Documents, Compliance, Communications and
// Assignment History are not offered, and neither are Transfer / Discharge / Hold / Delete / Edit / Face Sheet.
//
// This is a SCREEN rule. It does not change what the database returns (the resident table still has an open read policy,
// tracked in docs/agent/SECURITY_REVIEW_BACKLOG.md), so it must not be described as a data lock.
import { canAccess } from "@/lib/permissions";
import { isInactiveResident } from "@/lib/residentStatus";

export const LIMITED_RESIDENT_ROLES = new Set(["caregiver", "care_home_staff", "care_home_admin", "home_admin"]);

// Owner: "care notes, MAR, Contacts, Tasks that apply to caregivers, PCP, Assessments, alerts".
export const LIMITED_RESIDENT_TABS = ["notes", "mar", "assessments", "alerts", "tasks", "contacts", "transportation"];

// Admin-type seats may also open a former resident at their home; caregivers see current residents only.
const CAN_SEE_FORMER = new Set(["care_home_admin", "home_admin"]);

/** True when this person gets the limited view. Anyone who already has full /residents access keeps the full profile. */
export function isLimitedResidentViewer(functionalRole, platformRole, additionalRoles = [], tabAccess = []) {
  if (platformRole === "admin") return false;
  if (!LIMITED_RESIDENT_ROLES.has(functionalRole)) return false;
  return !canAccess(functionalRole, platformRole, "/residents", additionalRoles, tabAccess);
}

export function limitedTabOrDefault(tab) {
  return LIMITED_RESIDENT_TABS.includes(tab) ? tab : LIMITED_RESIDENT_TABS[0];
}

/** The resident's home: the active assignment's facility, else the most recent assignment's. */
export function residentHomeId(assignments = [], bedMap = {}, roomMap = {}) {
  const facilityOf = (a) => roomMap[bedMap[a?.bed_id]?.room_id]?.facility_id || null;
  const active = assignments.find((a) => a.status === "active");
  if (active) return facilityOf(active);
  const latest = [...assignments].sort((a, b) => String(b.start_date || "").localeCompare(String(a.start_date || "")))[0];
  return latest ? facilityOf(latest) : null;
}

/**
 * Whether this seat may open this resident in the limited view.
 * Returns { ok: true } or { ok: false, reason: 'other_home' | 'former_resident' | 'no_home' }.
 */
export function limitedResidentAccess({ functionalRole, resident, homeId, allowedFacilityIds }) {
  if (!homeId) return { ok: false, reason: "no_home" };
  if (!Array.isArray(allowedFacilityIds) || !allowedFacilityIds.includes(homeId)) return { ok: false, reason: "other_home" };
  if (isInactiveResident(resident?.status) && !CAN_SEE_FORMER.has(functionalRole)) return { ok: false, reason: "former_resident" };
  return { ok: true };
}

export const LIMITED_DENIED_TEXT = {
  other_home: "This resident is not at one of your homes.",
  former_resident: "This resident has left the home. Ask an administrator if you need their record.",
  no_home: "This resident is not placed at a home you can see.",
};
