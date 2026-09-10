// Mirrors public.can_see_task() RLS in Supabase. Keep both in sync.
//
// The database enforces task visibility with RLS keyed on the REAL login, so
// "Viewing as" someone else still returns the real user's tasks. These helpers
// re-apply the SAME rule client-side against the EFFECTIVE ("Viewing as")
// identity, so the Tasks page reflects what the impersonated seat would see.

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
