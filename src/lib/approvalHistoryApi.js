// Data calls for approval requests "about" a person and their holiday pay status.
// Reads only: staff_directory (non-pay columns, every seat may read it) and the
// approval_pay_rate_preview RPC (it hides amounts from non-payroll seats itself).
import { supabase } from "@/lib/supabaseClient";

/** Staff for the "who is it about" picker and for showing names: id, names, role, status only. */
export async function listStaffForApprovals() {
  const { data, error } = await supabase
    .from("staff_directory")
    .select("id, first_name, last_name, role, status")
    .order("last_name", { ascending: true })
    .range(0, 999);
  if (error) throw error;
  return data || [];
}

export function staffDisplayName(s) {
  if (!s) return "";
  return [s.first_name, s.last_name].filter(Boolean).join(" ").trim();
}

/** Approval requests about one staff member that this login may read (task row security decides). */
export async function listApprovalsAboutStaff(rawStaffId) {
  const staffId = String(rawStaffId || "").toLowerCase();
  // Also requests that list this person as one of several workers on a holiday pay request.
  if (!/^[0-9a-f-]{36}$/.test(staffId)) return [];
  const { data, error } = await supabase
    .from("task")
    .select("id, title, status, approval_category, approval_amount, approval_recurrence, assigned_by, approved_by, created_at, closed_at, review_note, regarding_kind, regarding_staff_id, approval_day_rate, approval_pay_dates, approval_pay_staff_ids, approval_pay_staff_rates")
    .eq("task_type", "approval_request")
    .or(`regarding_staff_id.eq.${staffId},approval_pay_staff_ids.cs.{${staffId}}`)
    .order("created_at", { ascending: false })
    .range(0, 199);
  if (error) throw error;
  const rows = data || [];
  const ids = [...new Set(rows.flatMap((r) => [r.assigned_by, r.approved_by]).filter(Boolean))];
  let people = [];
  if (ids.length) {
    const res = await supabase.from("user_profile").select("id, display_name, first_name, last_name, email").in("id", ids);
    if (res.error) throw res.error;
    people = res.data || [];
  }
  const nameOf = new Map(people.map((u) => [u.id, u.display_name || [u.first_name, u.last_name].filter(Boolean).join(" ") || u.email]));
  const ownRate = (r) => {
    if (r.approval_day_rate == null) return null;
    if (r.regarding_staff_id === staffId) return Number(r.approval_day_rate);
    const i = (r.approval_pay_staff_ids || []).indexOf(staffId);
    return i >= 0 && r.approval_pay_staff_rates?.[i] != null ? Number(r.approval_pay_staff_rates[i]) : null;
  };
  return rows.map((r) => ({ ...r, own_day_rate: ownRate(r), submitted_by_name: nameOf.get(r.assigned_by) || "", approved_by_name: nameOf.get(r.approved_by) || "" }));
}

/** Per-day holiday pay status for one request. Returns null when the request carries no day pay. */
export async function getApprovalPayPreview(taskId) {
  const { data, error } = await supabase.rpc("approval_pay_rate_preview", { p_task_id: taskId });
  if (error) throw error;
  return data && data.ok !== false ? data : null;
}
