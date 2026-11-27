// Who may ask crm-send-messages to send an email.
//
// The function is deployed with verify_jwt OFF and, until this file, checked nothing: anyone who knew its address could
// send mail from the CRM sender. It must stay verify_jwt OFF, because three database functions (the time-off notices)
// call it from the database and cannot present a login; the lock is therefore this check, in the code.
//
// Accepted, in this order:
//   (a) the service key, as a Bearer token OR in the `apikey` header (server callers: send-alert-task-emails,
//       task-reminder-sweep). supabase-js sends a new-style `sb_secret_...` key ONLY in `apikey` and no Authorization
//       header, so a check that read Authorization alone saw those callers as anonymous (2026-11-27: 30 `no_credentials`
//       lines from the 15:00 UTC task-reminder-sweep);
//   (b) the scheduler token, in the request body as `cron_token`, compared with the CRON_TOKEN secret (database callers,
//       same pattern as the cron jobs in CLAUDE.md section 11);
//   (c) a signed-in user: a Bearer user token that Auth accepts AND whose user_profile is active AND whose login is not banned.
// Refused: no credential, the public (anon) key, a token Auth does not know, an inactive profile, a banned login.
//
// Pure on purpose (the lookup is passed in) so every case is tested without a network.

export type AuthVia = "service_key" | "scheduler_token" | "signed_in_user";
export type RefuseReason =
  | "no_credentials"
  | "anon_key"
  | "invalid_token"
  | "profile_inactive"
  | "user_banned"
  | "lookup_failed";
export type AuthDecision = { ok: true; via: AuthVia } | { ok: false; reason: RefuseReason };

export interface UserCheck {
  /** is_active on the caller's user_profile (false when there is no profile). */
  active: boolean;
  /** auth.users.banned_until as an ISO string, or null. */
  bannedUntil: string | null;
}

export interface AuthInput {
  bearer: string;
  /** The `apikey` request header (may be empty). Accepted ONLY when it equals the service key. */
  apikey?: string;
  bodyToken: unknown;
  anonKey: string;
  serviceKey: string;
  cronToken: string;
  /** Returns null when Auth does not accept the token. May throw. */
  lookupUser: (jwt: string) => Promise<UserCheck | null>;
  nowMs?: number;
}

/** Constant-time string compare (no early exit on the first differing character). */
export function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export function bearerToken(header: string | null | undefined): string {
  return (header ?? "").replace(/^Bearer\s+/i, "").trim();
}

export async function decideCrmSendAuth(i: AuthInput): Promise<AuthDecision> {
  const bearer = i.bearer ?? "";
  const apikey = i.apikey ?? "";
  // The service key may arrive in either header. An unset service key accepts nothing (otherwise "" would match "").
  if (i.serviceKey && ((bearer && safeEqual(bearer, i.serviceKey)) || (apikey && safeEqual(apikey, i.serviceKey)))) {
    return { ok: true, via: "service_key" };
  }

  // An unset or empty CRON_TOKEN accepts nothing (otherwise "" would match "").
  if (i.cronToken && typeof i.bodyToken === "string" && i.bodyToken && safeEqual(i.bodyToken, i.cronToken)) {
    return { ok: true, via: "scheduler_token" };
  }

  if (!bearer) return { ok: false, reason: "no_credentials" };
  // The anon key is itself a valid JWT, so name it and refuse it before asking Auth anything.
  if (i.anonKey && safeEqual(bearer, i.anonKey)) return { ok: false, reason: "anon_key" };

  let user: UserCheck | null;
  try {
    user = await i.lookupUser(bearer);
  } catch (_e) {
    return { ok: false, reason: "lookup_failed" };
  }
  if (!user) return { ok: false, reason: "invalid_token" };
  if (!user.active) return { ok: false, reason: "profile_inactive" };
  if (user.bannedUntil) {
    const until = Date.parse(user.bannedUntil);
    if (Number.isNaN(until) || until > (i.nowMs ?? Date.now())) return { ok: false, reason: "user_banned" };
  }
  return { ok: true, via: "signed_in_user" };
}
