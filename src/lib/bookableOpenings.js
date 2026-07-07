// Single source of truth for what counts as an "available opening" in the
// Vacancy Tracker.
//
// A bed is a bookable opening ONLY when ALL of the following hold:
//   1. bed.status === 'vacant'            — the bed itself is empty / rentable
//   2. room.status === 'active'           — the room is in service
//   3. room.room_type is resident-bookable — NOT 'caregiver' or 'office', and
//      never NULL/blank. Caregiver quarters and offices are staff/ops space, so
//      an empty bed sitting in one is never a resident opening.
//
// Imported by the desktop tracker (src/pages/Occupancy.jsx) and the shared
// occupancy hook (src/hooks/useOccupancyData.js) so the summary total, the
// per-facility breakdown, and the mobile "Open Beds" tiles all derive openings
// from this exact predicate — they can never disagree.

// room_type values that are never resident-bookable.
export const NON_BOOKABLE_ROOM_TYPES = new Set(["caregiver", "office"]);

/** Is this room one we place residents into? */
export function isBookableRoom(room) {
  if (!room || room.status !== "active") return false;
  const type = room.room_type;
  if (!type) return false; // exclude NULL / blank room_type
  return !NON_BOOKABLE_ROOM_TYPES.has(type);
}

/**
 * Is this bed an available opening? `room` is the bed's Room record.
 * All three conditions (bed vacant, room active, room bookable) must hold.
 */
export function isBookableOpening(bed, room) {
  if (!bed || bed.status !== "vacant") return false;
  return isBookableRoom(room);
}

/**
 * Count bookable openings across a set of beds, resolving each bed's room via
 * `roomById` (a Map or a plain object keyed by room id).
 */
export function countBookableOpenings(beds, roomById) {
  const get = roomById instanceof Map ? (id) => roomById.get(id) : (id) => roomById[id];
  let n = 0;
  for (const bed of beds) {
    if (isBookableOpening(bed, get(bed.room_id))) n++;
  }
  return n;
}
