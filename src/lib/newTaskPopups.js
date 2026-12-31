// New-task pop-ups: the rules, with no React and no browser in them.
//
// A task pops up ONCE per person. "Mine" means assigned_to === the real login
// (not a coverage window, not the reviewer inbox) and still waiting (pending /
// rework, not snoozed). A task is "new" if it was created within
// NEW_TASK_WINDOW_DAYS and its id is not in this person's remembered list, so
// a person who was away for a day still hears about it, and a years-old
// backlog never pops. Tasks the person created themselves never pop.
// Up to MAX_SINGLE_POPUPS show one by one; more than that collapse into ONE
// summary (the morning recurring-task job makes many at once).
import { isSnoozed } from "@/lib/taskSnooze";

export const NEW_TASK_WINDOW_DAYS = 3;
export const MAX_SINGLE_POPUPS = 3;
export const SEEN_CAP = 1000;
const KEY_PREFIX = "crm-task-popups-seen:";

const WAITING = ["pending", "rework"];

export function selectNewTasks(tasks, uid, seenIds = [], now = Date.now()) {
  if (!uid || !Array.isArray(tasks)) return [];
  const seen = new Set(seenIds);
  const cutoff = now - NEW_TASK_WINDOW_DAYS * 86400000;
  return tasks
    .filter((t) => {
      if (!t || t.assigned_to !== uid) return false;
      if (!WAITING.includes(t.status)) return false;
      if (seen.has(t.id)) return false;
      if (t.assigned_by === uid || t.created_by_user_id === uid) return false;
      if (isSnoozed(t)) return false;
      const created = Date.parse(t.created_at || "");
      return Number.isFinite(created) && created >= cutoff;
    })
    .sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)));
}

/** What to show for a list of new tasks: nothing, single pop-ups, or one summary. */
export function popupPlan(newTasks) {
  if (!newTasks.length) return { kind: "none" };
  if (newTasks.length <= MAX_SINGLE_POPUPS) {
    return {
      kind: "single",
      items: newTasks.map((t) => ({
        id: t.id,
        title: "New task assigned to you",
        description: String(t.title || "Untitled task").slice(0, 140) + (t.due_date ? ` · due ${t.due_date}` : ""),
      })),
    };
  }
  return {
    kind: "summary",
    title: `${newTasks.length} new tasks assigned to you`,
    description: newTasks.slice(0, 3).map((t) => String(t.title || "Untitled task").slice(0, 60)).join(" · ") + " …",
  };
}

export function readSeenTaskIds(uid, storage = globalThis.localStorage) {
  try {
    const v = JSON.parse(storage?.getItem(KEY_PREFIX + uid) || "[]");
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}

export function writeSeenTaskIds(uid, ids, storage = globalThis.localStorage) {
  try {
    storage?.setItem(KEY_PREFIX + uid, JSON.stringify(ids.slice(-SEEN_CAP)));
  } catch { /* storage unavailable: worst case it pops again next load */ }
}
