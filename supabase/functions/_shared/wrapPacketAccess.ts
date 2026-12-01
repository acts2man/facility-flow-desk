// Who may call submit-wrap-packet. Pure - unit-tested in __tests__/wrapPacketAccess.test.ts, and the real handler is
// driven end to end in __tests__/submitWrapPacket.handler.test.ts.
//
// WHY. The function reads a resident's documents on a SERVICE-ROLE client (row security does not apply), mints 7-day
// signed links for them, and emails them through Resend (email_sandbox is OFF on live, so the mail is real). Before this
// it never looked at who was calling. verify_jwt=true only makes the gateway require SOME valid project JWT, and the
// public anon key is one (it ships in the web app), so anyone holding that key could have a resident's wrap packet sent.
//
// THE RULE. A login may submit a wrap packet only if it could OPEN one of the two screens that have the Submit button:
//   - the Billing tab of /residents/:id   (src/components/billing/WrapPacketSection.jsx)
//   - the activation wizard               (/activation/:residentId, Step6Summary in ActivationSteps.jsx)
// AND is not one of the seats leadership has excluded (compliance_manager). The first part is computed from
// src/lib/permissions.js (canAccess + canSeeResidentBillingTab + isLimitedResidentViewer), and
// src/lib/__tests__/wrapPacketAccessMirror.test.js fails if WRAP_PACKET_ROLES ever differs from what those functions say
// minus the exclusion list kept in that test.
//
// In order, every step fails closed (a lookup error counts as "no"):
//   1. an Authorization bearer token exists and is a signed-in USER session (not the anon key, not an sb_publishable_ /
//      sb_secret_ key, not a malformed token);
//   2. the auth server confirms it (a forged or expired JWT fails here) and the login is not banned;
//   3. the login has exactly one user_profile row and it is active (NO exception for any email);
//   4. the login has at most one functional_assignment row, and its role (legacy names normalised; a platform admin with
//      no row counts as app_manager, as AuthContext does) is in WRAP_PACKET_ROLES.
// Only after all four does the caller of this module create the service-role client. Every read here is made with the
// CALLER'S OWN token (both tables are readable by any signed-in login, which is how the app resolves roles itself).
//
// Only the PRIMARY role counts, like every database twin in this repo. The UI also lets a login in through an
// additional role or a tab grant; no real login on live (2026-11-29) relies on that for these two screens. A login that
// does would be refused here and is the owner's call to widen (add the role to WRAP_PACKET_ROLES and the mirror test).
//
// Every refusal is the SAME body, so a caller learns nothing about which step failed; the reason is only logged.

import { extractBearer, looksLikeUserSessionJwt } from "./triageAccess.ts";

/**
 * Primary functional roles that may SEND a wrap packet. Every role here can open a screen with the Submit button
 * (checked against permissions.js by a test), but not every role that can open one is here: compliance_manager (Team
 * Lead) opens both screens and is deliberately NOT allowed to send (leadership decision). The client mirror that hides
 * the send control is src/lib/wrapPacketSendAccess.js; a test fails if the two lists differ.
 */
export const WRAP_PACKET_ROLES: readonly string[] = [
  "app_manager",
  "executive_director",
  "office_manager",
  "accounting_manager",
  "resident_services_coordinator",
];

// AuthContext.jsx normalises these legacy names before any permission check.
const LEGACY_ROLE_ALIASES: Record<string, string> = {
  care_home_admin: "home_admin",
  care_home_director: "home_director",
  care_home_staff: "caregiver",
};

/** Body of every refusal. The function answers HTTP 200 + a success flag (its existing convention), never a 401/403. */
export const NOT_ALLOWED_BODY = {
  success: false,
  error: "Not allowed. Your login cannot submit wrap packets.",
} as const;

export type RefuseReason =
  | "no_credentials"
  | "not_a_user_token"
  | "client_failed"
  | "invalid_token"
  | "user_banned"
  | "no_profile"
  | "profile_inactive"
  | "assignment_lookup_failed"
  | "ambiguous_assignment"
  | "no_role"
  | "role_not_allowed";

export type Allowed = { ok: true; userId: string; email: string; role: string };
export type Refused = { ok: false; reason: RefuseReason };

/** The slice of a supabase-js client this module uses, so tests can pass a plain object. */
export type UserClient = {
  auth: {
    getUser(token: string): Promise<{
      data: { user: { id: string; banned_until?: string | null } | null } | null;
      error: unknown;
    }>;
  };
  from(table: string): any;
};

/** The role the app would give this login (mirror of AuthContext.jsx), or null for "no role". */
export function resolveRole(platformRole: unknown, assignedRole: unknown): string | null {
  const raw = typeof assignedRole === "string" ? assignedRole.trim() : "";
  const role = raw ? (LEGACY_ROLE_ALIASES[raw] ?? raw) : null;
  if (role) return role;
  // Platform admin means user_profile.role = 'admin' ONLY (is_admin alone never reaches the client).
  return platformRole === "admin" ? "app_manager" : null;
}

/**
 * @param userClientFor builds a client that carries THIS token (anon key as apikey + the token as Authorization).
 *        It may throw (e.g. the anon key env var is missing); that is a refusal.
 */
export async function authorizeWrapPacketCaller(args: {
  authHeader: string | null | undefined;
  userClientFor: (token: string) => UserClient;
  nowMs?: number;
  /**
   * Roles that pass step 4. Defaults to WRAP_PACKET_ROLES, so submit-wrap-packet is unchanged. mc-referral-send passes
   * its own list (the MasterCare Long-Term track roles) and reuses steps 1-3 exactly as they are.
   */
  roles?: readonly string[];
}): Promise<Allowed | Refused> {
  const token = extractBearer(args.authHeader);
  if (!token) return { ok: false, reason: "no_credentials" };
  if (!looksLikeUserSessionJwt(token)) return { ok: false, reason: "not_a_user_token" };

  let client: UserClient;
  try { client = args.userClientFor(token); } catch { return { ok: false, reason: "client_failed" }; }

  let userId = "";
  try {
    const { data, error } = await client.auth.getUser(token);
    if (error || !data?.user?.id) return { ok: false, reason: "invalid_token" };
    userId = data.user.id;
    const banned = data.user.banned_until;
    if (banned) {
      const until = Date.parse(banned);
      if (Number.isNaN(until) || until > (args.nowMs ?? Date.now())) return { ok: false, reason: "user_banned" };
    }
  } catch { return { ok: false, reason: "invalid_token" }; }

  let profile: { id?: string; email?: string | null; role?: string | null; is_active?: boolean | null } | null = null;
  try {
    const { data, error } = await client.from("user_profile").select("id, email, role, is_active").eq("id", userId).maybeSingle();
    if (error || !data) return { ok: false, reason: "no_profile" };
    profile = data;
  } catch { return { ok: false, reason: "no_profile" }; }
  if (profile!.is_active !== true) return { ok: false, reason: "profile_inactive" };
  const email = typeof profile!.email === "string" ? profile!.email : "";
  if (!email) return { ok: false, reason: "no_profile" };

  let rows: { assigned_role?: string | null }[] = [];
  try {
    const { data, error } = await client.from("functional_assignment").select("assigned_role").eq("user_email", email);
    if (error || !Array.isArray(data)) return { ok: false, reason: "assignment_lookup_failed" };
    rows = data;
  } catch { return { ok: false, reason: "assignment_lookup_failed" }; }
  // The app takes "the" row by email; two rows would make that a guess.
  if (rows.length > 1) return { ok: false, reason: "ambiguous_assignment" };

  const role = resolveRole(profile!.role, rows[0]?.assigned_role);
  if (!role) return { ok: false, reason: "no_role" };
  if (!(args.roles ?? WRAP_PACKET_ROLES).includes(role)) return { ok: false, reason: "role_not_allowed" };

  return { ok: true, userId, email, role };
}
