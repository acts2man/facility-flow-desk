// Who may cancel a task that a walkthrough made. Plain rules, no imports (permissions.js and the tests both read it).
//
// Owner decision 2026-12-12: only leadership cancels a walkthrough task. The overseer who made it, and the person it is assigned to
// (herself, or the Maintenance Primary), can no longer cancel it. The database enforces it twice: the task guard refuses a direct
// status change to "cancelled" for everyone but a non-signed-in writer, and public.walkthrough_task_cancel(task, reason) is the one way
// in (leadership only: public.overseer__is_leadership()). This list is the screen twin of that function; walkthroughTaskRules.test.js
// reads the migration and fails if the two differ.

/** primary functional roles, exactly the roles public.overseer__is_leadership() accepts */
export const WALKTHROUGH_CANCEL_ROLES = Object.freeze(["executive_director", "app_manager", "home_director", "compliance_manager"]);

/** @param {{ task_type?: string|null }|null|undefined} task */
export function isWalkthroughItemTask(task) {
  return !!task && task.task_type === "walkthrough_item";
}

/** @param {string|null|undefined} functionalRole the PRIMARY functional role (never an additional role, never the platform role) */
export function canCancelWalkthroughTask(functionalRole) {
  return WALKTHROUGH_CANCEL_ROLES.includes(functionalRole);
}

/** The sentence a screen shows where the Cancel button used to be. */
export const WALKTHROUGH_CANCEL_NOTE = "Only a Team Lead, Home Director or executive can cancel a task from a walkthrough.";
