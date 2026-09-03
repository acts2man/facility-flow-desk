// ── Authorization-renewal tasks ──────────────────────────────────────────────
//
// The nightly `sync_payer_auth_tasks()` pass raises one task per billing profile
// whose payer authorization is running out:
//
//   task_type          = 'auth_renewal'
//   source_entity_type = 'billing_profile'
//   source_entity_id   = the billing_profile.id
//
// The point of the task is a single next action: put the NEW authorization
// dates on the profile. Everything here exists to make that one click away from
// the task, instead of a hunt through the resident record.
//
// ⚠️ THESE TASKS ARE NEVER COMPLETED FROM THE CLIENT. The same nightly sync
// closes one out once the profile carries an end date in the future — that way
// the task and the data can never disagree (a task closed by hand over a
// profile nobody actually updated is exactly the failure this replaces). Do not
// add a "mark done" button here.

export const AUTH_RENEWAL_TASK_TYPE = "auth_renewal";
export const BILLING_PROFILE_SOURCE = "billing_profile";

/** Is this task the nightly sync's "renew this authorization" item? */
export function isAuthRenewalTask(task) {
  return (
    task?.task_type === AUTH_RENEWAL_TASK_TYPE &&
    task?.source_entity_type === BILLING_PROFILE_SOURCE
  );
}

/**
 * Deep link to the resident's billing tab with the authorization editor open.
 *
 * `?focus=authorization` is read by ResidentBillingTab, which selects the
 * Billing Profiles sub-tab and opens the primary profile's authorization
 * editor — the same path the billing checklist uses.
 *
 * @param {string} residentId
 * @returns {string|null} null when the task carries no resident link
 */
export function billingAuthorizationHref(residentId) {
  if (!residentId) return null;
  return `/residents/${residentId}?tab=billing&sub=profiles&focus=authorization`;
}
