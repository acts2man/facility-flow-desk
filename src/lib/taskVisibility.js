// Screen rule for task visibility. The database RLS (public.can_see_task) is
// slightly wider on purpose (creator/reviewer) so inserts and reviews don't
// error. The screen shows only the person's own tasks.
//
// The database enforces task visibility with RLS keyed on the REAL login, so
// "Viewing as" someone else still returns the real user's tasks. These helpers
// re-apply the rule client-side against the EFFECTIVE ("Viewing as") identity,
// so the Tasks page reflects what the impersonated seat would see:
//   • canSeeTask  — mirrors the WIDER database RLS (creator/reviewer/approver/
//     escalated + coverage). It defines the set the page LOADS, so Review Inbox,
//     Approvals, and the detail dialog have the rows they need.
//   • isOwnTask   — the NARROWER screen rule: a person's own assigned tasks
//     (plus anyone they cover). It filters the general lists (My Queue, All
//     Tasks, Insurance, per-month errors) down to just their own work.

// Functional roles (or the platform admin) that may see every task.
export const SEES_ALL_TASK_ROLES = new Set([
  "executive_director",
  "app_manager",
  "home_director",
]);

/**
 * Whether the given (effective) identity may see ALL tasks.
 * @param {object} params
 * @param {object|null} [params.user]            effective user row (role / is_admin)
 * @param {string|null} [params.functionalRole]  effective primary functional role
 * @param {string[]} [params.additionalRoles]    effective additional roles
 * @returns {boolean}
 */
export function seesAllTasks({ user, functionalRole, additionalRoles = [] } = {}) {
  if (user?.role === "admin" || user?.is_admin) return true;
  return [functionalRole, ...(additionalRoles || [])]
    .filter(Boolean)
    .some((r) => SEES_ALL_TASK_ROLES.has(r));
}

/**
 * The SCREEN rule: whether a task is the given user's OWN work — assigned to
 * them, or to someone they are actively covering for. Narrower than canSeeTask
 * on purpose: the general lists (My Queue, All Tasks, Insurance, per-month
 * errors) show only this, even though the page loads a wider set.
 * @param {object} task
 * @param {string|null|undefined} userId       the effective user's id
 * @param {Set<string>} [coveredUserIds]        user ids the effective user covers
 * @returns {boolean}
 */
export function isOwnTask(task, userId, coveredUserIds = new Set()) {
  if (!task) return false;
  if (userId && task.assigned_to === userId) return true;
  return (coveredUserIds || new Set()).has(task.assigned_to);
}

// Shared / system task types that never belong in a person's "Created by me" view.
const NOT_CREATED_BY_ME_TYPES = new Set([
  "legal_case",
  "permit_item",
  "licensing_item",
  "recurring_task",
]);

/**
 * The "Created by me" rule: a task the given (effective) user assigned, including
 * ones assigned to someone else. Shared executive review tasks and recurring
 * copies are excluded. Never widens what the page loads (canSeeTask already
 * includes assigned_by); it only selects among rows already visible.
 * @param {object} task
 * @param {string|null|undefined} userId
 * @returns {boolean}
 */
export function isCreatedByMe(task, userId) {
  if (!task || !userId) return false;
  if (NOT_CREATED_BY_ME_TYPES.has(task.task_type)) return false;
  return task.assigned_by === userId;
}

/**
 * Whether the given user id may see a single task — either as a direct party to
 * it, or because they are covering for one of its parties.
 * @param {object} task
 * @param {string|null|undefined} userId       the effective user's id
 * @param {Set<string>} [coveredUserIds]        user ids the effective user covers
 * @returns {boolean}
 */
export function canSeeTask(task, userId, coveredUserIds = new Set()) {
  if (!task) return false;
  const directParties = [
    task.assigned_to,
    task.assigned_by,
    task.reviewer_id,
    task.requested_approver_id,
    task.escalated_to,
  ];
  if (userId && directParties.includes(userId)) return true;
  const covered = coveredUserIds || new Set();
  return (
    covered.has(task.assigned_to) ||
    covered.has(task.reviewer_id) ||
    covered.has(task.requested_approver_id)
  );
}
