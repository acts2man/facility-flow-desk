// ============================================================================
// Live viewer scope for /timecard-approval — resolves the policy in
// lib/timecardApprovalAccess.js against the signed-in (or impersonated) user.
//
// Kept SEPARATE from that policy module so the predicates stay free of React and
// Supabase and can be unit-tested on their own. Nothing is decided here; this
// only answers "which homes does THIS viewer hold?".
// ============================================================================
import { useQuery } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import { useAuth } from "@/lib/AuthContext";
import {
  canApproveTimecards,
  seesAllHomesTimecards,
  canSeeTimecardPay,
} from "@/lib/timecardApprovalAccess";

/**
 * Returns { isReady, canApprove, canSeePay, seesAllHomes, allowedFacilityIds }.
 *   allowedFacilityIds === null  → every home (pay-rate tier)
 *   allowedFacilityIds === [ids] → only these homes (may be empty → sees none)
 *
 * The home set comes from user_facility_access directly, NOT from AuthContext's
 * allowedFacilityIds: home_director is not a FACILITY_SCOPED_ROLES member, so
 * that field reports "all homes" for exactly the seat we need to scope (the same
 * reason attendanceAlertsData.js reads the table itself).
 *
 * FAIL-CLOSED: until the home set resolves, a scoped viewer's allowedFacilityIds
 * is `[]` and isReady is false, so the page holds its loading state rather than
 * briefly rendering another home's cards.
 */
export function useTimecardApprovalScope() {
  const { user, functionalRole, isAuthReady } = useAuth();

  const canApprove = canApproveTimecards(functionalRole);
  const seesAllHomes = seesAllHomesTimecards(functionalRole);
  const canSeePay = canSeeTimecardPay(functionalRole);
  const email = user?.email || null;

  // Only home-scoped approvers need the fetch; the all-homes tier skips it.
  const { data: facilityIds, isLoading } = useQuery({
    queryKey: ["timecard-approval-homes", email],
    queryFn: async () => {
      const rows = await base44.entities.UserFacilityAccess.filter({ user_email: email });
      return (Array.isArray(rows) ? rows : [])
        .map((r) => r.facility_id)
        .filter(Boolean);
    },
    enabled: !!isAuthReady && canApprove && !seesAllHomes && !!email,
    staleTime: 5 * 60 * 1000,
  });

  return {
    isReady: !!isAuthReady && canApprove && (seesAllHomes || !isLoading),
    canApprove,
    canSeePay,
    seesAllHomes,
    allowedFacilityIds: seesAllHomes ? null : (facilityIds || []),
  };
}

export default useTimecardApprovalScope;
