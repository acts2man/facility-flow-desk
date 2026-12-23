/**
 * Licensing review tasks inside the general Tasks module (PURE —
 * node-testable). LICENSING ONLY: lawsuit tasks keep src/lib/legalTasks.js
 * and permit tasks keep src/lib/sharedExecTasks.js, both untouched.
 *
 * A licensing item owns ONE task: task_type 'licensing_item',
 * source_entity_type 'licensing_item', source_entity_id = the item id, and NO
 * reviewer / approver / escalation parties (a database CHECK pins them to NULL).
 * Until a CRM person is made responsible it also has no assignee: it shows in the
 * My Queue of every seat that may see Licensing (canViewLicensing —
 * executive_director, app_manager, home_director, compliance_manager), and any one
 * of them logging an update moves its due date for all of them. With a responsible
 * person it is assigned to them (assigned_to) and sits in their queue instead; the
 * item's deadline / target date each also get a one-off task for that person.
 *
 * The database (task RLS keyed on is_licensing_access()) already withholds
 * these rows from everyone else; these helpers re-apply that rule against the
 * EFFECTIVE ("Viewing as") identity.
 */

export const LICENSING_TASK_TYPE = "licensing_item";
export const LICENSING_BASE = "/licensing";

export function isLicensingTask(task) {
  return task?.task_type === LICENSING_TASK_TYPE;
}

/** Drop licensing tasks for a viewer who may not see Licensing. */
export function withLicensingTaskVisibility(tasks, canSeeLicensing) {
  if (canSeeLicensing) return tasks || [];
  return (tasks || []).filter((t) => !isLicensingTask(t));
}

/**
 * True when an open licensing task belongs in the SHARED My Queue: one with no
 * assignee. A task assigned to a responsible person (the review task, or a
 * deadline / target-date task) is not shared: it sits in that person's own
 * queue through the ordinary assigned_to rule.
 */
export function inSharedLicensingQueue(task, canSeeLicensing = true) {
  return Boolean(canSeeLicensing) && isLicensingTask(task) && !task?.assigned_to && ["pending", "rework"].includes(task?.status);
}

/** The item a licensing task belongs to (optionally opening Log update). */
export function licensingItemHref(task, { log = false } = {}) {
  const id = task?.source_entity_id;
  if (!id) return LICENSING_BASE;
  return `${LICENSING_BASE}/${id}${log ? "?log=1" : ""}`;
}

/**
 * A deadline or target-date task (as opposed to the rolling review task): the
 * database names them "<nickname> - deadline" / "<nickname> - target date". Only
 * these can be ticked done; the RPC licensing_task_mark_done is the real check.
 */
export function isLicensingDatedTask(task) {
  return isLicensingTask(task) && /( - deadline| - target date)$/.test(String(task?.title || ""));
}

/** Show Mark done: an open dated task assigned to this person (admins may also, via the RPC). */
export function canMarkLicensingTaskDone(task, userId) {
  return isLicensingDatedTask(task)
    && ["pending", "rework"].includes(task?.status)
    && Boolean(userId) && task?.assigned_to === userId;
}
