/**
 * Recurring task copies inside the general Tasks module (PURE — node-testable).
 *
 * The daily generator (public.generate_recurring_tasks, migration
 * 20261117180100_recurring_tasks.sql) creates one task row per recipient per
 * occurrence, with task_type 'recurring_task'. The database guard
 * task_recurring_task_guard refuses a delete of these rows for everyone
 * ("A recurring task cannot be deleted; cancel it instead."), so the Tasks page
 * never offers Delete on them. See docs/RECURRING_TASKS.md.
 */

export const RECURRING_TASK_TYPE = "recurring_task";

export const RECURRING_DELETE_REFUSED = "A recurring task can't be deleted; cancel it instead.";

export function isRecurringTask(task) {
  return task?.task_type === RECURRING_TASK_TYPE;
}
