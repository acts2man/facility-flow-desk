// Who may call send-collections-reminders. Pure (the user lookup is passed in), so every accept and every refuse is
// tested without a network. See __tests__/collectionsReminderAuth.test.ts and
// send-collections-reminders/__tests__/callerGate.test.ts. Mirrors _shared/invoiceSendAuth.ts.
//
// WHY. send-collections-reminders runs on a SERVICE-ROLE client, reads accounting_invoice, writes
// collections_reminder_log and (for a real run) calls send-invoices with the service key, which emails the payer. Before
// this file it never refused a caller: it asked Auth who the caller was only to LABEL the run (fired_by). verify_jwt =
// true only makes the gateway require SOME valid project JWT, and the public anon key is one (it ships in the web app),
// so anyone holding it could post { dry_run: false, force_real: true } and make the function email up to 10 real payer
// reminders per run.
//
// WHAT IS ACCEPTED, in this order, every step failing closed. These are the ONLY three:
//   (0) body.cron_token equal (constant time) to the CRON_TOKEN function secret: the scheduled run (cron job 33).
//   (1) a Bearer token byte-equal to this function's own service key (SUPABASE_SERVICE_ROLE_KEY).
//   (2) a signed-in login: Auth accepts the token, the profile is active, the login is not banned, and the PRIMARY
//       functional role is one of COLLECTIONS_REMINDER_ROLES (exactly one role row).
// REFUSED: no credential, the anon key (byte-equal OR a JWT whose role claim is anon), any JWT that merely CLAIMS
// service_role (including the vault key a cron job sends, which is not byte-equal to the function's own key), a token
// Auth does not know, an inactive or missing profile, a banned login, any other role (compliance_manager included), no
// role, and an ambiguous role (more than one assignment row).
//
// NOTHING IS ACCEPTED ON THE STRENGTH OF AN UNVERIFIED JWT CLAIM. The role claim is read only to REFUSE. The previous
// code logged a service_role-claiming token as "system_cron"; that was safe only while the gateway's verify_jwt stayed
// on. verify_jwt should still stay true (defence in depth), but nothing here depends on it.
//
// CRON JOB 33 (collections, INACTIVE). Since migration 20261216020000 it sends body.cron_token from Vault
// (timesheet_cron_token), which (0) accepts. Its Authorization header still carries the vault service_role JWT, only so
// the gateway's verify_jwt lets the request in; the gate itself never accepts that JWT.
//
// COLLECTIONS_REMINDER_ROLES is the same five roles as INVOICE_SEND_ROLES (this function ends in an invoice email), not
// the app's six-role billing-write list: compliance_manager is deliberately NOT allowed (Leadership, 2026-11-30).
// collectionsReminderAuth.test.ts fails if the two lists differ or if compliance_manager is ever added.

import { bearerToken, safeEqual } from "./crmSendAuth.ts";
import { unverifiedJwtRole } from "./collectionsReminderGuards.ts";

export { bearerToken };

export const COLLECTIONS_REMINDER_ROLES = [
  "executive_director",
  "app_manager",
  "office_manager",
  "accounting_manager",
  "resident_services_coordinator",
] as const;

export type CallerVia = "cron_token" | "service_key" | "signed_in_user";
export type RefuseReason =
  | "no_credentials"
  | "anon_key"
  | "invalid_token"
  | "lookup_failed"
  | "profile_inactive"
  | "user_banned"
  | "role_not_allowed";
export type CallerDecision =
  | { ok: true; via: "cron_token" }
  | { ok: true; via: "service_key" }
  | { ok: true; via: "signed_in_user"; email: string | null }
  | { ok: false; reason: RefuseReason };

export interface CallerCheck {
  /** is_active on the caller's user_profile (false when there is no profile). */
  active: boolean;
  /** auth.users.banned_until as an ISO string, or null. */
  bannedUntil: string | null;
  /** Every functional_assignment.assigned_role row for the caller's email (empty = no role). */
  roles: string[];
  /** The login's email, used only to label the run (fired_by). Never used to decide. */
  email?: string | null;
}

export interface CallerInput {
  /** The Authorization bearer token (already stripped of "Bearer "). */
  bearer: string;
  anonKey: string;
  serviceKey: string;
  /** Returns null when Auth does not accept the token. May throw (that is a refusal). */
  lookupUser: (jwt: string) => Promise<CallerCheck | null>;
  nowMs?: number;
  /** body.cron_token as sent by the caller (cron job 33). Optional. */
  cronToken?: unknown;
  /** The function's CRON_TOKEN secret. Unset or empty = no cron path. */
  configuredCronToken?: string | null;
}

/** The primary role is the single assignment row. Zero rows or several rows are ambiguous, so they are not allowed. */
export function primaryRoleAllowed(roles: string[] | null | undefined): boolean {
  if (!Array.isArray(roles) || roles.length !== 1) return false;
  const r = String(roles[0] ?? "").trim().toLowerCase();
  return (COLLECTIONS_REMINDER_ROLES as readonly string[]).includes(r);
}

export async function decideCollectionsReminderCaller(i: CallerInput): Promise<CallerDecision> {
  const bearer = i.bearer ?? "";

  // (0) The scheduled run (cron job 33): body.cron_token equal, in constant time, to the CRON_TOKEN function secret, which
  // the job reads from Vault (timesheet_cron_token) at run time, like every other scheduler. Added 2026-12-16 because the
  // vault service_role JWT the job used to send is refused below. An unset or empty secret accepts nothing.
  if (i.configuredCronToken && typeof i.cronToken === "string" && i.cronToken.length > 0
      && safeEqual(i.cronToken, i.configuredCronToken)) {
    return { ok: true, via: "cron_token" };
  }

  // (1) An unset service key accepts nothing (otherwise "" would match "").
  if (i.serviceKey && bearer && safeEqual(bearer, i.serviceKey)) {
    return { ok: true, via: "service_key" };
  }

  if (!bearer) return { ok: false, reason: "no_credentials" };

  // The anon key is itself a valid JWT, so name it and refuse it before asking Auth anything.
  if (i.anonKey && safeEqual(bearer, i.anonKey)) return { ok: false, reason: "anon_key" };

  // The role claim is read WITHOUT checking the signature, so it is only ever used to REFUSE, never to accept.
  const claim = unverifiedJwtRole(bearer);
  if (claim === "anon") return { ok: false, reason: "anon_key" };
  // A token that merely CLAIMS service_role and is not the service key is not a login.
  if (claim === "service_role") return { ok: false, reason: "invalid_token" };

  // (2) a signed-in login.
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
  return { ok: true, via: "signed_in_user", email: user.email ?? null };
}

/** Body of every refusal. The same for every reason, so a caller learns nothing about which step failed. */
export const NOT_ALLOWED_BODY = { ok: false, error: "not allowed", code: "not_allowed" } as const;
