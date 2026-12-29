// Owner rule (2026-12-29): Home Directors and Team Leads never appear on a home's staff list, unless at THAT home they are the
// licensee, a caregiver or the administrator on record; then they are shown as that role, never as "Care Home Director" or
// "Team Lead". The rule lives in the database (migration 20261230101500: staff_shown_on_home_list / home_staff_leader_rows);
// this file only applies its answer to a list the screen already has. Used by the care-home Staff tab and the Staff Association
// tab's "Scheduled here" list and LIC 500 print.
import { supabase } from "@/lib/supabaseClient";

export const SHOW_AS_LABELS = { licensee: "Licensee", caregiver: "Caregiver", administrator_on_record: "Administrator on record" };

// Used only until the migration is live (the function does not exist yet): hide by job title alone, show nobody extra.
const LEADER_TITLES = new Set(["care_home_director", "home_director", "team_lead", "compliance_manager", "care_home_admin", "manager"]);

/** { leaders: Map(staff_id -> { shown, show_as }) } from the database, or { leaders: null } when the function is not there yet. */
export async function fetchHomeStaffLeaderRows(facilityId) {
  if (!facilityId) return { leaders: new Map() };
  const { data, error } = await supabase.rpc("home_staff_leader_rows", { p_facility_id: facilityId });
  if (error) {
    if (error.code === "PGRST202" || /could not find the function/i.test(error.message || "")) return { leaders: null };
    throw error;
  }
  return { leaders: new Map((data || []).map((r) => [r.staff_id, { shown: !!r.shown, show_as: r.show_as || null }])) };
}

/**
 * Applies the rule to a list. Each item keeps everything it had; a leader who is shown gets `home_list_role` (licensee /
 * caregiver / administrator_on_record) and `home_list_label`. Without an answer from the database yet (leaders null) a person
 * whose job title is a leader title is left out.
 */
export function applyHomeStaffLeaderRule(list, leaders, { idOf = (x) => x?.id, titleOf = (x) => x?.role } = {}) {
  const items = Array.isArray(list) ? list : [];
  if (leaders === undefined) return [];
  return items.flatMap((x) => {
    const id = idOf(x);
    if (leaders === null) return LEADER_TITLES.has(String(titleOf(x) || "").toLowerCase()) ? [] : [x];
    const hit = leaders.get(id);
    if (!hit) return [x];
    if (!hit.shown) return [];
    return [{ ...x, home_list_role: hit.show_as, home_list_label: SHOW_AS_LABELS[hit.show_as] || null }];
  });
}
