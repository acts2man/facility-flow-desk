// DO NOT REHIRE — shared data helpers for the "lingering future shifts" surfaces.
//
// Flagging a staff member NEVER deletes or modifies their existing
// schedule_assignment rows (a human removes them by hand, deliberately). These
// helpers count how many FUTURE shifts a flagged person still holds so the
// scheduling board, the flagged-staff filter, the Staff Data Health page, and
// the set-flag confirmation dialog can all surface that number and prompt manual
// cleanup.
import { supabase } from "@/lib/supabaseClient";
import { todayLA } from "@/lib/dateLA";

// "Future" = service_date on or after today in Pacific time (CLAUDE.md rule 10 —
// never a UTC date slice).
function futureCutoffISO() {
  return todayLA();
}

/**
 * Count future (service_date >= today LA) schedule_assignment rows for ONE
 * staff member. Returns a number (0 on any error — this is an advisory count,
 * never a blocker).
 */
export async function getFutureAssignmentCountForStaff(staffId) {
  if (!staffId) return 0;
  try {
    const { count, error } = await supabase
      .from("schedule_assignment")
      .select("id", { count: "exact", head: true })
      .eq("staff_id", staffId)
      .gte("service_date", futureCutoffISO());
    if (error) return 0;
    return count || 0;
  } catch {
    return 0;
  }
}

/**
 * Fetch the actual future schedule_assignment rows for a set of staff, so the
 * Staff Data Health page can list each lingering shift (date + home + slot) a
 * manager needs to remove by hand. Returns an array of rows (empty on error).
 */
export async function getFutureAssignmentsForStaffIds(staffIds = []) {
  const ids = [...new Set((staffIds || []).filter(Boolean))];
  if (ids.length === 0) return [];
  try {
    const { data, error } = await supabase
      .from("schedule_assignment")
      .select("id,staff_id,service_date,facility_id,slot,source_name")
      .in("staff_id", ids)
      .gte("service_date", futureCutoffISO())
      .order("service_date", { ascending: true });
    if (error) return [];
    return data || [];
  } catch {
    return [];
  }
}

/**
 * Count future schedule_assignment rows for MANY staff at once, returned as a
 * { [staff_id]: count } map. Only ids with ≥1 future row appear. Used by the
 * flagged-staff filter and the Staff Data Health page so each flagged person can
 * show their remaining-shift count without an N+1 query.
 */
export async function getFutureAssignmentCounts(staffIds = []) {
  const ids = [...new Set((staffIds || []).filter(Boolean))];
  if (ids.length === 0) return {};
  try {
    const { data, error } = await supabase
      .from("schedule_assignment")
      .select("staff_id")
      .in("staff_id", ids)
      .gte("service_date", futureCutoffISO());
    if (error) return {};
    const counts = {};
    (data || []).forEach((r) => {
      if (!r.staff_id) return;
      counts[r.staff_id] = (counts[r.staff_id] || 0) + 1;
    });
    return counts;
  } catch {
    return {};
  }
}
