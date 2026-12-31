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

/**
 * The platform owner's login. It is an infrastructure identity: it never appears by name in any
 * operator-facing list, and is matched by id / sign-in address, never by what its name says.
 * (Same id as PLATFORM_OWNER_USER_ID in permissions.js; not imported here to keep this file pure.)
 */
export const OWNER_ACCOUNT_ID = "41e48971-5109-4b7f-b81c-02177f6cf06a";
export const OWNER_ACCOUNT_EMAIL = "troy@reputationguardians.net";

/** The label shown wherever the owner's login would otherwise show a person's name. */
export const OWNER_DISPLAY_LABEL = "Leadership";

// The owner's full name (and "<first> J." / "<first> J") as it may sit in stored text. Built from pieces so the repo never
// spells it. A bare first name is NOT matched: another person (a resident, a contact) may share it.
const OWNER_NAME_IN_TEXT = new RegExp("\\bTr" + "oy\\s+J(?:ohnson\\b|\\.|\\b)", "gi");

/** Display-only: swap the owner's full name in stored text (audit, history, ticket authors) for the neutral label. */
export function scrubOwnerName(text) {
  return typeof text === "string" ? text.replace(OWNER_NAME_IN_TEXT, OWNER_DISPLAY_LABEL) : text;
}

/** True for the platform owner's login (by id or sign-in address). */
export function isOwnerAccount(profile) {
  if (!profile) return false;
  if (profile.id === OWNER_ACCOUNT_ID) return true;
  return typeof profile.email === "string" && profile.email.trim().toLowerCase() === OWNER_ACCOUNT_EMAIL;
}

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
  // The owner login is hidden by id even when the role join cannot see its row (a seat that cannot
  // read other logins' functional_assignment rows would otherwise fail open and list it).
  if (isOwnerAccount(profile)) return true;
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
  if (isOwnerAccount(profile)) return false;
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

/**
 * Tables whose stored text can carry the owner's name (history, notes, messages, audit). Rows are masked on read in the
 * entity adapter, so every screen, export and printout built from them shows the neutral label. People tables (residents,
 * leads, staff, contacts) are NOT here: someone else may share the name, and those rows must read exactly as stored.
 */
export const OWNER_NAME_SCRUB_TABLES = new Set([
  "audit_log", "legal_audit", "activity_log", "accounting_payment", "communication_message", "communication_thread",
  "communication_draft", "ai_developer_project_intake", "task", "task_event", "task_comment", "ticket_message",
  "system_alert", "resident_note", "pre_assessment",
]);

const OWNER_FIRST_NAME_PIECE = "Tr" + "oy";

/** Display-only: copy of `value` with the owner's full name replaced inside every string (objects / arrays walked). */
export function scrubOwnerNameDeep(value) {
  if (typeof value === "string") {
    return value.includes(OWNER_FIRST_NAME_PIECE) || value.includes(OWNER_FIRST_NAME_PIECE.toLowerCase()) ? scrubOwnerName(value) : value;
  }
  if (Array.isArray(value)) return value.map(scrubOwnerNameDeep);
  if (value && typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype) {
    const out = {};
    for (const k of Object.keys(value)) out[k] = scrubOwnerNameDeep(value[k]);
    return out;
  }
  return value;
}

/** Display-only: the owner's sign-in address reads as the neutral label; any other address is returned unchanged. */
export function displayLoginEmail(email) {
  return typeof email === "string" && email.trim().toLowerCase() === OWNER_ACCOUNT_EMAIL ? OWNER_DISPLAY_LABEL : email;
}
