// Who may start an AI triage run, and how often. Pure functions only — no Deno
// globals, no remote imports — so the decisions are unit-tested in vitest
// (supabase/functions/_shared/__tests__/triageAccess.test.ts) rather than by a
// deploy.
//
// The ai-triage-ticket edge function runs model-written SQL through the
// service-role-only ai_readonly_query RPC and spends Anthropic credit on every
// call. Before this module it accepted any request at all (verify_jwt=false, no
// caller check). The rules now:
//
//   1. The caller must present a Supabase *user* session JWT. The anon key and
//      the publishable key are not user sessions and are rejected, as is a
//      request with no Authorization header.
//   2. The caller must be the ticket's reporter, or a support admin (the same
//      signal the Help Desk UI uses — see src/components/support/supportAdmin.js:
//      functional role app_manager, or platform role admin / is_admin).
//   3. Rate limits (per caller, per ticket, and a global ceiling) bound both
//      abuse and model spend.

export type TriageLimits = {
  /** Max triage runs one user may start in the trailing hour. */
  perUserPerHour: number;
  /** Max triage runs on one ticket in the trailing 10 minutes. */
  perTicketPer10Min: number;
  /** Max triage runs across everyone in the trailing hour. */
  globalPerHour: number;
};

export const DEFAULT_TRIAGE_LIMITS: TriageLimits = {
  perUserPerHour: 20,
  perTicketPer10Min: 3,
  globalPerHour: 120,
};

/** The bearer token from an Authorization header, or null. */
export function extractBearer(header: string | null | undefined): string | null {
  if (!header) return null;
  const m = /^Bearer\s+(\S+)\s*$/i.exec(header.trim());
  return m ? m[1] : null;
}

/**
 * Cheap pre-check before the auth server round trip: an opaque API key
 * (sb_publishable_ / sb_secret_) is never a user session, and a JWT whose
 * payload role is not "authenticated" (the legacy anon key carries
 * role "anon") cannot be one either. The authoritative check is still
 * auth.getUser(token) on the server; this only rejects the obvious cases early
 * and without a network call.
 */
export function looksLikeUserSessionJwt(token: string): boolean {
  if (/^sb_(publishable|secret)_/.test(token)) return false;
  const parts = token.split(".");
  if (parts.length !== 3) return false;
  try {
    const b64 = parts[1].replace(/-/g, "+").replace(/_/g, "/");
    const padded = b64 + "=".repeat((4 - (b64.length % 4)) % 4);
    const json = JSON.parse(atob(padded));
    return json?.role === "authenticated" && typeof json?.sub === "string" && json.sub.length > 0;
  } catch {
    return false;
  }
}

/** Mirrors isSupportAdmin() in src/components/support/supportAdmin.js. */
export function isSupportAdminRecord(rec: {
  profileRole?: string | null;
  profileIsAdmin?: boolean | null;
  functionalRole?: string | null;
}): boolean {
  return (
    rec.functionalRole === "app_manager" ||
    rec.profileRole === "admin" ||
    rec.profileIsAdmin === true
  );
}

/** Reporter of the ticket, or a support admin. */
export function canTriggerTriage(args: {
  userId: string;
  ticketReporterId: string | null | undefined;
  isAdmin: boolean;
}): boolean {
  if (!args.userId) return false;
  if (args.isAdmin) return true;
  return !!args.ticketReporterId && args.ticketReporterId === args.userId;
}

export type RateCounts = {
  userLastHour: number;
  ticketLast10Min: number;
  globalLastHour: number;
};

/** null when allowed; otherwise which limit was hit. Counts exclude this request. */
export function rateLimitViolation(
  counts: RateCounts,
  limits: TriageLimits = DEFAULT_TRIAGE_LIMITS,
): "user" | "ticket" | "global" | null {
  if (counts.globalLastHour >= limits.globalPerHour) return "global";
  if (counts.userLastHour >= limits.perUserPerHour) return "user";
  if (counts.ticketLast10Min >= limits.perTicketPer10Min) return "ticket";
  return null;
}

/** Ticket ids are uuids; reject anything else before it reaches a query. */
export function isUuid(v: unknown): v is string {
  return typeof v === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
}
