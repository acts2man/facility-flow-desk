/**
 * Role-based follow-up assignment helpers (PURE — no React / data-layer imports,
 * so these are unit-testable in a node environment). The React Query hooks that
 * read functional_assignment / note_follow_up live in
 * `src/hooks/useFollowUpAssignment.js` and build on these.
 *
 * A note follow-up (`note_follow_up`) is assigned to EITHER a specific user
 * (`assigned_to_user_id`) OR a functional role (`assigned_to_role`) — never both
 * (enforced by the `note_follow_up_single_assignee` CHECK constraint). Functional
 * roles are the permission roles stored on `functional_assignment` (a user holds a
 * role if it equals their `assigned_role` OR appears in their `additional_roles`).
 * `user_profile.role` is admin/user RBAC and is NEVER used as a functional role.
 *
 * This module centralises:
 *   - the assignee-dropdown value encoding (self / person id / "role:<role>"),
 *   - role normalisation + humanised labels for the Roles section,
 *   - deriving the current user's role set from resolved auth state.
 */
import { roleDisplayName } from "@/lib/permissions";

// ── Assignee-dropdown value encoding ─────────────────────────────────────────
// A single <Select> carries one string value across three sections. People use
// their raw user id (a UUID); roles are prefixed so they never collide with an
// id; "Myself" is a sentinel resolved to the current user id at write time.
export const SELF_ASSIGNEE = "__self__";
export const ROLE_VALUE_PREFIX = "role:";

/** Encode a functional role as a dropdown option value. */
export function roleAssigneeValue(role) {
  return `${ROLE_VALUE_PREFIX}${role}`;
}

/**
 * Resolve a dropdown value into the either/or write shape. Exactly one of
 * `assigned_to_user_id` / `assigned_to_role` is non-null (the DB constraint
 * rejects both being set).
 * @param {string} value  dropdown value (SELF_ASSIGNEE | user id | "role:<role>")
 * @param {string|null|undefined} currentUserId  resolves the "Myself" sentinel
 * @returns {{assigned_to_user_id: string|null, assigned_to_role: string|null}}
 */
export function parseAssigneeValue(value, currentUserId) {
  if (value === SELF_ASSIGNEE) {
    return { assigned_to_user_id: currentUserId ?? null, assigned_to_role: null };
  }
  if (typeof value === "string" && value.startsWith(ROLE_VALUE_PREFIX)) {
    return { assigned_to_user_id: null, assigned_to_role: value.slice(ROLE_VALUE_PREFIX.length) };
  }
  return { assigned_to_user_id: value || null, assigned_to_role: null };
}

// ── Role normalisation + labels ──────────────────────────────────────────────
// Legacy functional-role aliases -> canonical names. MUST stay in sync with
// LEGACY_ROLE_ALIASES in AuthContext.jsx: AuthContext normalises the current
// user's roles, so role strings gathered here (and written onto follow-ups) must
// normalise the same way or a legacy value would never match a held role.
const LEGACY_ROLE_ALIASES = {
  care_home_admin: "home_admin",
  care_home_director: "home_director",
  care_home_staff: "caregiver",
};

/** Normalise a stored functional-role string to its canonical name. */
export function normalizeFunctionalRole(role) {
  if (!role) return role;
  return LEGACY_ROLE_ALIASES[role] || role;
}

/**
 * Human-readable label for a role assignment, suffixed so it is clearly a role
 * and not a person, e.g. `resident_services_coordinator` -> "Resident Services
 * Coordinator (role)".
 */
export function roleOptionLabel(role) {
  return `${roleDisplayName(role)} (role)`;
}

/**
 * Distinct functional roles that at least one user holds, gathered from a list
 * of `functional_assignment` rows (union of every `assigned_role` and every
 * entry in each `additional_roles` array). Normalised, de-duped, and sorted by
 * their humanised label.
 * @param {Array<{assigned_role?:string, additional_roles?:string[]}>} assignments
 * @returns {string[]} canonical role strings
 */
export function distinctFunctionalRoles(assignments) {
  const set = new Set();
  for (const a of assignments || []) {
    const primary = normalizeFunctionalRole(a?.assigned_role);
    if (primary) set.add(primary);
    const extra = Array.isArray(a?.additional_roles) ? a.additional_roles : [];
    for (const r of extra) {
      const n = normalizeFunctionalRole(r);
      if (n) set.add(n);
    }
  }
  return [...set].sort((x, y) => roleDisplayName(x).localeCompare(roleDisplayName(y)));
}

/**
 * The canonical set of functional roles the current user holds — their
 * `assigned_role` plus every `additional_roles` entry — normalised + de-duped.
 * @param {string|null|undefined} functionalRole  the user's assigned_role
 * @param {string[]|null|undefined} additionalRoles  their additional_roles
 * @returns {string[]}
 */
export function currentUserRoleList(functionalRole, additionalRoles) {
  const set = new Set();
  const primary = normalizeFunctionalRole(functionalRole);
  if (primary) set.add(primary);
  for (const r of additionalRoles || []) {
    const n = normalizeFunctionalRole(r);
    if (n) set.add(n);
  }
  return [...set];
}

/**
 * Display label for a follow-up's assignee. Returns the humanised role label
 * (with the "(role)" indicator) when the follow-up is role-assigned, otherwise
 * the user's display name. Never crashes / blanks when `assigned_to_user_id` is
 * null (role-assigned follow-ups legitimately have no user id).
 * @param {object|null} followUp  needs assigned_to_role / assigned_to_user_id
 * @param {Record<string, object>} [userMap]  id -> user record
 */
export function followUpAssigneeLabel(followUp, userMap) {
  if (!followUp) return "Unassigned";
  if (followUp.assigned_to_role) return roleOptionLabel(followUp.assigned_to_role);
  const id = followUp.assigned_to_user_id;
  if (!id) return "Unassigned";
  const u = userMap?.[id];
  return u ? (u.full_name || u.email || id) : "Unknown";
}

/**
 * Bucket follow-up-bearing items into ordered display sections:
 *   1. "Assigned to me" — items whose follow-up has `assigned_to_user_id`
 *      matching the current user (direct personal assignments).
 *   2. the user's PRIMARY role (`assigned_role`), if it has items.
 *   3. each ADDITIONAL (backup-coverage) role, alphabetised by humanised label,
 *      each with `isBackup: true`.
 *
 * Empty sections are omitted. Item order WITHIN a section is preserved from the
 * input, so callers pass items already sorted (overdue first, due date asc).
 * A role-assigned item always lands in exactly one section (its
 * `assigned_to_role` matches at most one held role), so nothing is double-counted
 * or dropped — the hook only returns rows matching the user id or a held role.
 *
 * @param {Array<any>} items
 * @param {object} opts
 * @param {string|null} [opts.userId]
 * @param {string|null} [opts.primaryRole]     normalised `assigned_role`
 * @param {string[]} [opts.additionalRoles]    normalised `additional_roles` (excl. primary)
 * @param {(item:any)=>object} [opts.getFollowUp]  extract the follow-up row from an item
 * @returns {Array<{key:string,label:string,isBackup:boolean,role:string|null,items:any[]}>}
 */
export function groupFollowUpsBySection(items, { userId, primaryRole, additionalRoles = [], getFollowUp = (x) => x } = {}) {
  const list = Array.isArray(items) ? items : [];
  const sections = [];

  // 1. Assigned to me — direct personal assignments (never role-assigned).
  const mine = list.filter((it) => {
    const fu = getFollowUp(it);
    return fu && !fu.assigned_to_role && fu.assigned_to_user_id && fu.assigned_to_user_id === userId;
  });
  if (mine.length) sections.push({ key: "me", label: "Assigned to me", isBackup: false, role: null, items: mine });

  // 2 + 3. Role sections — primary first, then additional roles alphabetised by label.
  const ordered = [];
  if (primaryRole) ordered.push({ role: primaryRole, isBackup: false });
  const extras = [...new Set((additionalRoles || []).filter((r) => r && r !== primaryRole))]
    .sort((a, b) => roleDisplayName(a).localeCompare(roleDisplayName(b)));
  for (const r of extras) ordered.push({ role: r, isBackup: true });

  for (const { role, isBackup } of ordered) {
    const roleItems = list.filter((it) => {
      const fu = getFollowUp(it);
      return fu && fu.assigned_to_role === role;
    });
    if (roleItems.length) {
      sections.push({ key: `role:${role}`, label: roleDisplayName(role), isBackup, role, items: roleItems });
    }
  }

  return sections;
}

/**
 * The assignee-dropdown value for a follow-up's CURRENT assignee — the inverse
 * of parseAssigneeValue. The current user maps to "Myself"; a role maps to
 * "role:<role>"; anyone else is their user id. Unassigned -> "".
 * @param {object|null} followUp  needs assigned_to_role / assigned_to_user_id
 * @param {string|null|undefined} currentUserId
 * @returns {string}
 */
export function assigneeValueFor(followUp, currentUserId) {
  if (!followUp) return "";
  if (followUp.assigned_to_role) return roleAssigneeValue(followUp.assigned_to_role);
  const id = followUp.assigned_to_user_id;
  if (!id) return "";
  return currentUserId && id === currentUserId ? SELF_ASSIGNEE : id;
}
