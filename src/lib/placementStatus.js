/**
 * Determines placement status based on active assignments.
 * 
 * Placement status (derived, NOT stored):
 * - "placed" → resident has an active assignment
 * - "unplaced" → no active assignment
 * 
 * @param {Array} assignments - Array of assignment records for the resident
 * @returns {string} "placed" or "unplaced"
 */
export function getPlacementStatus(assignments) {
  if (!assignments || assignments.length === 0) {
    return "unplaced";
  }
  
  const hasActiveAssignment = assignments.some(a => a.status === "active");
  return hasActiveAssignment ? "placed" : "unplaced";
}