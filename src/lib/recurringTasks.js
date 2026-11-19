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

// ── Who may manage the templates (/recurring-tasks) ─────────────────────────
// Client twin of public.can_manage_recurring_tasks(): PRIMARY functional role
// executive_director or app_manager, and nothing else. additional_roles, a
// tab_access token and platform role 'admin' do NOT widen it.
//
// This list lives HERE, not in permissions.js, because the migration that
// created the predicate names this file as its client twin
// (20261117180100_recurring_tasks.sql, "Client twin: canManageRecurringTasks /
// RECURRING_TASK_MANAGER_ROLES ... src/lib/recurringTasks.js"). permissions.js
// imports it so there is still exactly ONE list.
// src/lib/__tests__/recurringTasksManagement.test.js fails if this set and the
// migration's role array ever disagree.
//
// Hiding the screen is NOT the gate: every table policy and every RPC behind it
// enforces can_manage_recurring_tasks() in the database.
export const RECURRING_TASK_MANAGER_ROLES = new Set(["executive_director", "app_manager"]);

/** Whether this seat may open /recurring-tasks and edit, pause or unpause templates. */
export function canManageRecurringTasks(functionalRole) {
  return RECURRING_TASK_MANAGER_ROLES.has(functionalRole);
}
