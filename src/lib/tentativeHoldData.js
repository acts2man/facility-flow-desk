// Tentative bed hold — data layer. READS leads that carry a hold and WRITES
// only the lead's own hold columns via Lead.update. Nothing here touches
// Assignment, Bed, Room or Resident (src/lib/__tests__/tentativeHold.test.js
// pins that). The database validates the room/bed/home chain and writes the
// audit_log row (lead_tentative_hold_validate / lead_tentative_hold_audit).
import { base44 } from "@/api/base44Client";
import { filterAll } from "@/lib/paginatedFetch";
import { applyTentativeHoldRules } from "@/lib/tentativeHold";

export const HOLD_LEADS_QUERY_KEY = ["leads", "tentative-holds"];

/** Every lead with a target room (any status; the display filters by status). */
export function fetchHoldLeads() {
  return filterAll("Lead", { target_room_id: { $exists: true } });
}

/** Save the hold fields (and the target home they hang off) on one lead. */
export function saveTentativeHold(leadId, { target_facility_id, target_room_id, target_bed_id, expected_move_in_date }) {
  const data = applyTentativeHoldRules({ target_facility_id, target_room_id, target_bed_id, expected_move_in_date });
  return base44.entities.Lead.update(leadId, data);
}
