// Who may see the Delete button on a task, for an Administrator Overseer.
//
// Mirror of public.overseer_can_delete_task() (migration 20261207011500_overseer_task_delete_rule.sql). The DATABASE decides; this only
// decides whether to SHOW the button, so a drift fails closed in one direction (a hidden button) and is caught by
// src/lib/__tests__/overseerTaskDelete.test.js, which reads the migration text.
//
// The rule (Troy, 2026-12-07): she may delete a task ONLY if
//   (1) she created it AND it is assigned to her (any time, any status), or
//   (2) she created it for SOMEONE ELSE and it is still untouched: status pending; submitted_at, first_submitted_at, reviewed_at and
//       closed_at empty; rework_count 0; no comment from anyone but her.
// "She created it" = task.created_by_user_id is her id AND task.assigned_by is her id. created_by_user_id is stamped by the database from
// the caller's identity (never by the client) and is NULL on every task that existed before the migration, on every task a function, edge
// function or the service role wrote, and wherever the column does not exist yet (a deploy preview before the migration): all of those
// read as "not hers", so the button stays hidden.
// System-made tasks are out by an allowlist: a plain task only (task_type empty or 'task', source 'manual', no source entity).
//
// Acknowledging, reassigning and snoozing do not count as touching a task (owner decision), so nothing here reads them.
// Everyone who is not an overseer keeps canDeleteTask() in permissions.js, unchanged.

export const OVERSEER_ROLE = "home_overseer";

/** Plain, hand-made task: the allowlist. */
export function isPlainHandMadeTask(task) {
  if (!task) return false;
  const typeOk = task.task_type == null || task.task_type === "task";
  return typeOk && task.source === "manual" && task.source_entity_type == null && task.source_entity_id == null;
}

/** Nothing has happened to the task yet (case 2). `comments` must be the task's comments, or the answer is "no". */
export function isUntouchedTask(task, userId, comments) {
  if (!task || !userId || !Array.isArray(comments)) return false;
  return (
    task.status === "pending" &&
    task.submitted_at == null &&
    task.first_submitted_at == null &&
    task.reviewed_at == null &&
    task.closed_at == null &&
    (task.rework_count ?? 0) === 0 &&
    comments.every((c) => c && c.author_id === userId)
  );
}

/**
 * @param {object} task         the task row (created_by_user_id may be undefined before the migration)
 * @param {string} userId       the signed-in user's id (the real one: "view as" never changes what the database allows)
 * @param {string} functionalRole  the PRIMARY functional role the page is acting as
 * @param {object[]|null} comments the task's comments (only needed for case 2; pass null/undefined while they load)
 * @returns {boolean}
 */
export function canOverseerDeleteTask(task, userId, functionalRole, comments) {
  if (functionalRole !== OVERSEER_ROLE) return false;
  if (!task || !userId) return false;
  if (task.created_by_user_id !== userId || task.assigned_by !== userId) return false;
  if (!isPlainHandMadeTask(task)) return false;
  if (task.assigned_to === userId) return true;                       // case (1): any time
  if (!task.assigned_to) return false;                                // neither case: nobody to hand it to
  return isUntouchedTask(task, userId, comments);                     // case (2): only while untouched
}
