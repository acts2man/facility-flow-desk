/**
 * Overseer task extension requests: the only database calls the screens make.
 * The request table has SELECT only for signed-in users (migration 20261207002800), so every write is one of the three SECURITY DEFINER
 * functions below. The first-decision-wins rule is the database's (compare-and-set on status = 'pending'), the same pattern as
 * claimReassignmentDecision; a lost race comes back as { claimed: false }.
 */
import { supabase } from "@/lib/supabaseClient";
import { parseDecision } from "@/lib/taskExtensions";

function unwrap({ data, error }) {
  if (error) throw error;
  return data;
}

/** The viewer's own request on a task (row security shows the requester her own), or null. */
export async function getMyExtensionRequest(taskId) {
  if (!taskId) return null;
  const rows = unwrap(
    await supabase
      .from("task_extension_request")
      .select("id, task_id, requested_due_date, previous_due_date, reason, status, resolution_note, resolved_at, created_at")
      .eq("task_id", taskId)
      .limit(1),
  );
  return Array.isArray(rows) && rows[0] ? rows[0] : null;
}

/** File the one request. The database writes the history event. */
export async function submitExtensionRequest({ taskId, newDueDate, reason }) {
  return unwrap(await supabase.rpc("task_extension_submit", { p_task_id: taskId, p_new_due_date: newDueDate, p_reason: reason }));
}

/** Approve or decline. Returns { claimed, status, dueDate }; claimed false = someone else decided first. */
export async function decideExtensionRequest({ requestId, decision, note }) {
  const data = unwrap(
    await supabase.rpc("task_extension_decide", { p_request_id: requestId, p_decision: decision, p_note: note ?? null }),
  );
  return parseDecision(data);
}

/** Pending requests the viewer may decide (never her own), with the task title and requester name. */
export async function listExtensionInbox() {
  const rows = unwrap(await supabase.rpc("task_extension_inbox"));
  return Array.isArray(rows) ? rows : [];
}
