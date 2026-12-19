// ONE definition of the bed counts shown anywhere in the CRM (dashboards, the
// Vacancy Tracker, mobile home, facility lists). Owner rule 2026-12-18: the
// numbers on every screen must come from the same data and the same rule.
//
//   Scope     : beds of MAIN care homes only (facility_type 'main'). Bed-lease
//               and room-and-board beds are not placements the CRM manages.
//   Occupied  : beds with an ACTIVE assignment (Assignment is the source of
//               truth; bed.status is never used to say a bed is occupied).
//   Vacant    : bookable openings = a bed with no active assignment, bed.status
//               'vacant', in an active resident-type room (isBookableOpening).
//   Total     : every bed in scope.
import { isBookableOpening } from "@/lib/bookableOpenings";

export function isMainFacility(f) {
  return f?.facility_type === "main";
}

/** Facilities, rooms and beds of main homes only. */
export function mainScope(facilities = [], rooms = [], beds = []) {
  const mainFacilities = facilities.filter(isMainFacility);
  const facilityIds = new Set(mainFacilities.map((f) => f.id));
  const mainRooms = rooms.filter((r) => facilityIds.has(r.facility_id));
  const roomIds = new Set(mainRooms.map((r) => r.id));
  const mainBeds = beds.filter((b) => roomIds.has(b.room_id));
  return { facilities: mainFacilities, rooms: mainRooms, beds: mainBeds };
}

/**
 * Counts for a set of beds. `rooms` must contain the beds' rooms.
 * @returns {{ total:number, occupied:number, vacant:number, pct:number }}
 */
export function summarizeBeds(beds = [], rooms = [], assignments = []) {
  const roomById = new Map(rooms.map((r) => [r.id, r]));
  const occupiedBedIds = new Set(
    assignments.filter((a) => a.status === "active").map((a) => a.bed_id),
  );
  let occupied = 0;
  let vacant = 0;
  for (const bed of beds) {
    if (occupiedBedIds.has(bed.id)) occupied++;
    else if (isBookableOpening(bed, roomById.get(bed.room_id))) vacant++;
  }
  const total = beds.length;
  return { total, occupied, vacant, pct: total > 0 ? Math.round((occupied / total) * 100) : 0 };
}

/** Whole-organisation counts: main homes only. */
export function summarizeMainHomes(facilities, rooms, beds, assignments) {
  const s = mainScope(facilities, rooms, beds);
  return summarizeBeds(s.beds, s.rooms, assignments);
}
