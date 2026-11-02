import { getBedStatus } from "@/lib/bedStatusColor";
import { isBookableRoom } from "@/lib/bookableOpenings";

// Card filters for the desktop Vacancy Tracker (src/pages/Occupancy.jsx).
//
// Two controls decide which CARDS show; neither changes a number:
//   - the second dropdown's "Vacancies Only" option: red (vacant) cards in
//     bookable rooms only (active room, not caregiver/office, type set). No
//     resident cards, no Tentative cards, no other colour.
//   - the colour tiles (the legend): one at a time, click again to clear. A
//     bed card belongs to exactly ONE tile: the status getBedStatus() gives it
//     (its first-match-wins order: not in use > reserved > vacant > billing
//     review > on hold > recuperative > ILS/Kaiser > ASC > filled), which is
//     the colour the card is drawn in. Tentative cards belong only to the
//     Tentative tile (by card type).
// While either is on, a home or a room header with no matching card is hidden.
// Occupied / Vacant / Total / Occupancy (page header and each home) are always
// computed from every bed, filtered or not.

export const VACANCY_FILTER_ALL = "all";
export const VACANCY_FILTER_HAS_VACANCY = "has_vacancy";
export const VACANCY_FILTER_VACANCIES_ONLY = "vacancies_only";

export const TENTATIVE_TILE = "tentative";

/** Tile click: select it, or clear it when it is already selected. */
export function nextTile(current, clicked) {
  return current === clicked ? null : clicked;
}

/** True when the cards themselves are being filtered (not just the homes). */
export function isCardFilterOn({ vacancy, tile }) {
  return vacancy === VACANCY_FILTER_VACANCIES_ONLY || !!tile;
}

/** Does a bed card (its status key + its room) pass the card filters? */
export function bedCardMatches(status, room, { vacancy, tile }) {
  if (vacancy === VACANCY_FILTER_VACANCIES_ONLY && !(status === "vacant" && isBookableRoom(room))) return false;
  if (tile && tile !== status) return false;
  return true;
}

/** Does a Tentative card pass the card filters? */
export function tentativeCardMatches({ vacancy, tile }) {
  if (vacancy === VACANCY_FILTER_VACANCIES_ONLY) return false;
  if (tile && tile !== TENTATIVE_TILE) return false;
  return true;
}

/**
 * Each bed's status key, derived with exactly the inputs FacilityPanel hands
 * BedCard (active assignment on the bed, its resident, hold / recuperative /
 * payer colour / billing review), so the filter and the card colour agree.
 */
export function buildBedStatusMap(beds, activeAssignments, residentMap, {
  onHoldResidentIds, recuperativeResidentIds, residentPayerColorMap = {}, billingReviewMap = null,
}) {
  const assignmentByBed = {};
  for (const a of activeAssignments) assignmentByBed[a.bed_id] = a;
  const map = new Map();
  for (const bed of beds) {
    const assignment = assignmentByBed[bed.id];
    const resident = assignment ? residentMap[assignment.resident_id] : null;
    map.set(bed.id, getBedStatus({
      bed,
      assignment,
      isOnHold: !!(resident && onHoldResidentIds.has(resident.id)),
      isRecuperative: !!(resident && recuperativeResidentIds.has(resident.id)),
      payerColor: resident ? (residentPayerColorMap[resident.id] || null) : null,
      billingReview: resident ? (billingReviewMap?.get(resident.id) || null) : null,
    }));
  }
  return map;
}

/**
 * Does this home have at least one card that passes the card filters?
 * `rooms` = the home's rooms, `beds` = beds (any scope; matched by room_id).
 */
export function facilityHasMatchingCard({ rooms, beds, statusByBedId, holdIndex }, filters) {
  const roomById = new Map(rooms.map(r => [r.id, r]));
  for (const bed of beds) {
    const room = roomById.get(bed.room_id);
    if (room && bedCardMatches(statusByBedId.get(bed.id), room, filters)) return true;
  }
  if (tentativeCardMatches(filters)) {
    for (const room of rooms) if ((holdIndex?.byRoom.get(room.id) || []).length > 0) return true;
  }
  return false;
}
