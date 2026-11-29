// Who may call send-invoices. Pure (the user lookup is passed in), so every accept and every refuse is tested without
// a network. See __tests__/invoiceSendAuth.test.ts and send-invoices/__tests__/callerGate.test.ts.
//
// WHY. send-invoices reads accounting_invoice / billing_profile on a SERVICE-ROLE client and emails the payer through
// Resend. Before this file it never refused a caller: it asked Auth who the caller was only to LABEL the send. verify_jwt
// = true only makes the gateway require SOME valid project JWT, and the public anon key is one (it ships in the web
// app), so anyone holding it could post { invoice_id, force_real: true, confirm_resend: true } and send a real invoice.
// The blanket sweep was the one exception: it already needed INVOICE_SWEEP_CRON_TOKEN, and that check is unchanged.
//
// WHAT IS ACCEPTED (owner decisions 2026-11-29), in this order, every step failing closed:
//   (c) the function's own service key, as a Bearer token or in the `apikey` header. This is how
//       send-collections-reminders calls it (Bearer ${SUPABASE_SERVICE_ROLE_KEY}).
//   (a) the sweep token: body.cron_token equal to INVOICE_SWEEP_CRON_TOKEN (constant-time compare, an unset secret
//       accepts nothing). The blanket-sweep branch in index.ts still re-checks it itself.
//   (b) a Bearer JWT whose role claim is service_role. This is the vault `service_role_key` that cron job 16
//       (invoice-resend-sweep) sends. It is a valid service-role JWT but NOT byte-equal to this function's
//       SUPABASE_SERVICE_ROLE_KEY, so (c) cannot match it. THE CLAIM IS READ WITHOUT CHECKING THE SIGNATURE, which is safe
//       only while the function is deployed with verify_jwt = true (the gateway has then already verified the signature).
//       send-collections-reminders documents the same dependency. Never deploy send-invoices with --no-verify-jwt.
//   (d) a signed-in login: Auth accepts the token, the profile is active, the login is not banned, and the PRIMARY
//       functional role is one of INVOICE_SEND_ROLES.
// REFUSED: no credential, the anon key (byte-equal OR a JWT whose role claim is anon), a token Auth does not know, an
// inactive profile, a banned login, any other role, no role, and an ambiguous role (more than one assignment row).
//
// INVOICE_SEND_ROLES is the owner-approved list of 2026-11-29 and equals BILLING_WRITE_ROLES in src/lib/permissions.js
// (the SQL twin of can_write_billing_data()). invoiceSendAuth.test.ts fails if the two drift.

import { bearerToken, safeEqual } from "./crmSendAuth.ts";
import { unverifiedJwtRole } from "./collectionsReminderGuards.ts";

export { bearerToken };

export const INVOICE_SEND_ROLES = [
  "executive_director",
  "app_manager",
  "office_manager",
  "compliance_manager",
  "accounting_manager",
  "resident_services_coordinator",
] as const;

export type CallerVia = "service_key" | "sweep_token" | "service_role_jwt" | "signed_in_user";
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
  /** The `apikey` request header (may be empty). Accepted ONLY when it equals the service key. */
  apikey?: string;
  /** body.cron_token as received (any type). */
  bodyToken: unknown;
  anonKey: string;
  serviceKey: string;
  /** INVOICE_SWEEP_CRON_TOKEN. */
  sweepToken: string;
  /** Returns null when Auth does not accept the token. May throw (that is a refusal). */
  lookupUser: (jwt: string) => Promise<CallerCheck | null>;
  nowMs?: number;
}

/** The primary role is the single assignment row. Zero rows or several rows are ambiguous, so they are not allowed. */
export function primaryRoleAllowed(roles: string[] | null | undefined): boolean {
  if (!Array.isArray(roles) || roles.length !== 1) return false;
  const r = String(roles[0] ?? "").trim().toLowerCase();
  return (INVOICE_SEND_ROLES as readonly string[]).includes(r);
}

export async function decideInvoiceSendCaller(i: CallerInput): Promise<CallerDecision> {
  const bearer = i.bearer ?? "";
  const apikey = i.apikey ?? "";

  // (c) An unset service key accepts nothing (otherwise "" would match "").
  if (i.serviceKey && ((bearer && safeEqual(bearer, i.serviceKey)) || (apikey && safeEqual(apikey, i.serviceKey)))) {
    return { ok: true, via: "service_key" };
  }

  // (a) An unset or empty sweep token accepts nothing.
  if (i.sweepToken && typeof i.bodyToken === "string" && i.bodyToken && safeEqual(i.bodyToken, i.sweepToken)) {
    return { ok: true, via: "sweep_token" };
  }

  if (!bearer) return { ok: false, reason: "no_credentials" };

  // The anon key is itself a valid JWT, so name it and refuse it before asking Auth anything.
  if (i.anonKey && safeEqual(bearer, i.anonKey)) return { ok: false, reason: "anon_key" };

  // (b) / anon by claim. Unverified read: see the header (verify_jwt must stay true).
  const claim = unverifiedJwtRole(bearer);
  if (claim === "service_role") return { ok: true, via: "service_role_jwt" };
  if (claim === "anon") return { ok: false, reason: "anon_key" };

  // (d) a signed-in login.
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
