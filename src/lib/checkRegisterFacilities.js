/**
 * Check Register: facility choices and the "needs a facility" rule for coding lines.
 *
 * A company-level LLC (flagged company_level_coding_only, or an active company with
 * zero homes — see companyLevelCoding.js) is never coded to a home: its lines are
 * stored with facility_id = null. Every other LLC still lists only its own homes
 * and still requires one on every line.
 */
import { COMPANY_LEVEL_VALUE } from "@/lib/companyLevelCoding";

/** Homes offered for a check's LLC. Company-level LLCs offer no homes. */
export function buildCheckFacilityOptions(facilities, llcCode, isCompanyLevel) {
  if (!llcCode || isCompanyLevel) return [];
  return [...(facilities || [])]
    .filter(f => f.llc_id === llcCode)
    .sort((a, b) => (a.name || "").localeCompare(b.name || ""));
}

/** Select value for a line: the company option when blank on a company-level LLC. */
export function facilitySelectValue(facilityId, isCompanyLevel) {
  if (facilityId) return facilityId;
  return isCompanyLevel ? COMPANY_LEVEL_VALUE : "";
}

/** True when this line is missing a facility (blank is fine only for company level). */
export function lineMissingFacility(line, isCompanyLevel) {
  return !line?.facility_id && !isCompanyLevel;
}

/** facility_id to store: null for a blank line. */
export function facilityIdToStore(facilityId) {
  return facilityId || null;
}
