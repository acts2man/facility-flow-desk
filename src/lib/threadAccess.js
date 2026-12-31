/**
 * Thread access control helpers.
 * These determine what CommunicationThread records a user may see or act on.
 */

import { getDualRoles } from "@/lib/dualRoles";
import { isAdminInboxMember } from "@/lib/adminInboxGrant";

const SUPERVISOR_FUNCTIONAL_ROLES = new Set([
  "executive_director", "app_manager", "executive", "director",
]);

/**
 * Returns true if this user/role combo is a supervisor (sees everything).
 */
export function isSupervisorAccess(functionalRole, platformRole) {
  if (platformRole === "admin") return true;
  return SUPERVISOR_FUNCTIONAL_ROLES.has(functionalRole);
}

// ── Standard team inboxes + role-based grants ────────────────────────────────
// The five standard team inboxes shown in Communications (the DEPARTMENTS list
// in SupervisorNavPanel.jsx). "admin" is special: see ADMIN_INBOX_ROLES below.
export const ADMIN_DEPARTMENT_KEY = "admin";
const STANDARD_TEAM_INBOXES = ["placement", "accounting", "resident_services", "billing", "admin"];
const NON_ADMIN_FOUR = ["billing", "accounting", "resident_services", "placement"];

// Role-based team-inbox grants, ADDED on top of a user's own `departments`.
// Keyed on the PRIMARY functional role (the same role string every other gate
// in permissions.js uses), so a new hire into one of these seats gets the
// inboxes automatically — no per-user department edits. (Owner decision
// 2026-11-03.)
//   • accounting_manager / resident_services_coordinator → the four non-admin
//       inboxes (Billing, Accounting, Resident Services, Placement).
//   • office_manager → all five, Admin included (owner-tier seat).
// Supervisors (executives: executive_director / app_manager, or platform admin)
// are handled by isSupervisorAccess and see every inbox regardless of this map.
const ROLE_INBOX_GRANTS = {
  accounting_manager: NON_ADMIN_FOUR,
  resident_services_coordinator: NON_ADMIN_FOUR,
  office_manager: STANDARD_TEAM_INBOXES,
};

// Non-supervisor roles allowed to see the Admin team inbox. Admin is NEVER
// grantable through plain `departments` membership — only supervisors and the
// roles listed here. Enforced in getAccessibleDepartments (and mirrored by the
// SQL twin public.email_recipient_access()).
const ADMIN_INBOX_ROLES = new Set(["office_manager"]);

/**
 * The full set of standard/department team-inbox keys a user may see, as an
 * array. This is the single source of truth for the Communications sidebar
 * list, the per-department thread fetch, the Sent scopes, and the
 * filterThreadsByAccess safety net — change the grants in ONE place (above) and
 * every path follows.
 *
 *   • Supervisors → all five standard inboxes.
 *   • Everyone else → their own `departments` PLUS any ROLE_INBOX_GRANTS for
 *     their functional role, with "admin" removed unless they are an
 *     ADMIN_INBOX_ROLE. A user's non-standard departments (e.g. it_department)
 *     are preserved so existing single-department access is unchanged.
 *
 * Does NOT include the workforce/LLC inbox class — that stays on its own path
 * (getWorkforceInboxScope / the workforce branch of filterThreadsByAccess).
 */
export function getAccessibleDepartments(user, functionalRole) {
  if (isSupervisorAccess(functionalRole, user?.role)) {
    return [...STANDARD_TEAM_INBOXES];
  }
  const set = new Set(getUserDepartments(user));
  for (const d of (ROLE_INBOX_GRANTS[functionalRole] || [])) set.add(d);
  // A dual-role holder (src/lib/dualRoles.js) also gets that role's grants (twin: email_recipient_access()).
  for (const r of getDualRoles()) for (const d of (ROLE_INBOX_GRANTS[r] || [])) set.add(d);
  // A named Admin-inbox member (public.admin_inbox_member) keeps Admin; nobody else without ADMIN_INBOX_ROLES does.
  if (!ADMIN_INBOX_ROLES.has(functionalRole)) set.delete(ADMIN_DEPARTMENT_KEY);
  if (isAdminInboxMember()) set.add(ADMIN_DEPARTMENT_KEY);
  return [...set];
}

// Team inbox key for the per-LLC "timesheet"/workforce inboxes. These are the
// ONLY per-entity team inboxes: rows with inbox_type='team',
// department_key='workforce', department_inbox_id=<LLC code> (e.g. 'LLC-0002'); a company's general inbox adds ':general' to that code and follows the same access.
// Every other team inbox (billing, placement, …) has department_inbox_id null.
export const WORKFORCE_DEPARTMENT_KEY = "workforce";

// Sentinel returned by getWorkforceInboxScope: "every LLC inbox".
export const WORKFORCE_ALL_LLCS = "__all__";

// ── Workforce / LLC inbox class ──────────────────────────────────────────────
// Roles that may see the workforce/LLC inbox class (department_key='workforce')
// WITHOUT being full supervisors — deliberately NOT the supervisor set, so this
// grants ONLY the LLC inboxes and never billing/placement/etc. All roles below
// are unscoped today (not in FACILITY_SCOPED_ROLES), so each sees ALL LLC
// inboxes:
//   • home_director   — home directors oversee facilities across LLCs.
//   • compliance_manager — the "Team Lead" seat (display-only relabel).
//   • office_manager  — owner-tier seat; sees the LLC/timesheet inboxes on top
//       of all five standard inboxes (owner decision 2026-11-03). This is the
//       LLC grant ONLY; office_manager's standard-inbox grant (all five incl.
//       Admin) lives in ROLE_INBOX_GRANTS above.
// Adding a role to the supervisor set would expose every department inbox and
// every individual inbox; this list is the narrow, explicit alternative.
const WORKFORCE_INBOX_ROLES = new Set(["home_director", "compliance_manager", "office_manager"]);

/**
 * The LLC/workforce inbox scope for a NON-supervisor user:
 *   • WORKFORCE_ALL_LLCS — sees every LLC inbox (the unscoped roles above).
 *   • a Set of LLC codes — sees only those inboxes (reserved for a future
 *       facility-scoped role that derives its LLC set from its facilities;
 *       filterThreadsByAccess / the query layer already handle a Set by
 *       matching thread.department_inbox_id).
 *   • null — no special grant (falls back to normal department membership, so a
 *       user with 'workforce' in their departments array is unaffected).
 * Supervisors are intentionally not handled here — they already see everything.
 */
export function getWorkforceInboxScope(functionalRole) {
  if (WORKFORCE_INBOX_ROLES.has(functionalRole)) return WORKFORCE_ALL_LLCS;
  return null;
}

/**
 * Whether the user should be offered the LLC/workforce inboxes in the
 * Communications UI (supervisors, the workforce-inbox roles, or anyone whose
 * departments already include 'workforce'). Used to surface the inbox list.
 */
export function canSeeWorkforceInboxes(functionalRole, platformRole, user) {
  if (isSupervisorAccess(functionalRole, platformRole)) return true;
  if (getWorkforceInboxScope(functionalRole) !== null) return true;
  return getUserDepartments(user).includes(WORKFORCE_DEPARTMENT_KEY);
}

// Whether a single workforce thread is visible under a resolved scope
// (WORKFORCE_ALL_LLCS or a Set of LLC codes). Kept here so the query layer and
// the client safety net apply identical logic.
function workforceThreadInScope(thread, scope) {
  if (scope === WORKFORCE_ALL_LLCS) return true;
  if (scope instanceof Set) return !!thread.department_inbox_id && scope.has(String(thread.department_inbox_id).replace(":general", ""));
  return false;
}

/**
 * Returns the canonical list of departments a user belongs to.
 * Source of truth is `user.departments` (array). Falls back to the legacy
 * single-string `user.department` field for users not yet backfilled.
 * Always returns an array (possibly empty) — never null/undefined.
 */
export function getUserDepartments(user) {
  if (!user) return [];
  if (Array.isArray(user.departments) && user.departments.length > 0) {
    return user.departments.filter(Boolean);
  }
  if (user.department) return [user.department];
  return [];
}

/**
 * Returns a filter object to pass to CommunicationThread queries.
 * Supervisors get an empty filter (all threads).
 * Everyone else gets only their personal inbox + their department team
 * inboxes (one filter per department, since the entities SDK has no IN
 * operator — caller must run one query per dept and merge).
 */
export function getThreadAccessDescriptor(user, functionalRole) {
  if (isSupervisorAccess(functionalRole, user?.role)) {
    return { type: "supervisor" };
  }
  return {
    type: "scoped",
    userId: user?.id,
    userEmail: user?.email,
    departments: getAccessibleDepartments(user, functionalRole),
  };
}

/**
 * Returns true if the given user is a participant on an internal-chat thread.
 * Participants are stored in `thread.notes` as a JSON blob of the form
 * { participant_ids: [...], participant_names: [...], is_group: bool }.
 */
export function isInternalParticipant(thread, user) {
  if (!thread || !user) return false;
  const isInternal =
    thread.source_channel === "internal" ||
    thread.inbox_type === "internal" ||
    thread.department_key === "internal";
  if (!isInternal) return false;

  // Creator always has access.
  if (thread.assigned_to && (thread.assigned_to === user.id || thread.assigned_to === user.email)) {
    return true;
  }

  try {
    const parsed = JSON.parse(thread.notes || "{}");
    const ids = parsed.participant_ids || [];
    if (ids.includes(user.id)) return true;
    if (user.email && ids.includes(user.email)) return true;
  } catch {
    // Malformed notes — fall through to deny.
  }
  return false;
}

/**
 * Client-side filter function — applied as a final safety net after fetching.
 * Always filter results through this even if the query was already scoped.
 *
 * A placement-only user must NEVER see billing threads. A user with
 * [placement, billing] sees threads from BOTH departments and no others.
 */
export function filterThreadsByAccess(threads, user, functionalRole) {
  if (isSupervisorAccess(functionalRole, user?.role)) return threads;

  // Standard/department team inboxes this user may see: own departments +
  // role-based grants, with Admin gated to office_manager (see
  // getAccessibleDepartments). Computed once, not per thread.
  const userDepts = new Set(getAccessibleDepartments(user, functionalRole));

  return threads.filter(t => {
    // Internal chat: only participants
    if (
      t.source_channel === "internal" ||
      t.inbox_type === "internal" ||
      t.department_key === "internal"
    ) {
      return isInternalParticipant(t, user);
    }
    // Personal inbox: only their own
    if (t.inbox_type === "personal") {
      return t.assigned_to === user?.id || t.assigned_to === user?.email;
    }
    // Team inbox.
    if (t.inbox_type === "team") {
      // Workforce/LLC inbox class: granted to the workforce-inbox roles
      // (home_director, compliance_manager) on top of their normal department
      // scope, WITHOUT exposing any other department inbox. A user whose
      // departments already include 'workforce' still matches via the
      // department check below, so this is purely additive.
      if (t.department_key === WORKFORCE_DEPARTMENT_KEY) {
        const scope = getWorkforceInboxScope(functionalRole);
        if (scope !== null && workforceThreadInScope(t, scope)) return true;
      }
      return userDepts.size > 0 && userDepts.has(t.department_key);
    }
    return false;
  });
}