// Which residents the AI Help Desk assistant may show to the caller. Pure - unit-tested in
// __tests__/helpAssistantResidentScope.test.ts, and checked against the CLIENT's own helpers in
// src/lib/__tests__/helpAssistantResidentScopeDrift.test.js so the two cannot drift apart.
//
// THE RULE IS THE APP'S EXISTING ONE, restated for the server (nothing new is invented here):
//   * Who is home-limited:   FACILITY_SCOPED_ROLES in src/lib/permissions.js - caregiver, care_home_staff, care_home_admin,
//                            home_admin (legacy names normalized exactly as AuthContext does) - unless they are a platform
//                            admin (AuthContext: role 'admin' or is_admin; "platform admins are NEVER facility-scoped").
//   * Their homes:           the facility_id of their user_facility_access rows, looked up by their email (AuthContext).
//   * A resident's home:     src/lib/limitedResidentView.js residentHomeId() - the ACTIVE assignment's bed -> room -> facility,
//                            else the most recent assignment's.
//   * May they see them:     limitedResidentAccess(): the home must exist and be one of theirs; a resident who has left
//                            (terminal status) is visible only to care_home_admin / home_admin.
//   * IT seat (owner decision, 2026-11-28): primary role it_department gets NO resident look-ups in the assistant at all
//     (find_resident, get_resident_overview and the four billing tools). Assistant only: it changes no app screen, and IT keeps
//     how-to help and navigation. Home Director is unchanged (all-home access).
//   Everyone else (back-office roles incl. Home Director, platform admins) is unrestricted, exactly as today.
// WHY IT IS CODE AND NOT ROW SECURITY: resident, assignment, bed, room, facility and user_facility_access all carry
// the single policy authenticated_all (true), so reading through the caller's own client would NOT narrow anything.
// limitedResidentView.js says the same of the screen rule ("it does not change what the database returns"). Closing it in the
// database is a separate, larger change (docs/agent/SECURITY_REVIEW_BACKLOG.md).
// Every lookup failure FAILS CLOSED: the assistant gets "not permitted", never data.

export const LEGACY_ROLE_ALIASES: Record<string, string> = {
  care_home_admin: "home_admin",
  care_home_director: "home_director",
  care_home_staff: "caregiver",
};
/** Primary roles that get no resident look-ups in the assistant (owner decision). Assistant only; no app screen rule changes. */
export const RESIDENT_BLOCKED_ROLES = new Set(["it_department"]);
export const normalizeRole = (r: string | null | undefined): string | null => (r ? (LEGACY_ROLE_ALIASES[r] ?? r) : null);

/** Mirror of FACILITY_SCOPED_ROLES, after normalization (the legacy names normalize into these two). */
export const HOME_LIMITED_ROLES = new Set(["caregiver", "home_admin", "home_overseer"]);
/** Mirror of CAN_SEE_FORMER in limitedResidentView.js, after normalization. */
export const FORMER_RESIDENT_ROLES = new Set(["home_admin"]);
/** Mirror of the terminal entries of RESIDENT_STATUSES (src/lib/residentStatus.js). */
export const TERMINAL_RESIDENT_STATUSES = new Set(["discharged", "voluntary_left", "evicted", "deceased", "archived"]);
export const isInactiveResident = (status: unknown) => typeof status === "string" && TERMINAL_RESIDENT_STATUSES.has(status);

export const DENIED_TEXT: Record<string, string> = {
  other_home: "This resident is not at one of your homes.",
  former_resident: "This resident has left the home. Ask an administrator if you need their record.",
  no_home: "This resident is not placed at a home you can see.",
  role_blocked: "This login's role is not allowed to look up residents in the assistant.",
  unconfirmed: "Could not confirm which residents this login may see, so nothing is shown.",
};
export const deniedResult = (reason: string) => ({
  error: "not_permitted",
  message: `${DENIED_TEXT[reason] ?? DENIED_TEXT.unconfirmed} Tell the user plainly, and do not guess or describe this resident.`,
});

export type Scope =
  | { kind: "unrestricted" }
  | { kind: "home_limited"; role: string }
  | { kind: "blocked"; role: string }
  | { kind: "denied" };

/**
 * Step 1: who is this caller. `assignments` is their functional_assignment rows (null = the lookup failed).
 * IT (primary role) -> blocked. Platform admin -> unrestricted (AuthContext). No row, two rows, or a failed lookup -> denied (the client takes "the" row by
 * email; two rows would make that a guess, and no row means no role, so nothing to scope by).
 */
export function resolveResidentScope(args: {
  profile: { role?: string | null; is_admin?: boolean | null } | null;
  assignments: { assigned_role?: string | null }[] | null;
}): Scope {
  const { profile, assignments } = args;
  if (!profile) return { kind: "denied" };
  const isAdmin = profile.role === "admin" || profile.is_admin === true;
  const one = Array.isArray(assignments) && assignments.length === 1 ? normalizeRole(assignments[0]?.assigned_role ?? null) : null;
  // The IT seat is blocked by its primary role even when the login is a platform admin (the app keeps IT's screens restricted
  // for admins too: platform admin alone does not widen a functional role).
  if (one && RESIDENT_BLOCKED_ROLES.has(one)) return { kind: "blocked", role: one };
  if (isAdmin) return { kind: "unrestricted" };
  if (!Array.isArray(assignments) || assignments.length !== 1) return { kind: "denied" };
  const role = one;
  if (!role) return { kind: "denied" };
  return HOME_LIMITED_ROLES.has(role) ? { kind: "home_limited", role } : { kind: "unrestricted" };
}

/** Mirror of residentHomeId() in limitedResidentView.js: the active assignment's home, else the latest assignment's. */
export function residentHomeId(
  assignments: { bed_id?: string | null; status?: string | null; start_date?: string | null }[] = [],
  bedMap: Record<string, { room_id?: string | null }> = {},
  roomMap: Record<string, { facility_id?: string | null }> = {},
): string | null {
  const facilityOf = (a: any) => roomMap[bedMap[a?.bed_id]?.room_id as string]?.facility_id || null;
  const active = assignments.find((a) => a.status === "active");
  if (active) return facilityOf(active);
  const latest = [...assignments].sort((a, b) => String(b.start_date || "").localeCompare(String(a.start_date || "")))[0];
  return latest ? facilityOf(latest) : null;
}

/** Mirror of limitedResidentAccess() in limitedResidentView.js. */
export function limitedResidentAccess(args: {
  role: string;
  residentStatus: unknown;
  homeId: string | null;
  allowedFacilityIds: string[] | null;
}): { ok: true } | { ok: false; reason: "no_home" | "other_home" | "former_resident" } {
  if (!args.homeId) return { ok: false, reason: "no_home" };
  if (!Array.isArray(args.allowedFacilityIds) || !args.allowedFacilityIds.includes(args.homeId)) return { ok: false, reason: "other_home" };
  if (isInactiveResident(args.residentStatus) && !FORMER_RESIDENT_ROLES.has(args.role)) return { ok: false, reason: "former_resident" };
  return { ok: true };
}
