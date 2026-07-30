/**
 * User-visibility helpers for operator-facing people pickers (PURE — no React /
 * data-layer imports, so these are unit-testable in a node environment).
 *
 * WHY THIS EXISTS
 * ---------------
 * Every people picker (Tasks "Assign to", reviewer selector, follow-up assignee,
 * @mention lists, staff/team directories, notification-recipient lists) sources
 * its list from `user_profile` rows where `is_active = true`. That over-shares:
 *
 *   - The app builder (`app_manager`) and IT (`it_department`) are SYSTEM users.
 *     They must NEVER render inside operator-facing UI — they are infrastructure
 *     identities, not staff a facility operator picks from a list.
 *   - Caregivers are real staff (they belong in a staff directory) but are not
 *     back-office task assignees, reviewers, or escalation targets.
 *
 * This module centralises the two predicates so every picker filters the same
 * way, in the DATA layer (filter the fetched array) — never via CSS/display:none.
 *
 * ROLE RESOLUTION
 * ---------------
 * A user's functional role is `functional_assignment.assigned_role`, joined to
 * `user_profile.email` CASE-INSENSITIVELY (`lower(functional_assignment
 * .user_email) = lower(user_profile.email)`). `user_profile.role` is admin/user
 * RBAC and is NEVER used here (mirrors the note in followUpAssignment.js).
 *
 * FAIL OPEN — a user with NO `functional_assignment` row is NOT a system user and
 * IS assignable. We never hide a real operator just because their role is
 * unknown; we only hide identities we can positively confirm are system/
 * non-assignable roles.
 */

/** Functional roles that are pure infrastructure identities — hidden everywhere
 *  operator-facing. */
export const SYSTEM_ROLES = ["app_manager", "it_department"];

/** Roles that must not appear as a task assignee / reviewer / escalation target.
 *  Superset of SYSTEM_ROLES plus caregivers (real staff, but not back-office
 *  assignees). */
export const NON_ASSIGNABLE_ROLES = [...SYSTEM_ROLES, "caregiver"];

/** Normalise a role string for comparison (trim + lowercase). */
function normRole(role) {
  return typeof role === "string" ? role.trim().toLowerCase() : "";
}

/** Normalise an email for the case-insensitive join. */
function normEmail(email) {
  return typeof email === "string" ? email.trim().toLowerCase() : "";
}

/**
 * Build a case-insensitive `email -> assigned_role` lookup from
 * `functional_assignment` rows. Keys are lower-cased emails.
 * @param {Array<{user_email?:string, assigned_role?:string}>} assignments
 * @returns {Record<string, string>}
 */
export function buildRoleByEmail(assignments) {
  const map = {};
  for (const a of assignments || []) {
    const email = normEmail(a?.user_email);
    if (!email) continue;
    // First writer wins is fine — a user has one functional_assignment row; if
    // duplicates exist, any of them is an equally valid role source.
    if (!(email in map)) map[email] = a?.assigned_role ?? null;
  }
  return map;
}

/**
 * Resolve a profile's functional role via the case-insensitive email join.
 * Accepts EITHER a pre-built `email -> role` map (from buildRoleByEmail) OR an
 * array of raw `functional_assignment` rows. Returns null when the profile has
 * no email or no matching assignment (fail-open).
 * @param {{email?:string}} profile
 * @param {Record<string,string>|Array<object>|null|undefined} roleSource
 * @returns {string|null} canonical (raw) assigned_role, or null
 */
export function resolveUserRole(profile, roleSource) {
  const email = normEmail(profile?.email);
  if (!email) return null;
  const map = Array.isArray(roleSource) ? buildRoleByEmail(roleSource) : roleSource || {};
  return map[email] ?? null;
}

/**
 * True when the profile's functional role is a SYSTEM role (app_manager /
 * it_department). These must not render in ANY operator-facing picker/directory.
 * Fails open: unknown role -> false.
 * @param {{email?:string}} profile
 * @param {Record<string,string>|Array<object>} roleSource  role map or fa rows
 */
export function isSystemUser(profile, roleSource) {
  return SYSTEM_ROLES.includes(normRole(resolveUserRole(profile, roleSource)));
}

/**
 * True when the profile MAY be offered as a task assignee / reviewer /
 * escalation target — i.e. its role is NOT in NON_ASSIGNABLE_ROLES (system roles
 * OR caregiver). Fails open: unknown role -> true (still assignable).
 * @param {{email?:string}} profile
 * @param {Record<string,string>|Array<object>} roleSource  role map or fa rows
 */
export function isAssignable(profile, roleSource) {
  return !NON_ASSIGNABLE_ROLES.includes(normRole(resolveUserRole(profile, roleSource)));
}

/**
 * Convenience factory: bind a set of `functional_assignment` rows once and get
 * back the predicates pre-applied, so callers don't thread the role source
 * through every call. Handy in components that filter/map a user list.
 * @param {Array<object>|Record<string,string>} roleSource  fa rows or role map
 */
export function makeUserVisibility(roleSource) {
  const map = Array.isArray(roleSource) ? buildRoleByEmail(roleSource) : roleSource || {};
  return {
    roleByEmail: map,
    roleFor: (profile) => resolveUserRole(profile, map),
    isSystemUser: (profile) => isSystemUser(profile, map),
    isAssignable: (profile) => isAssignable(profile, map),
    /** Drop system users from a profile list (operator-facing directories). */
    visibleUsers: (profiles) => (profiles || []).filter((p) => !isSystemUser(p, map)),
    /** Keep only assignable users (task assignee / reviewer / escalation). */
    assignableUsers: (profiles) => (profiles || []).filter((p) => isAssignable(p, map)),
  };
}
