/**
 * The one call that cancels a walkthrough task: public.walkthrough_task_cancel(task, reason).
 * The database checks who is asking (leadership only) and does the whole job in one transaction: the status, who and why on the
 * task's history, and closing the alerts about it. The browser writes none of that itself.
 * Never throws: resolves to { ok:true } or { ok:false, error }.
 */
import { supabase } from "@/lib/supabaseClient";

export function explainCancelError(error) {
  if (!error) return "That could not be cancelled. Please try again.";
  const text = `${error.code || ""} ${error.message || ""}`;
  if (/PGRST202|42883|Could not find the function/i.test(text)) return "Cancelling a walkthrough task is not available yet.";
  if (error.code === "42501" || /permission denied|row-level security|You do not have access/i.test(text)) return "Only a Team Lead, Home Director or executive can cancel a task from a walkthrough.";
  return error.message || "That could not be cancelled. Please try again.";
}

export async function cancelWalkthroughTask(taskId, reason) {
  try {
    const { data, error } = await supabase.rpc("walkthrough_task_cancel", { p_task_id: taskId, p_reason: reason });
    if (error) return { ok: false, error: explainCancelError(error) };
    if (!data || typeof data !== "object") return { ok: false, error: "Cancelling a walkthrough task is not available yet." };
    if (data.ok === false) return { ok: false, error: data.error || "That could not be cancelled." };
    return { ok: true };
  } catch (e) {
    return { ok: false, error: explainCancelError(e) };
  }
}
