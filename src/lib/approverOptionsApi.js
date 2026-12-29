// Who may be named as the approver on a request, read through task_approver_options() (migration 20261230053500).
// An Administrator Overseer cannot read other logins' functional_assignment rows, so the page's own role join found nobody and
// she only ever saw "Any executive". The function returns ids and roles only (no email or name); names come from user_profile.
import { supabase } from "@/lib/supabaseClient";

export async function listApproverOptions() {
  const { data, error } = await supabase.rpc("task_approver_options");
  if (error) return null; // not applied yet, or refused: the page falls back to its own role join
  return Array.isArray(data) ? data : null;
}

/** The picker list: the function's people (when it answered) as user_profile rows with `approver_role`, else the page's list. */
export function mergeApproverOptions(users, rows, fallback) {
  if (!Array.isArray(rows) || rows.length === 0) return fallback;
  const roleById = new Map(rows.map((r) => [r.user_id, r.role]));
  return (users || []).filter((u) => roleById.has(u.id)).map((u) => ({ ...u, approver_role: roleById.get(u.id) }));
}
