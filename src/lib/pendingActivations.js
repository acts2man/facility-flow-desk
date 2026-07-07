// Single source of truth for "pending activation" residents — shared by the
// Pending Activations page and the Compliance Hub card so their counts agree.
//
// The predicate is lifted VERBATIM from src/pages/PendingActivations.jsx (the
// block that produced its pending list). Four gates, all preserved:
//   1) has an active Assignment
//   2) resident.status in PRE_ACTIVATION_STATUSES
//   3) (resident.activation_score ?? 0) < 100
//   4) NOT excluded by an active billing profile with billing_active === true
//
// Plus a fifth gate (added later): residents at a bed-lease facility
// (facility.facility_type === 'bed_lease') are never "pending activation" —
// those outside homes run their own activation, so they must not surface here.

// Only show residents who are actually in a "needs activation" state
// Valid pre-activation statuses: placed, pending, in_person_complete, decision_pending
export const PRE_ACTIVATION_STATUSES = ["placed", "pending", "in_person_complete", "decision_pending", "facility_tour"];

/**
 * Return the residents that are pending activation.
 * @param {Array} residents
 * @param {Array} assignments
 * @param {Array} billingProfiles
 * @param {Array} facilities - optional; used to exclude bed-lease residents
 * @returns {Array} filtered residents
 */
export function getPendingActivationResidents(residents = [], assignments = [], billingProfiles = [], facilities = []) {
  return (residents || []).filter(resident => {
    const activeAssignment = (assignments || []).find(
      a => a.resident_id === resident.id && a.status === "active"
    );
    if (!activeAssignment) return false;

    if (!PRE_ACTIVATION_STATUSES.includes(resident.status)) return false;

    // Bed-lease AND room-and-board residents are never pending activation — both
    // are outside/alternate arrangements that run their own activation, not the
    // wizard. Resolve the facility via the denormalized resident
    // .assigned_facility_id (confirmed reachable for the affected residents). If
    // facilities aren't supplied, this gate is a no-op.
    const facility = (facilities || []).find(f => f.id === resident.assigned_facility_id);
    if (facility?.facility_type === "bed_lease" || facility?.facility_type === "room_and_board") return false;

    // Use activation_score from Resident record (calculated by backfill/sweep)
    // Treat null as incomplete (0) so they appear in the queue
    const activationScore = resident.activation_score ?? 0;
    if (activationScore >= 100) return false;

    // Exclude residents who have any active billing profile (wizard complete or imported)
    const hasActiveBilling = (billingProfiles || []).some(
      bp => bp.resident_id === resident.id && bp.status === "active" && bp.billing_active === true
    );
    if (hasActiveBilling) return false;

    return true;
  });
}

export default getPendingActivationResidents;
