/**
 * Lawsuit review tasks inside the general Tasks module (PURE — node-testable).
 *
 * A lawsuit case owns ONE task: task_type 'legal_case', source_entity_type
 * 'legal_case', source_entity_id = the case id, and NO parties (assigned_to,
 * assigned_by, reviewer_id … are all NULL — a database CHECK pins that). It is
 * a SHARED executive task: it shows in the My Queue of every seat that may see
 * lawsuits (canViewLawsuits — executive_director / app_manager), and any one
 * of them logging an update moves its due date for all of them.
 *
 * The database (RLS on task, keyed on is_legal_exec()) already withholds these
 * rows from everyone else. These helpers re-apply that rule against the
 * EFFECTIVE ("Viewing as") identity, the same way taskVisibility.js mirrors
 * can_see_task() — RLS keys on the real login.
 */

export const LEGAL_TASK_TYPE = "legal_case";

export function isLegalTask(task) {
  return task?.task_type === LEGAL_TASK_TYPE;
}

/** Drop lawsuit tasks for a viewer who may not see lawsuits. */
export function withLegalTaskVisibility(tasks, canSeeLawsuits) {
  if (canSeeLawsuits) return tasks || [];
  return (tasks || []).filter((t) => !isLegalTask(t));
}

/** True when an open lawsuit task belongs in this viewer's (shared) My Queue. */
export function inSharedLegalQueue(task, canSeeLawsuits) {
  return Boolean(canSeeLawsuits) && isLegalTask(task) && ["pending", "rework"].includes(task?.status);
}

/** The case a lawsuit task belongs to (optionally opening Log update). */
export function legalCaseHref(task, { log = false } = {}) {
  const id = task?.source_entity_id;
  if (!id) return "/lawsuits";
  return `/lawsuits/${id}${log ? "?log=1" : ""}`;
}
