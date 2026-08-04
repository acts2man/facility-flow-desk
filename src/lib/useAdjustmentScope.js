// ============================================================================
// Live viewer scope for the Adjustment row action (/timecard-approval and
// /timesheets) — resolves canCreatePayrollAdjustment against the signed-in (or
// impersonated) user and answers, per row, "may this viewer adjust THIS
// caregiver?".
//
// WHY A SEPARATE HOOK FROM useTimecardApprovalScope
// The two currently resolve the same home set, but they answer different
// questions — "may I approve this card?" vs "may I record an expense against
// this worker?" — and /timesheets needs the second WITHOUT the first (it is not
// an approval queue, has no TimecardApprovalGuard, and its role mix differs).
// Keeping them separate means widening one can never silently widen the other.
//
// HOME SCOPE
// home_director and compliance_manager ("Team Lead") are home-scoped: they may
// only adjust caregivers at homes in their own user_facility_access. As
// timecardApprovalAccess.js and Unavailability.jsx both found, these roles are
// NOT in FACILITY_SCOPED_ROLES, so AuthContext's allowedFacilityIds reports "all
// homes" for exactly the seats we need to scope — hence the direct read of
// user_facility_access here.
//
// This matters more on /timesheets than on /timecard-approval: that queue is
// already home-scoped at the QUERY, so every row it renders is in scope anyway,
// whereas /timesheets renders every home's rows and filters only by a
// user-chosen dropdown. canAdjustRow is what makes the rule hold on both.
//
// FAIL-CLOSED: until the home set resolves, a scoped viewer's allowedFacilityIds
// is `[]`, so canAdjustRow returns false and the action simply does not render
// rather than briefly offering another home's caregiver.
// ============================================================================
import { useCallback } from "react";
import { useQuery } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import { useAuth } from "@/lib/AuthContext";
import {
  canCreatePayrollAdjustment,
  adjustmentSeesAllHomes,
  canAdjustRowForHomes,
} from "@/lib/permissions";

/**
 * Returns { canAdjust, seesAllHomes, allowedFacilityIds, canAdjustRow }.
 *   allowedFacilityIds === null  → every home (pay-rate tier)
 *   allowedFacilityIds === [ids] → only these homes (may be empty → none)
 *
 * canAdjustRow(row) is the single call site guard: it takes a Timesheets /
 * TimecardApproval row and returns true only when the viewer holds the
 * permission AND the row's home is theirs. A row with no facilityId is refused
 * for a scoped viewer — a caregiver we cannot attribute to a home is one they
 * have no standing over.
 */
export function useAdjustmentScope() {
  const { user, functionalRole, isAuthReady } = useAuth();

  const canAdjust = canCreatePayrollAdjustment(functionalRole);
  const seesAllHomes = adjustmentSeesAllHomes(functionalRole);
  const email = user?.email || null;

  // Only home-scoped adjusters need the fetch; the all-homes tier skips it.
  const { data: facilityIds } = useQuery({
    queryKey: ["adjustment-scope-homes", email],
    queryFn: async () => {
      const rows = await base44.entities.UserFacilityAccess.filter({ user_email: email });
      return (Array.isArray(rows) ? rows : []).map((r) => r.facility_id).filter(Boolean);
    },
    enabled: !!isAuthReady && canAdjust && !seesAllHomes && !!email,
    staleTime: 5 * 60 * 1000,
  });

  const allowedFacilityIds = seesAllHomes ? null : (facilityIds || []);

  const canAdjustRow = useCallback(
    (row) => canAdjustRowForHomes(row, allowedFacilityIds, canAdjust),
    [canAdjust, allowedFacilityIds],
  );

  return { canAdjust, seesAllHomes, allowedFacilityIds, canAdjustRow };
}
