// Reads for the Staff Association tab's "Scheduled here in the last 4 weeks" list. Read only.
// An Administrator Overseer reads the narrow view schedule_assignment_overseer (her homes, no free-text columns); everyone else
// reads schedule_assignment as the scheduling board does. Names come from the staff read the seat is allowed (readTableFor).
import { supabase } from "@/lib/supabaseClient";
import { readTableFor } from "@/lib/staffTables";

const COLS = "staff_id,service_date,shift_start,shift_end,status";

async function pages(build) {
  const out = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await build().range(from, from + 999);
    if (error) throw error;
    out.push(...(data || []));
    if (!data || data.length < 1000) break;
  }
  return out;
}

export async function fetchHomeScheduledStaff({ facilityId, start, end, overseer }) {
  const source = overseer ? "schedule_assignment_overseer" : "schedule_assignment";
  const rows = await pages(() =>
    supabase.from(source).select(COLS).eq("facility_id", facilityId).gte("service_date", start).lte("service_date", end)
      .order("service_date", { ascending: true }),
  );
  const ids = [...new Set(rows.map((r) => r.staff_id).filter(Boolean))];
  if (!ids.length) return { rows, staffById: {}, firstShiftById: {} };
  const [{ data: staff }, firsts] = await Promise.all([
    supabase.from(readTableFor("staff")).select("id,first_name,last_name,role").in("id", ids),
    Promise.all(
      ids.map(async (id) => {
        const { data } = await supabase.from(source).select("service_date").eq("facility_id", facilityId).eq("staff_id", id)
          .order("service_date", { ascending: true }).limit(1);
        return [id, data?.[0]?.service_date || null];
      }),
    ),
  ]);
  const staffById = Object.fromEntries((staff || []).map((s) => [s.id, s]));
  return { rows, staffById, firstShiftById: Object.fromEntries(firsts) };
}
