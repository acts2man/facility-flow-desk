// Tentative bed hold — data layer. READS leads that carry a hold and WRITES
// only the lead's own hold columns via Lead.update. Nothing here touches
// Assignment, Bed, Room or Resident (src/lib/__tests__/tentativeHold.test.js
// pins that). The database validates the room/bed/home chain and the status
// CHECKs, and writes the audit_log row (lead_tentative_hold_validate /
// lead_tentative_hold_audit).
import { base44 } from "@/api/base44Client";
import { filterAll } from "@/lib/paginatedFetch";
import { applyTentativeHoldRules, HOLD_FIELDS } from "@/lib/tentativeHold";

export const HOLD_LEADS_QUERY_KEY = ["leads", "tentative-holds"];

/** Every lead with a target room (any status; the display filters by status). */
export function fetchHoldLeads() {
  return filterAll("Lead", { target_room_id: { $exists: true } });
}

/**
 * Save the hold fields (and the target home they hang off) on one lead.
 * Only HOLD_FIELDS are sent; anything else in `form` is ignored.
 */
export function saveTentativeHold(leadId, form) {
  const picked = Object.fromEntries(HOLD_FIELDS.map((k) => [k, form?.[k] ?? null]));
  return base44.entities.Lead.update(leadId, applyTentativeHoldRules(picked));
}

/** Clear the hold (room, bed, date, status). The target home is kept. */
export function clearTentativeHold(lead) {
  return saveTentativeHold(lead.id, { target_facility_id: lead.target_facility_id || null });
}
