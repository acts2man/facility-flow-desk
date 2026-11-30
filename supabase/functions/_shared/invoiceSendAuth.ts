// Who may call send-invoices. Pure (the user lookup is passed in), so every accept and every refuse is tested without
// a network. See __tests__/invoiceSendAuth.test.ts and send-invoices/__tests__/callerGate.test.ts.
//
// WHY. send-invoices reads accounting_invoice / billing_profile on a SERVICE-ROLE client and emails the payer through
// Resend. Before this file it never refused a caller: it asked Auth who the caller was only to LABEL the send. verify_jwt
// = true only makes the gateway require SOME valid project JWT, and the public anon key is one (it ships in the web
// app), so anyone holding it could post { invoice_id, force_real: true, confirm_resend: true } and send a real invoice.
//
// WHAT IS ACCEPTED (Leadership decisions 2026-11-29 and 2026-11-30), in this order, every step failing closed. These
// are the ONLY three:
//   (1) the sweep token: body.cron_token equal to INVOICE_SWEEP_CRON_TOKEN (constant-time compare; an unset secret
//       accepts nothing), AND the request is a blanket-sweep request (names no invoice, no force_real). It is what cron
//       job 16 sends; a leaked token therefore cannot be used to send a named invoice. The blanket-sweep branch in
//       index.ts still re-checks the token itself.
//   (2) a Bearer token byte-equal to this function's own service key (how send-collections-reminders calls it).
//   (3) a signed-in login: Auth accepts the token, the profile is active, the login is not banned, and the PRIMARY
//       functional role is one of INVOICE_SEND_ROLES (exactly one role row).
// REFUSED: no credential, the anon key (byte-equal OR a JWT whose role claim is anon), any JWT that merely CLAIMS
// service_role, a token Auth does not know, an inactive or missing profile, a banned login, any other role
// (compliance_manager included), no role, and an ambiguous role (more than one assignment row).
//
// NOTHING IS ACCEPTED ON THE STRENGTH OF AN UNVERIFIED JWT CLAIM. The role claim is read in two places and both only
// REFUSE. The earlier "service_role claim" path (the vault key cron job 16 sends) was removed on 2026-11-30: it trusted
// a claim whose signature this code never checks, safe only while the gateway's verify_jwt stayed on. The `apikey`
// header is not a credential either. verify_jwt should still stay true (defence in depth), but nothing here depends on it.
//
// INVOICE_SEND_ROLES is five roles, not the app's six-role billing-write list: compliance_manager is deliberately NOT
// allowed to send or resend invoices (Leadership, 2026-11-30). invoiceSendAuth.test.ts fails if compliance_manager is
// ever added, and checks the rest against BILLING_WRITE_ROLES in src/lib/permissions.js.

import { bearerToken, safeEqual } from "./crmSendAuth.ts";
import { unverifiedJwtRole } from "./collectionsReminderGuards.ts";

export { bearerToken };

export const INVOICE_SEND_ROLES = [
  "executive_director",
  "app_manager",
  "office_manager",
  "accounting_manager",
  "resident_services_coordinator",
] as const;

export type CallerVia = "service_key" | "sweep_token" | "signed_in_user";
export type RefuseReason =
  | "no_credentials"
  | "anon_key"
  | "invalid_token"
  | "lookup_failed"
  | "profile_inactive"
  | "user_banned"
  | "role_not_allowed";
export type CallerDecision = { ok: true; via: CallerVia } | { ok: false; reason: RefuseReason };

export interface CallerCheck {
  /** is_active on the caller's user_profile (false when there is no profile). */
  active: boolean;
  /** auth.users.banned_until as an ISO string, or null. */
  bannedUntil: string | null;
  /** Every functional_assignment.assigned_role row for the caller's email (empty = no role). */
  roles: string[];
}

export interface CallerInput {
  /** The Authorization bearer token (already stripped of "Bearer "). */
  bearer: string;
  /** body.cron_token as received (any type). */
  bodyToken: unknown;
  /** True when the request is a blanket sweep (see isBlanketSweepRequest). The sweep token opens nothing else. */
  blanketSweep: boolean;
  anonKey: string;
  serviceKey: string;
  /** INVOICE_SWEEP_CRON_TOKEN. */
  sweepToken: string;
  /** Returns null when Auth does not accept the token. May throw (that is a refusal). */
  lookupUser: (jwt: string) => Promise<CallerCheck | null>;
  nowMs?: number;
}

/**
 * Is this request body a blanket sweep? It MIRRORS index.ts exactly:
 *   const forceReal = (body as any).force_real === true;
 *   const singleId = (body as any).invoice_id ?? null;
 *   const idList = Array.isArray((body as any).invoice_ids) ? (body as any).invoice_ids : null;
 *   const isBlanketSweep = !forceReal && !singleId && !idList;
 * invoiceSendAuth.test.ts fails if those four lines change in index.ts without this function changing with them.
 */
export function isBlanketSweepRequest(body: unknown): boolean {
  const b = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
  const forceReal = b.force_real === true;
  const singleId = b.invoice_id ?? null;
  const idList = Array.isArray(b.invoice_ids) ? b.invoice_ids : null;
  return !forceReal && !singleId && !idList;
}

/** The primary role is the single assignment row. Zero rows or several rows are ambiguous, so they are not allowed. */
export function primaryRoleAllowed(roles: string[] | null | undefined): boolean {
  if (!Array.isArray(roles) || roles.length !== 1) return false;
  const r = String(roles[0] ?? "").trim().toLowerCase();
  return (INVOICE_SEND_ROLES as readonly string[]).includes(r);
}

export async function decideInvoiceSendCaller(i: CallerInput): Promise<CallerDecision> {
  const bearer = i.bearer ?? "";

  // (2) An unset service key accepts nothing (otherwise "" would match "").
  if (i.serviceKey && bearer && safeEqual(bearer, i.serviceKey)) {
    return { ok: true, via: "service_key" };
  }

  // (1) An unset or empty sweep token accepts nothing. Only a blanket-sweep request can use it.
  if (i.blanketSweep && i.sweepToken && typeof i.bodyToken === "string" && i.bodyToken && safeEqual(i.bodyToken, i.sweepToken)) {
    return { ok: true, via: "sweep_token" };
  }

  if (!bearer) return { ok: false, reason: "no_credentials" };

  // The anon key is itself a valid JWT, so name it and refuse it before asking Auth anything.
  if (i.anonKey && safeEqual(bearer, i.anonKey)) return { ok: false, reason: "anon_key" };

  // The role claim is read WITHOUT checking the signature, so it is only ever used to REFUSE, never to accept.
  const claim = unverifiedJwtRole(bearer);
  if (claim === "anon") return { ok: false, reason: "anon_key" };
  // A token that merely CLAIMS service_role and is not the service key is not a login. (The vault key cron job 16 sends
  // lands here; it is accepted only through the sweep token above.)
  if (claim === "service_role") return { ok: false, reason: "invalid_token" };

  // (3) a signed-in login.
  let user: CallerCheck | null;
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
  if (!primaryRoleAllowed(user.roles)) return { ok: false, reason: "role_not_allowed" };
  return { ok: true, via: "signed_in_user" };
}

/** Body of every refusal. The same for every reason, so a caller learns nothing about which step failed. */
export const NOT_ALLOWED_BODY = { ok: false, error: "not allowed", code: "not_allowed" } as const;
