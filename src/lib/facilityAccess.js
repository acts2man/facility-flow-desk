/**
 * Centralized facility-access layer.
 *
 * FACILITY_SCOPED_ROLES: caregiver, home_admin, home_director
 *   → queries must be filtered to UserFacilityAccess entries
 *
 * All other roles (including executive_director, compliance_manager,
 * accounting_manager, placement_agent, app_manager):
 *   → unrestricted — see all facilities
 */

import { useAuth } from "@/lib/AuthContext";
import { FACILITY_SCOPED_ROLES } from "@/lib/permissions";

export { FACILITY_SCOPED_ROLES };

export function isFacilityScoped(functionalRole, platformRole) {
  if (platformRole === "admin") return false;
  return FACILITY_SCOPED_ROLES.has(functionalRole);
}

/**
 * Hook — returns facility access state for the current user.
 * isScoped: true if restricted to specific facilities
 * allowedFacilityIds: string[] (when scoped) | null (when unrestricted)
 * isReady: true only after the auth bootstrap finished SUCCESSFULLY (role +
 *   facility access actually fetched). Dependent queries MUST gate on this
 *   to avoid the "scope flips from null→[] mid-load" race that blanks pages.
 */
export function useFacilityAccess() {
  const { user, functionalRole, allowedFacilityIds, isLoadingAuth, isAuthReady, authLoadError } = useAuth();
  const scoped = isFacilityScoped(functionalRole, user?.role);
  return {
    isScoped: scoped,
    allowedFacilityIds: scoped ? (allowedFacilityIds ?? []) : null,
    isReady: !!isAuthReady,
    isLoading: isLoadingAuth,
    error: authLoadError || null,
  };
}

/**
 * Filter records that have a `facility_id` or `care_home_id` field.
 * If allowedFacilityIds is null → unrestricted, returns all records.
 */
export function filterByFacility(records, allowedFacilityIds) {
  if (!allowedFacilityIds) return records;
  if (allowedFacilityIds.length === 0) return [];
  const set = new Set(allowedFacilityIds);
  return records.filter(r => set.has(r.facility_id) || set.has(r.care_home_id));
}