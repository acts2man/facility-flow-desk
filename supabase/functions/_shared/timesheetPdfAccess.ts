// Who may call render-timesheet-pdf. Pure — unit-tested in
// __tests__/timesheetPdfAccess.test.ts; index.ts wires the real clients in.
//
// Before this gate the function ran every request on the service role with
// verify_jwt off, so the public anon key alone produced any caregiver's
// pay-period sheet, rates and totals included.
//
//   no Bearer token, or a token that is not a signed-in user  → 401
//   the service-role key                                       → allowed (server callers)
//   'period' (prints pay rates)  → the caller can open /timesheets (owner decision
//                                  2026-10-17: everyone with the page may have the
//                                  sheet, rates included) → else 403
//   'daily'  (no money)          → the timecard is read with the CALLER's token, so
//                                  the table's own permissions decide → else 404
//
// Every check fails closed: a lookup error counts as "no".

import { extractBearer } from "./triageAccess.ts";
import { timingSafeEqual } from "./diagToken.ts";

export type Refusal = { ok: false; status: 400 | 401 | 403 | 404; error: string };

// ── Who can open /timesheets ────────────────────────────────────────────────
// A copy of the client's rule, which lives in three places:
//   • AuthContext.jsx   — the primary role is the user's functional_assignment
//                         row (legacy names normalized); a platform admin with
//                         no row defaults to app_manager. Platform admin means
//                         user_profile.role = 'admin' ONLY: base44.auth.me()
//                         never passes is_admin to the client, so is_admin alone
//                         gets Pending Access there and must get 403 here.
//   • AuthenticatedRoutes.jsx — inactive logins get Under Construction (Troy's
//                         email excepted); a non-admin with no role gets
//                         Pending Access.
//   • permissions.canAccess("/timesheets") — the four blanket roles, a platform
//                         admin with no role, or a tab_access token that expands
//                         to /timesheets. No ROLE_NAV_ACCESS allow-list has it.
// src/lib/__tests__/timesheetsPeriodPdfGate.test.js checks this against
// canAccess for every role and tab token, so the two cannot drift silently.
export const TIMESHEETS_BLANKET_ROLES = ["app_manager", "executive_director", "office_manager", "compliance_manager"];
export const TIMESHEETS_TAB_TOKENS = ["Workforce", "Workforce:timesheets"];
const TROY_EMAIL = "troy@reputationguardians.net";
const LEGACY_ROLE_ALIASES: Record<string, string> = {
  care_home_admin: "home_admin",
  care_home_director: "home_director",
  care_home_staff: "caregiver",
};

export type ProfileRow = {
  email?: string | null; role?: string | null; is_admin?: boolean | null;
  is_active?: boolean | null; tab_access?: unknown;
};
export type AssignmentRow = { assigned_role?: string | null };

/**
 * True when this login would be let onto a Workforce page whose route rule is "the four blanket roles,
 * a platform admin with no role, or a tab_access token in `tokens`" (plus `extraRoles` where a page also
 * lists a role in ROLE_NAV_ACCESS). Fails closed on odd input. /timesheets and /scheduling are both
 * this shape; src/lib/__tests__ checks each copy against the client's canAccess.
 */
export function canOpenWorkforcePage(
  profile: ProfileRow | null,
  assignments: AssignmentRow[] | null,
  tokens: readonly string[],
  extraRoles: readonly string[] = [],
): boolean {
  if (!profile || !Array.isArray(assignments)) return false;
  // The client takes "the" row by email; two rows would make that a guess.
  if (assignments.length > 1) return false;
  if (profile.is_active !== true && profile.email !== TROY_EMAIL) return false;
  // role only — is_admin never reaches the client (see the note above).
  const isPlatformAdmin = profile.role === "admin";
  const raw = assignments[0]?.assigned_role ?? null;
  let role = raw ? (LEGACY_ROLE_ALIASES[raw] ?? raw) : null;
  if (!role && isPlatformAdmin) role = "app_manager";
  if (!role) return false;
  if (TIMESHEETS_BLANKET_ROLES.includes(role) || extraRoles.includes(role)) return true;
  const tabs = Array.isArray(profile.tab_access) ? profile.tab_access : [];
  return tabs.some((t) => typeof t === "string" && tokens.includes(t));
}

/** True when this login would be let onto /timesheets. Fails closed on odd input. */
export function canOpenTimesheetsPage(profile: ProfileRow | null, assignments: AssignmentRow[] | null): boolean {
  return canOpenWorkforcePage(profile, assignments, TIMESHEETS_TAB_TOKENS);
}

export type Caller =
  | { ok: true; kind: "service"; token: string }
  | { ok: true; kind: "user"; token: string; userId: string };

/**
 * Step 1: who is calling. `getUser` must verify the token with the auth
 * server (supabase.auth.getUser) and resolve to null on any failure — the
 * anon key, an expired session and a forged token all land here.
 */
export async function identifyCaller(args: {
  authHeader: string | null | undefined;
  serviceKey: string | null | undefined;
  getUser: (token: string) => Promise<{ id: string } | null>;
}): Promise<Caller | Refusal> {
  const token = extractBearer(args.authHeader);
  if (!token) return { ok: false, status: 401, error: "unauthorized" };
  if (args.serviceKey && timingSafeEqual(token, args.serviceKey)) {
    return { ok: true, kind: "service", token };
  }
  let user: { id: string } | null = null;
  try { user = await args.getUser(token); } catch { user = null; }
  if (!user?.id) return { ok: false, status: 401, error: "unauthorized" };
  return { ok: true, kind: "user", token, userId: user.id };
}

/**
 * Step 2: may this caller have this PDF. For a signed-in user, both callbacks
 * must run with that user's own token (never the service role). For 'daily'
 * the timecard row the caller could read is handed back, so the renderer uses
 * exactly that row.
 */
export async function authorizeRender<T = Record<string, unknown>>(args: {
  caller: Caller;
  type: unknown;
  timecardId?: unknown;
  canOpenTimesheets: () => Promise<boolean>;
  readTimecard: (id: string) => Promise<T | null>;
}): Promise<{ ok: true; timecard?: T } | Refusal> {
  const { caller, type } = args;
  if (type !== "daily" && type !== "period") return { ok: false, status: 400, error: "unknown_type" };
  if (caller.kind === "service") return { ok: true };

  if (type === "period") {
    let allowed = false;
    try { allowed = (await args.canOpenTimesheets()) === true; } catch { allowed = false; }
    return allowed ? { ok: true } : { ok: false, status: 403, error: "forbidden" };
  }

  const id = typeof args.timecardId === "string" ? args.timecardId : "";
  if (!id) return { ok: false, status: 400, error: "missing_params" };
  let tc: T | null = null;
  try { tc = await args.readTimecard(id); } catch { tc = null; }
  // Same answer whether the row is missing or hidden from this caller.
  return tc ? { ok: true, timecard: tc } : { ok: false, status: 404, error: "timecard_not_found" };
}
