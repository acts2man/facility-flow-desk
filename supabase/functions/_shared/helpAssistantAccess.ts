// Who may use the in-app AI Help Desk assistant (edge function ai-help-assistant), and which of its tools return
// resident BILLING data. Pure - unit-tested in __tests__/helpAssistantAccess.test.ts, which also drives the real
// handler against a fake Supabase.
//
// WHY. The function runs its lookups on a service-role client (row security does not apply) and, before this,
// never looked at who was calling. verify_jwt=true only makes the gateway require SOME valid project JWT, and the
// public anon key is one. So anyone holding the anon key (it ships in the web app) could ask the assistant for a
// resident's billing profile - rate_amount included - invoices and balances.
//
// THE RULES.
//   1. Sign-in: the bearer token must be a signed-in USER session (not the anon or publishable key) and the auth
//      server must confirm it. Otherwise 401, before the body is read.
//   2. Active staff: the login's user_profile must be active (Troy's email excepted, as everywhere else). Otherwise 403.
//   3. Billing data: the four billing tools (profiles incl. rate_amount, invoices, account summary, missing-invoice
//      diagnosis) run only when the DATABASE says this caller may read billing data - the can_read_billing_data()
//      predicate that already guards billing_profile and payer_alias - and their reads go through the CALLER's own
//      client, so row security is a second line. Anyone else gets a "not permitted" tool result and the assistant says so.
//   4. Residents: a home-limited seat (caregiver / care-home staff / care-home admin / home admin) sees only residents at its own
//      homes, by the app's existing rule (see helpAssistantResidentScope.ts). Back-office seats and platform admins are unchanged.

import { extractBearer, looksLikeUserSessionJwt } from "./triageAccess.ts";

export const TROY_EMAIL = "troy@reputationguardians.net";

/** Tools whose results contain billing data. Everything else (find_resident, get_resident_overview, navigate_ui) does not. */
export const BILLING_TOOLS = ["get_billing_profiles", "get_invoices", "get_account_summary", "diagnose_missing_invoice"] as const;
export const isBillingTool = (name: unknown): boolean => typeof name === "string" && (BILLING_TOOLS as readonly string[]).includes(name);

/** The database predicate that decides billing reads. One constant, so it can be swapped for a stricter one in one place. */
export const BILLING_READ_RPC = "can_read_billing_data";

export const NOT_PERMITTED_RESULT = {
  error: "not_permitted",
  message:
    "This login's role is not allowed to view billing information (rates, invoices, balances). Tell the user that plainly, " +
    "suggest asking an accounting or resident services colleague or opening a Help Desk ticket, and do NOT guess or estimate any billing figure.",
};

export type Refusal = { ok: false; status: 401 | 403; error: string };
export type CallerProfile = { email?: string | null; is_active?: boolean | null; role?: string | null; is_admin?: boolean | null };
export type Authed = { ok: true; userId: string; token: string; profile: CallerProfile };

/** Step 1 and 2: who is calling, and are they active staff. Every lookup failure fails closed. */
export async function authorizeCaller(args: {
  authHeader: string | null | undefined;
  getUser: (token: string) => Promise<{ id: string } | null>;
  getProfile: (userId: string) => Promise<CallerProfile | null>;
}): Promise<Authed | Refusal> {
  const token = extractBearer(args.authHeader);
  if (!token || !looksLikeUserSessionJwt(token)) return { ok: false, status: 401, error: "sign-in required" };
  let user: { id: string } | null = null;
  try { user = await args.getUser(token); } catch { user = null; }
  if (!user?.id) return { ok: false, status: 401, error: "sign-in required" };
  let profile: CallerProfile | null = null;
  try { profile = await args.getProfile(user.id); } catch { profile = null; }
  const active = profile?.is_active === true || (profile?.email ?? "").toLowerCase() === TROY_EMAIL;
  if (!active || !profile) return { ok: false, status: 403, error: "not allowed" };
  return { ok: true, userId: user.id, token, profile };
}
