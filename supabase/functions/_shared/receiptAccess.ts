// Who may call render-payment-receipt, and when it may send email. Pure - unit-tested in
// __tests__/receiptAccess.test.ts, which also drives the real handler against a fake Supabase.
//
// WHY. The function reads accounting_payment, accounting_invoice, resident, facility and payer_alias on a
// SERVICE-ROLE client (row security does not apply) and, before this, never looked at who was calling.
// verify_jwt=true only makes the gateway require SOME valid project JWT, and the public anon key is one (it ships in
// the web app). So the function handed any payment's receipt (resident name, facility, payer, check number,
// invoice numbers, amounts) to anyone who held a payment id.
//
// THE RULE (owner decision 2026-11-29): only the seats the database already calls "finance" may get a receipt, i.e.
// logins for which public.can_use_billing_money_tables() is true WHEN CALLED AS THAT USER. The check runs on a
// client built from the caller's own token, so the database reads the real auth.uid(). In order, and every step
// fails closed:
//   1. an Authorization bearer token exists, and it is a signed-in USER session (not the anon key, not an
//      sb_publishable_ / sb_secret_ key, not a malformed token);
//   2. the auth server confirms the token (a forged or expired JWT fails here);
//   3. the login has a user_profile row and it is active (NO exception for any email, unlike ai-help-assistant);
//   4. can_use_billing_money_tables() returns exactly true. An error, null or false is a refusal.
// Only after all four does the caller of this module create the service-role client.
//
// Every refusal is the SAME body, so a caller learns nothing about which step failed.

import { extractBearer, looksLikeUserSessionJwt } from "./triageAccess.ts";

/** The database predicate that decides who may get a receipt. One constant, so it can be swapped in one place. */
export const RECEIPT_ACCESS_RPC = "can_use_billing_money_tables";

/** Body of every refusal. The function answers HTTP 200 + an ok flag (its existing convention), never a 401/403. */
export const NOT_ALLOWED_BODY = { ok: false, error: "not allowed" } as const;

/** Body when an email is requested but live sending is not approved. */
export const EMAIL_NOT_ENABLED_BODY = { ok: false, error: "email delivery is not enabled" } as const;

/**
 * Owner decision 2026-11-29: the email_to path may only run while app_config.email_sandbox is ON (every receipt is then
 * redirected to the bookkeeping inboxes). Sending to the address a caller typed, with the sandbox off, needs the
 * owner's written approval - flipping this constant is that approval, in a reviewed commit, and a redeploy.
 *
 * Owner decision 2026-12-14 (TKT-01080): approved. Receipts go to the address typed in the Email Receipt dialog, with
 * the bookkeeping BCC unchanged. render-payment-receipt is hand-deployed: this takes effect only after a redeploy.
 */
export const LIVE_EMAIL_APPROVED_IN_WRITING = true;

/** The slice of a supabase-js client this module uses, so tests can pass a plain object. */
export type UserClient = {
  auth: { getUser(token: string): Promise<{ data: { user: { id: string } | null } | null; error: unknown }> };
  from(table: string): any;
  rpc(fn: string): Promise<{ data: unknown; error: unknown }>;
};

export type Allowed = { ok: true; userId: string };
export type Refused = { ok: false };

/**
 * @param userClientFor builds a client that carries THIS token (anon key as apikey + the token as Authorization).
 *        It may throw (e.g. the anon key env var is missing); that is a refusal.
 */
export async function authorizeReceiptCaller(args: {
  authHeader: string | null | undefined;
  userClientFor: (token: string) => UserClient;
}): Promise<Allowed | Refused> {
  const token = extractBearer(args.authHeader);
  if (!token || !looksLikeUserSessionJwt(token)) return { ok: false };

  let client: UserClient;
  try { client = args.userClientFor(token); } catch { return { ok: false }; }

  let userId = "";
  try {
    const { data, error } = await client.auth.getUser(token);
    if (error || !data?.user?.id) return { ok: false };
    userId = data.user.id;
  } catch { return { ok: false }; }

  try {
    const { data: profile, error } = await client.from("user_profile").select("id, is_active").eq("id", userId).maybeSingle();
    if (error || !profile || profile.is_active !== true) return { ok: false };
  } catch { return { ok: false }; }

  try {
    const { data, error } = await client.rpc(RECEIPT_ACCESS_RPC);
    if (error || data !== true) return { ok: false };
  } catch { return { ok: false }; }

  return { ok: true, userId };
}

/**
 * May an email go out? `sandboxValue` is app_config.email_sandbox as read; a missing row or any value other than "off"
 * means the sandbox is ON (the same reading send-invoices uses). Sandbox on is always allowed (mail is redirected to the
 * bookkeeping inboxes). Sandbox off is allowed only when live sending has been approved in writing.
 */
export function emailDeliveryDecision(
  sandboxValue: unknown,
  approvedLive: boolean = LIVE_EMAIL_APPROVED_IN_WRITING,
): { allowed: boolean; sandbox: boolean } {
  const sandbox = (sandboxValue ?? "on") !== "off";
  return { allowed: sandbox || approvedLive === true, sandbox };
}
