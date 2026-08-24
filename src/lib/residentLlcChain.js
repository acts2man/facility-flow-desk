import { base44 } from "@/api/base44Client";

/**
 * Resolve a resident's home + LLC via the SOURCE-OF-TRUTH chain
 * Assignment → Bed → Room → Facility → llc_id (CLAUDE.md §3), falling back to the
 * denormalized assigned facility and finally the resident's own llc copy.
 *
 * Extracted from PostPaymentSplitDialog so the PNI dialog can stamp the same
 * derived llc_id on a cash-not-deposited PNI deposit. It is a CONVENIENCE lookup:
 * where a row has an invoice, the llc/facility stamped on that row must still come
 * from the invoice, never from here.
 *
 * @param {string} residentId
 * @param {Object<string,object>} [facilityMap]  id → facility row, to avoid a
 *   round trip when the caller already has facilities loaded.
 * @returns {Promise<{facilityId: string|null, llcId: string|null}>}
 */
export async function resolveResidentLlc(residentId, facilityMap = {}) {
  if (!residentId) return { facilityId: null, llcId: null };
  try {
    const assignments = await base44.entities.Assignment.filter({ resident_id: residentId, status: "active" });
    const bedId = assignments?.[0]?.bed_id;
    if (bedId) {
      const beds = await base44.entities.Bed.filter({ id: bedId });
      const roomId = beds?.[0]?.room_id;
      if (roomId) {
        const rooms = await base44.entities.Room.filter({ id: roomId });
        const facId = rooms?.[0]?.facility_id;
        if (facId) {
          const fromMap = facilityMap[facId]?.llc_id;
          if (fromMap) return { facilityId: facId, llcId: fromMap };
          const facs = await base44.entities.Facility.filter({ id: facId });
          if (facs?.[0]?.llc_id) return { facilityId: facId, llcId: facs[0].llc_id };
        }
      }
    }
  } catch (e) {
    console.warn("[residentLlcChain] LLC resolve via assignment failed:", e?.message);
  }
  // Fallbacks — denormalized assigned facility, then the resident's llc copy.
  try {
    const res = await base44.entities.Resident.filter({ id: residentId }).then(r => r?.[0]);
    const fac = res?.assigned_facility_id || null;
    const llcFromFac = fac ? facilityMap[fac]?.llc_id : null;
    return { facilityId: fac, llcId: llcFromFac || res?.llc_id || null };
  } catch {
    return { facilityId: null, llcId: null };
  }
}
