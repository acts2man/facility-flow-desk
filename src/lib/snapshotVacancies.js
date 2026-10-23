// Resident Snapshot vacancies: the red "open bed" cards and the three-way
// view filter on the Resident Snapshot tab of the Vacancy Tracker.
//
// An open bed here is EXACTLY the Business Vacancy Tracker's "Vacant": a bed
// in a room of a main care home (facility_type 'main') for which
// isBookableOpening(bed, room) is true. Same predicate, same rows (both tabs
// read the complete beds/rooms from vacancyTrackerData.js), so the number of
// red cards always equals the tracker's Vacant number.
//
// Display only. Nothing here writes, and the "Residents Placed" number is not
// derived from it.
import { isBookableOpening } from "@/lib/bookableOpenings";
import { roomTypeLabel } from "@/lib/roomType";

/** View filter: [value, label]. "all" is the default. */
export const SNAPSHOT_VIEWS = [
  ["all", "All homes"],
  ["with_vacancies", "Homes with Vacancies"],
  ["vacancies_only", "Vacancies Only"],
];

const byNumber = (a, b) => String(a ?? "").localeCompare(String(b ?? ""), undefined, { numeric: true });

/**
 * facility id → open beds, ordered by room then bed (same sort as the tracker's
 * bed grid). Only facilities in `facilities` are included; pass the main homes.
 * Each entry: { id, roomNumber, bedLabel, typeLabel }.
 */
export function vacantBedsByFacility(facilities, rooms, beds) {
  const facilityIds = new Set((facilities || []).map((f) => f.id));
  const roomById = new Map();
  for (const r of rooms || []) if (facilityIds.has(r.facility_id)) roomById.set(r.id, r);

  const map = {};
  for (const bed of beds || []) {
    const room = roomById.get(bed.room_id);
    if (!room || !isBookableOpening(bed, room)) continue;
    (map[room.facility_id] ||= []).push({
      id: bed.id,
      roomNumber: room.room_number,
      bedLabel: bed.bed_label,
      typeLabel: roomTypeLabel(room.room_type).label,
    });
  }
  for (const list of Object.values(map)) {
    list.sort((a, b) => byNumber(a.roomNumber, b.roomNumber) || byNumber(a.bedLabel, b.bedLabel));
  }
  return map;
}

/** Total open beds across the map (the tracker's Vacant number). */
export function countVacantBeds(vacantByFacility) {
  return Object.values(vacantByFacility || {}).reduce((s, l) => s + l.length, 0);
}

/**
 * Which resident rows and red cards each home shows.
 *
 *   view     "all" | "with_vacancies" | "vacancies_only"
 *   payer    "ALL" or a payer code. Any code other than ALL hides red cards.
 *            Ignored in "vacancies_only".
 *   q        trimmed, lower-cased search. Residents filter as before (name,
 *            home name, payer name). Red cards show only when q is empty or
 *            matches the home's name.
 *
 * `facilities` are { facility, facName } in display order. `matchResident(r, facName)`
 * is the existing resident filter (payer + search). A home with no rows and no
 * cards left is dropped.
 */
export function filterSnapshotHomes({ facilities, residentsByFacility, vacantByFacility, view, payer, q, matchResident }) {
  const out = [];
  for (const { facility, facName } of facilities) {
    const vacant = vacantByFacility[facility.id] || [];
    if (view !== "all" && vacant.length === 0) continue;

    const homeMatches = !q || facName.toLowerCase().includes(q);
    const showVacant = homeMatches && (view === "vacancies_only" || payer === "ALL");
    const list = view === "vacancies_only" ? [] : (residentsByFacility[facility.id] || []).filter((r) => matchResident(r, facName));
    const cards = showVacant ? vacant : [];

    if (!list.length && !cards.length) continue;
    out.push({ facility, facName, list, vacant: cards });
  }
  return out;
}
