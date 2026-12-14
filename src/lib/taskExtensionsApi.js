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

/** The viewer's own requests on a task, newest first (row security shows the requester her own). */
export async function getMyExtensionRequests(taskId) {
  if (!taskId) return [];
  const rows = unwrap(
    await supabase
      .from("task_extension_request")
      .select("id, task_id, kind, requested_due_date, previous_due_date, reason, status, resolution_note, resolved_at, requested_at")
      .eq("task_id", taskId)
      .order("requested_at", { ascending: false }),
  );
  return Array.isArray(rows) ? rows : [];
}

/**
 * Does she still have her ONE free extension on this task? The database answers (task_extension_free_available): it counts the request
 * records, so a date moved by an executive, the owner, Operations or a script never uses it up. true / false; null when the answer is
 * not available (the migration is not applied yet, or the call failed): the screen then words the form neutrally and the database decides.
 */
export async function getFreeExtensionAvailable(taskId) {
  if (!taskId) return null;
  try {
    const { data, error } = await supabase.rpc("task_extension_free_available", { p_task_id: taskId });
    if (error) return null;
    return data === true;
  } catch {
    return null;
  }
}

/** Ask for more time. The database decides whether it is the first extension (applied now) or needs approval, and writes the history. */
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
