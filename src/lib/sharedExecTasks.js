/**
 * Shared executive review tasks inside the general Tasks module (PURE —
 * node-testable). PERMITS ONLY for now: lawsuit tasks keep their own helpers in
 * src/lib/legalTasks.js, untouched; folding them in here is a later refactor
 * that needs the owner's OK.
 *
 * A permit item owns ONE task: task_type 'permit_item', source_entity_type
 * 'permit_item', source_entity_id = the item id, and NO parties (a database
 * CHECK pins assigned_to / assigned_by / reviewer_id … to NULL). It shows in the
 * My Queue of every seat that may see Permits & Projects
 * (canViewPermitsProjects), and any one of them logging an update moves its due
 * date for all of them.
 *
 * The database (task RLS keyed on is_exec_projects_access()) already withholds
 * these rows from everyone else. These helpers re-apply that rule against the
 * EFFECTIVE ("Viewing as") identity, as legalTasks.js does for lawsuits.
 */

export const PERMIT_TASK_TYPE = "permit_item";
export const PERMITS_PROJECTS_BASE = "/permits-projects";

export function isPermitTask(task) {
  return task?.task_type === PERMIT_TASK_TYPE;
}

/** Drop permit tasks for a viewer who may not see Permits & Projects. */
export function withPermitTaskVisibility(tasks, canSeePermits) {
  if (canSeePermits) return tasks || [];
  return (tasks || []).filter((t) => !isPermitTask(t));
}

/**
 * True when an open permit task belongs in the (shared) My Queue. Call it on a
 * list already passed through withPermitTaskVisibility; the optional flag lets
 * a caller re-check the seat explicitly.
 */
export function inSharedPermitQueue(task, canSeePermits = true) {
  return Boolean(canSeePermits) && isPermitTask(task) && ["pending", "rework"].includes(task?.status);
}

/** The item a permit task belongs to (optionally opening Log update). */
export function permitItemHref(task, { log = false } = {}) {
  const id = task?.source_entity_id;
  if (!id) return PERMITS_PROJECTS_BASE;
  return `${PERMITS_PROJECTS_BASE}/${id}${log ? "?log=1" : ""}`;
}
