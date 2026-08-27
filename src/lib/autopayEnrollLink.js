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
  // Now scoped to the CHOSEN payer's profile, not to any profile on the
  // resident. A resident can have an insurer profile with an email and a family
  // profile without one; only the family profile's address is relevant to a
  // family's saved card.
  no_billing_email: "No billing email on this billing profile — add one before enrolling.",

  // ── Payer-binding refusals (PR3a) ────────────────────────────────────────
  // payer_not_autopay_eligible is the one worth reading carefully. The RPC
  // returns a `message` alongside it that NAMES the payer ("Autopay is not
  // available for MasterCare Long-Term invoices — those are billed to the
  // program, not the family"), and fetchAutopayEnrollLink prefers that message
  // over this generic line. This entry is the fallback for the case where the
  // server sent the code without prose.
  payer_not_autopay_eligible:
    "That payer is billed to a program, not to a family — autopay is only available on a private-pay billing profile.",
  profile_not_found: "That billing profile no longer exists. Reload and try again.",
  profile_not_for_resident: "That billing profile belongs to a different resident.",
  profile_not_active: "That billing profile is not active.",
  no_eligible_profile: "No private-pay billing profile on this resident — autopay needs one to bill.",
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
export async function fetchAutopayEnrollLink(base44, residentId, billingProfileId) {
  // Refused here rather than sent, because a mint call with no payer is not a
  // request the server can safely interpret — and a caller that reaches this
  // without a profile has skipped fetchAutopayEligibleProfiles, which is the
  // bug worth surfacing.
  if (!billingProfileId) {
    return {
      ok: false,
      code: "no_eligible_profile",
      reason: AUTOPAY_ENROLL_REASONS.no_eligible_profile,
    };
  }

  const res = await base44.functions.invoke("mintAutopayEnrollLink", {
    resident_id: residentId,
    billing_profile_id: billingProfileId,
  });
  const data = res?.data || {};

  if (data.error) {
    return {
      ok: false,
      code: data.error,
      // The server's own sentence WINS when it sent one. It is the only party
      // that knows which payer was refused, and "MasterCare Long-Term is billed
      // to the program" tells an office manager what to do next in a way that
      // no generic string keyed off an error code can.
      reason: data.message || AUTOPAY_ENROLL_REASONS[data.error] || AUTOPAY_ENROLL_FALLBACK_REASON,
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
    // Echoed back from the server rather than from the caller's request, so the
    // panel reports the payer the link was actually bound to. On a reused link
    // these are the binding of the EXISTING token.
    billingProfileId: data.billing_profile_id || null,
    payerAliasId: data.payer_alias_id || null,
    payerName: data.payer_name || null,
    reused: data.reused === true,
  };
}

// ── Eligible payers ────────────────────────────────────────────────────────
/**
 * Which of this resident's billing profiles may be autopaid, and who pays each.
 *
 * The step that has to happen BEFORE minting, now that a link is bound to a
 * payer. Returns rows the button can either auto-select (the overwhelmingly
 * common one-profile case, no prompt) or offer as a picker.
 *
 * The server filters to payer_alias.category = 'private' and to active,
 * non-soft-deleted profiles, so an ineligible payer never reaches the UI. An
 * EMPTY array is a legitimate answer — "this resident has no private-pay
 * profile" — not a failure, and the button says so rather than erroring.
 *
 * @param {object} base44
 * @param {string} residentId
 * @returns {Promise<{ok: true, profiles: Array}|{ok: false, code: string, reason: string}>}
 */
export async function fetchAutopayEligibleProfiles(base44, residentId) {
  const res = await base44.functions.invoke("listAutopayEligibleProfiles", {
    resident_id: residentId,
  });
  const rows = Array.isArray(res?.data) ? res.data : [];

  return {
    ok: true,
    profiles: rows.map((r) => ({
      billingProfileId: r.billing_profile_id,
      payerAliasId: r.payer_alias_id,
      payerAliasName: r.payer_alias_name || "",
      // The two fields that let Nina tell a daughter from a payee service on the
      // SAME Private Pay alias — which is the entire reason the picker shows
      // more than an alias name.
      billingContactName: r.billing_contact_name || "",
      billingContactType: r.billing_contact_type || "",
      payerName: r.payer_name || "",
      resolvedEmail: r.resolved_email || null,
      hasActiveAutopay: r.has_active_autopay === true,
    })),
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
