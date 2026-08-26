/**
 * autopayEnrollLink — the ONE place the front end decides who may generate an
 * autopay enrollment link, and what the server's refusals mean in English.
 *
 * The sibling of src/lib/invoicePayLink.js, and deliberately built the same
 * way: <SetUpAutopayButton> reads every rule from here and re-derives nothing
 * at the call site. The difference is the KEY. A pay link is per-INVOICE — it
 * settles one debt and dies when the balance hits zero. An enrollment link is
 * per-RESIDENT: it authorizes a recurring debit against whatever that resident
 * owes in future months, so there is no invoice to hang it on and no balance to
 * bound its life. That is why this module takes a resident_id and why the
 * button lives on the resident's billing tab rather than an invoice row.
 *
 * ── WHAT THIS IS NOT ────────────────────────────────────────────────────────
 * None of this is a security boundary. The real gate is the SECURITY DEFINER
 * RPC public.mint_autopay_enroll_link (supabase/migrations/20260826140000_
 * mint_autopay_enroll_link_role_gate.sql), which re-checks the caller's role
 * against auth.uid() and re-derives every eligibility fact server-side. The
 * predicates below exist so the UI can hide or disable a control with a useful
 * reason instead of firing a request that is going to be refused — they are
 * allowed to be optimistic, and the server is allowed to disagree.
 */

// ── Roles ──────────────────────────────────────────────────────────────────
// Identical to PAY_LINK_ROLES in invoicePayLink.js, and to the server-side
// allow-list in mint_autopay_enroll_link. Minting an enrollment link and
// minting a pay link are the same tier of billing-office work, so they get the
// same list; a divergence here would be a bug, not a policy.
//
// NOTE the two dimensions. Platform role (user_profile.role) only ever holds
// 'admin' or 'user' in this database; the role that actually names a job —
// accounting_manager, executive_director — is the FUNCTIONAL role, resolved by
// AuthContext off functional_assignment. Checking only one of the two is the
// exact bug the migration above exists to fix.
export const AUTOPAY_ENROLL_ROLES = new Set([
  "app_manager",
  "executive_director",
  "office_manager",
  "accounting_manager",
  "home_director",
]);

/**
 * May this user generate autopay enrollment links at all?
 *
 * @param {string|null} functionalRole - from useAuth().actualFunctionalRole
 * @param {object|null} user           - from useAuth().actualUser
 * @returns {boolean}
 */
export function canSetUpAutopay(functionalRole, user) {
  if (user?.is_active === false) return false;
  if (user?.role === "admin") return true;
  return AUTOPAY_ENROLL_ROLES.has(functionalRole || "");
}

// ── Refusal reasons ────────────────────────────────────────────────────────
// Keyed by the RPC's own error codes so the tooltip and a server rejection
// never word the same fact two different ways — the discipline
// PAY_LINK_REASONS follows. Short, because they render as a disabled-button
// tooltip or a toast description.
//
// Every one of these is a FAIL AT MINT: the server refuses rather than handing
// out a link that would dead-end on the family's screen. no_billing_email is
// the newest of them — pay-portal's enroll_only hard-fails 409 without an
// address to build a Stripe Customer from, and enrolling is the only thing that
// request does, so there is nothing to fall back to.
export const AUTOPAY_ENROLL_REASONS = {
  not_authorized: "You do not have permission to set up autopay.",
  resident_not_found: "Resident not found.",
  no_active_placement: "Resident has no active placement — autopay needs a facility to bill from.",
  hosted_checkout_disabled: "This resident's LLC is not enabled for online payment.",
  no_billing_email: "No billing email on file — add one before enrolling.",
};

/** Fallback for an error code this build has not been taught yet. */
export const AUTOPAY_ENROLL_FALLBACK_REASON =
  "This resident can't be enrolled in autopay right now.";

// ── Fetch ──────────────────────────────────────────────────────────────────
/**
 * Call the mint/reuse endpoint for one resident.
 *
 * Normalizes the RPC's two shapes into one object so callers never have to tell
 * an authorization failure from an ineligibility — both are just "no link, and
 * here is why":
 *   { ok: true,  token, url, llcId, reused }
 *   { ok: false, code, reason }
 *
 * `code` is passed through so a caller can special-case one refusal (the button
 * words no_billing_email as an actionable next step) without re-parsing prose.
 *
 * @param {object} base44 - the client (passed in so this stays import-cycle free)
 * @param {string} residentId
 */
export async function fetchAutopayEnrollLink(base44, residentId) {
  const res = await base44.functions.invoke("mintAutopayEnrollLink", {
    resident_id: residentId,
  });
  const data = res?.data || {};

  if (data.error) {
    return {
      ok: false,
      code: data.error,
      reason: AUTOPAY_ENROLL_REASONS[data.error] || AUTOPAY_ENROLL_FALLBACK_REASON,
    };
  }

  // A success with no URL is not a success. Treat it as a refusal rather than
  // rendering an empty box the user would try to copy.
  if (!data.success || !data.token || !data.url) {
    return {
      ok: false,
      code: "no_link_returned",
      reason: "No enrollment link was returned. Try again.",
    };
  }

  return {
    ok: true,
    token: data.token,
    url: data.url,
    llcId: data.llc_id || null,
    reused: data.reused === true,
  };
}

// ── NOT HERE YET: showing the resident's CURRENT enrollment ────────────────
// There is deliberately no "is this resident already on autopay?" helper in
// this module, because the front end cannot answer that question today.
//
// resident_autopay is RLS-enabled with ZERO policies and no SELECT grant to
// `authenticated` (20260824140000_resident_autopay.sql: "revoke all on
// public.resident_autopay from anon, authenticated"). A react-query read from
// the browser returns nothing — not an empty result, no access at all. Making
// it readable is not a small change either: the row carries the saved method's
// brand, last4, the Stripe customer and payment-method ids, and the consent
// wording, and a blanket grant would put all of that in front of every
// authenticated user including caregivers.
//
// The right fix is a second SECURITY DEFINER RPC — get_resident_autopay_status
// (p_resident_id) — carrying the SAME role gate as mint_autopay_enroll_link and
// returning only what a badge needs: status, charge_day_of_month, method_kind,
// method_brand, method_last4. No Stripe ids, no consent text. That is a
// deliberate scope call for its own change, not something to bolt on here.
//
// Until then the button is stateless: it mints or reuses a link and says so
// ("Existing link" when the server reused one), which is honest about what it
// knows. It cannot tell staff the resident is already enrolled, so it does not
// pretend to.
