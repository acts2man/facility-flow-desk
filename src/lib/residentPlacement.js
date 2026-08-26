// Where a resident physically is, derived the ONLY legitimate way.
//
// ABSOLUTE ARCHITECTURE RULE (CLAUDE.md §3.1): a resident's current bed, room
// and facility are ALWAYS derived from Assignment → Bed → Room → Facility.
// Never `Bed.status` alone, and never `Resident.assigned_facility_id`, which is
// a denormalized convenience copy that goes stale whenever a transfer skips
// syncResidentFromAssignment().
//
// Pure and data-in/data-out on purpose, so the chain can be unit-tested without
// a React tree or a Supabase client.

/**
 * The facility a resident currently occupies, or null.
 *
 * @param {string} residentId
 * @param {object} chain
 * @param {Array}  chain.activeAssignments Assignment rows already narrowed to
 *   status === "active". Passing closed assignments in would resolve a resident
 *   to a home they have left, so the caller filters, not this function.
 * @param {object} chain.bedMap  bed_id  -> Bed  row
 * @param {object} chain.roomMap room_id -> Room row
 * @returns {string|null} facility_id, or null when any link in the chain is
 *   missing (no active assignment, or reference data not loaded yet).
 */
export function currentFacilityIdForResident(residentId, { activeAssignments = [], bedMap = {}, roomMap = {} } = {}) {
  if (!residentId) return null;
  const assignment = activeAssignments.find((a) => a?.resident_id === residentId);
  if (!assignment) return null;
  const bed = bedMap[assignment.bed_id];
  if (!bed) return null;
  const room = roomMap[bed.room_id];
  if (!room) return null;
  return room.facility_id || null;
}
