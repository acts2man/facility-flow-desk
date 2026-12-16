// The only place the browser asks the database to alert the executives about a new approval request.
//
// Why the database: an Administrator Overseer's screen cannot read functional_assignment (overseer lock), so it could not tell who the
// executives are and wrote no alert. task_approval_notify_executives runs on the server, uses the same recipient rule as
// approvalRecipients() in taskApprovals.js, and returns user ids and counts only (never an email).
import { supabase } from "@/lib/supabaseClient";

/**
 * @param {string} taskId  the approval request just saved by the caller
 * @returns {Promise<{ok:true, recipientCount:number, newRecipientIds:string[], targeted:boolean} | {ok:false, error:string}>}
 *   Never throws: a failure comes back as { ok:false } so the caller can fall back and tell the truth in the toast.
 */
export async function notifyExecutivesOfApproval(taskId) {
  try {
    const { data, error } = await supabase.rpc("task_approval_notify_executives", { p_task_id: taskId });
    if (error) return { ok: false, error: error.message || "call failed" };
    if (!data || data.ok !== true) return { ok: false, error: "unexpected answer" };
    return {
      ok: true,
      recipientCount: Number(data.recipient_count) || 0,
      newRecipientIds: Array.isArray(data.new_recipient_ids) ? data.new_recipient_ids.map(String) : [],
      targeted: data.targeted === true,
    };
  } catch (e) {
    return { ok: false, error: e?.message || "call failed" };
  }
}
