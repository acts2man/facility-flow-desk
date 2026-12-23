// Alert visibility rules — SHARED by AlertBadge (badge counts) and AlertCenter
// (the list + summary cards) so a badge can never disagree with the list it
// summarizes.
//
// Two functional roles get a trimmed alert view (see the alert-visibility-by-
// role change): Home Director and Team Lead (compliance_manager). They saw the
// full alert firehose; most of it is not theirs to action. For these two roles
// ONLY:
//   • four categories are hidden ENTIRELY — nav entries, badges, AlertCenter
//     sections, and the computed "finance" branch: billing, billing_setup,
//     finance, placement. (STEP 1)
//   • every remaining alert must be theirs — assigned_role is their role, their
//     role is in notify_roles, or the alert is assigned to their user id. (STEP 2)
//   • the platform-admin short-circuit must NOT re-widen this. (STEP 4)
//
// Every other functional role keeps its exact prior behavior.

import { getDualRoles } from "@/lib/dualRoles";

// The two roles subject to the trimmed view.
export const RESTRICTED_ALERT_ROLES = new Set([
  "home_director",
  "compliance_manager",
]);

// Categories a restricted role never sees. Hidden as a whole — the row's
// ownership is never even consulted for these. "finance" is the COMPUTED branch
// (invoices/transactions/collections), not a stored alert_domain, but it is
// suppressed for these roles by the same rule.
export const RESTRICTED_HIDDEN_CATEGORIES = new Set([
  "billing",
  "billing_setup",
  "finance",
  "placement",
]);

export function isRestrictedAlertRole(functionalRole) {
  // A dual-role holder (src/lib/dualRoles.js) with a role outside the trimmed set gets that role's full view too.
  if (getDualRoles().some((r) => !RESTRICTED_ALERT_ROLES.has(r))) return false;
  return RESTRICTED_ALERT_ROLES.has(functionalRole);
}

// Whether a role may see a given alert category at all — used to gate nav
// entries, badges, AlertCenter sections, and the Category dropdown, including
// the computed "finance" branch. Non-restricted roles see every category.
// A null/undefined category (the "All Alerts" aggregate) is always allowed here;
// its contents are trimmed row-by-row via filterVisibleAlerts.
export function canSeeAlertCategory(functionalRole, category) {
  if (!category) return true;
  if (isRestrictedAlertRole(functionalRole) && RESTRICTED_HIDDEN_CATEGORIES.has(category)) {
    return false;
  }
  return true;
}

// The STEP 2 ownership test for a restricted role: the alert is theirs when its
// assigned_role is their role, their role appears in notify_roles, or it is
// assigned to their user id. assigned_to_user_id is text — compare as strings.
function restrictedRoleOwnsAlert(alert, functionalRole, uid) {
  if (alert.assigned_role === functionalRole) return true;
  if (Array.isArray(alert.notify_roles) && alert.notify_roles.includes(functionalRole)) return true;
  if (
    uid != null &&
    alert.assigned_to_user_id != null &&
    String(alert.assigned_to_user_id) === uid
  ) {
    return true;
  }
  return false;
}

// Apply the shared SystemAlert visibility rules to a raw alert list. Used
// identically by the badge counts and the Alert Center list/summary so the two
// can never diverge (STEP 3).
//
// Order matters:
//   1. Task-domain alerts are visible ONLY to their assignee — for EVERY user
//      (admins included), applied first so nothing below can widen it.
//   2. Restricted roles (home_director / compliance_manager): hidden categories
//      are dropped outright and every remaining alert must pass the ownership
//      test. This runs BEFORE the admin short-circuit, so a platform-admin
//      user whose functional role is one of these two cannot re-widen it (STEP 4).
//   3. Everyone else keeps prior behavior: admins see all; non-admins are
//      limited only by the placement_approval gate.
export function filterVisibleAlerts(rawAlerts, { functionalRole, userId, isAdmin }) {
  const uid = userId != null ? String(userId) : null;
  const list = Array.isArray(rawAlerts) ? rawAlerts : [];

  // (1) Global task-assignee scoping.
  const taskScoped = list.filter(
    (a) => a.alert_domain !== "task" || (uid && String(a.assigned_to_user_id) === uid),
  );

  // (2) Restricted roles — hide categories + require ownership. BEFORE any
  // admin short-circuit (STEP 4).
  if (isRestrictedAlertRole(functionalRole)) {
    return taskScoped.filter(
      (a) =>
        !RESTRICTED_HIDDEN_CATEGORIES.has(a.alert_domain) &&
        restrictedRoleOwnsAlert(a, functionalRole, uid),
    );
  }

  // (3) Admins (non-restricted) see everything else.
  if (isAdmin) return taskScoped;

  // (3) Non-admins — placement-approval gate only; all other domains pass.
  return taskScoped.filter((a) => {
    if (a.alert_type === "placement_approval") {
      return functionalRole === "home_director" || functionalRole === "executive_director";
    }
    return true;
  });
}
