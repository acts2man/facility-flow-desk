// Which walkthrough tasks are REPAIRS (sent to Maintenance), as opposed to the overseer's own walkthrough follow-ups such as
// resident files (LIC 602 / 603A / 625), caregiver lists and posters. Only the database knows (overseer_repair_state), so the
// screens ask maintenance_repair_task_ids() for a batch of ids. Calls made in the same tick are sent together, and answers are
// kept for the page's life. An id the server could not answer for counts as NOT a repair (no repair chip is shown).
import { supabase } from "@/lib/supabaseClient";

const answers = new Map(); // id -> boolean
const pending = new Map(); // id -> [resolve]
let timer = null;

async function flush() {
  timer = null;
  const ids = [...pending.keys()];
  const waiters = new Map(pending);
  pending.clear();
  let repairIds = new Set();
  for (let i = 0; i < ids.length; i += 500) {
    const chunk = ids.slice(i, i + 500);
    try {
      const { data, error } = await supabase.rpc("maintenance_repair_task_ids", { p_task_ids: chunk });
      if (!error && Array.isArray(data)) data.forEach((id) => repairIds.add(id));
    } catch { /* treated as not a repair */ }
  }
  for (const id of ids) {
    const yes = repairIds.has(id);
    answers.set(id, yes);
    (waiters.get(id) || []).forEach((resolve) => resolve(yes));
  }
}

/** Resolves true when the task is a walkthrough repair. */
export function isRepairTask(taskId) {
  if (!taskId) return Promise.resolve(false);
  if (answers.has(taskId)) return Promise.resolve(answers.get(taskId));
  return new Promise((resolve) => {
    if (!pending.has(taskId)) pending.set(taskId, []);
    pending.get(taskId).push(resolve);
    if (!timer) timer = setTimeout(flush, 15);
  });
}

/** Answers for many ids at once -> Set of the repair ids. */
export async function repairTaskIdSet(taskIds) {
  const list = [...new Set((taskIds || []).filter(Boolean))];
  const flags = await Promise.all(list.map((id) => isRepairTask(id)));
  return new Set(list.filter((_, i) => flags[i]));
}

/** Test hook: forget every answer. */
export function clearRepairTaskCache() {
  answers.clear();
  pending.clear();
  if (timer) { clearTimeout(timer); timer = null; }
}
