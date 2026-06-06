/**
 * Thread access control helpers.
 * These determine what CommunicationThread records a user may see or act on.
 */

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
    departments: getUserDepartments(user),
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

  const userDepts = new Set(getUserDepartments(user));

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
    // Team inbox: any of the user's assigned departments.
    if (t.inbox_type === "team") {
      return userDepts.size > 0 && userDepts.has(t.department_key);
    }
    return false;
  });
}