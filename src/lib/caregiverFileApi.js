// Caregiver files on the walkthrough (Forms, Stage 4, owner rule 2026-12-18): which caregivers' files to check. Everyone on
// shift at this home today, plus 2 more of the home's active caregivers picked at random (caregiverFileNames does the pick).
// Read only, through the two reads an Administrator Overseer already has: schedule_assignment_overseer (her homes' shifts,
// migration 20261204011000) and staff_directory (her homes' people, names only; migration 20261204014000).
import { supabase } from "@/lib/supabaseClient";
import { todayLA } from "@/lib/dateLA";
import { isCancelledShift } from "@/lib/shiftStatus";
import { caregiverFileNames } from "@/lib/walkthroughResidents";

/**
 * @returns {Promise<string[]>} names like "Maria S.", never more than on-shift + 2. Empty on any read error (she can type names).
 */
export async function caregiverFilePeople(facilityId, walkthroughId, today = todayLA()) {
  if (!facilityId) return [];
  try {
    const [shifts, pool] = await Promise.all([
      supabase.from("schedule_assignment_overseer").select("staff_id,status").eq("facility_id", facilityId).eq("service_date", today),
      supabase.from("staff_directory").select("id,first_name,last_name,role,status").eq("assigned_facility_id", facilityId).eq("status", "active"),
    ]);
    const onIds = [...new Set((shifts.data || []).filter((r) => r.staff_id && !isCancelledShift(r)).map((r) => r.staff_id))];
    let onShift = [];
    if (onIds.length) {
      const r = await supabase.from("staff_directory").select("id,first_name,last_name").in("id", onIds);
      onShift = (r.data || []).map((p) => ({ id: p.id, first: p.first_name, last: p.last_name }));
      onShift.sort((a, b) => onIds.indexOf(a.id) - onIds.indexOf(b.id));
    }
    const caregivers = (pool.data || [])
      .filter((p) => String(p.role || "caregiver").toLowerCase() === "caregiver")
      .map((p) => ({ id: p.id, first: p.first_name, last: p.last_name }));
    return caregiverFileNames(onShift, caregivers, walkthroughId || facilityId);
  } catch {
    return [];
  }
}
