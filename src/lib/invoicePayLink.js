/**
 * invoicePayLink — the ONE place the front end decides who may generate a
 * hosted-checkout pay link and which invoices can have one.
 *
 * Both surfaces that expose "Get Pay Link" (the invoice list row in
 * components/billing/InvoiceList.jsx and the invoice detail drawer in
 * components/finance/InvoiceDrawer.jsx) render through the SAME
 * <GetPayLinkButton> component, and that component reads every rule from here.
 * Nothing about eligibility, roles, or the insurance caution is re-derived at a
 * call site — the same discipline src/lib/deliveryCapability.js applies to email
 * resends.
 *
 * ── WHAT THIS IS NOT ────────────────────────────────────────────────────────
 * None of this is a security boundary. The real gate is the SECURITY DEFINER
 * RPC public.get_invoice_pay_link (supabase/migrations/20260825120000_
 * get_invoice_pay_link.sql), which re-checks the caller's role and re-derives
 * every eligibility fact from the live invoice. The predicates below exist so
 * the UI can disable a button with a useful reason instead of firing a request
 * that is going to fail — they are allowed to be optimistic, and the server is
 * allowed to disagree.
 */

// ── Roles ──────────────────────────────────────────────────────────────────
// The billing-office tier: accountant / office manager / executive. Mirrors the
// server-side allow-list in get_invoice_pay_link, which is itself the role list
// mint_autopay_enroll_link uses (autopay enrollment) plus office_manager.
//
// NOTE the two dimensions. Platform role (user_profile.role) only ever holds
// 'admin' or 'user' in this database; the role that actually names a job —
// accounting_manager, executive_director — is the FUNCTIONAL role, resolved by
// AuthContext off functional_assignment. A check against only one of the two
// locks out either the bookkeeper (functional-only) or nobody at all.
export const PAY_LINK_ROLES = new Set([
  "app_manager",
  "executive_director",
  "office_manager",
  "accounting_manager",
  "home_director",
]);

/**
 * May this user generate pay links at all?
 *
 * @param {string|null} functionalRole - from useAuth().actualFunctionalRole
 * @param {object|null} user           - from useAuth().actualUser
 * @returns {boolean}
 */
export function canGeneratePayLink(functionalRole, user) {
  if (user?.is_active === false) return false;
  if (user?.role === "admin") return true;
  return PAY_LINK_ROLES.has(functionalRole || "");
}

// ── Payer type ─────────────────────────────────────────────────────────────
// Deliberately NOT classified here. get_invoice_pay_link decides whether the
// payer is somebody other than the resident and returns `is_insurance` with the
// token, so there is exactly one payer rule and it lives next to the data. A
// client-side copy would be a second source of truth that drifts the first time
// a payer alias is added.
//
// For the record, the server rule is a complement, not a list of insurers:
// anything that is not private_pay / private_pay_full_private_pay trips the
// caution, so a new alias defaults to WARNED rather than silently reading as
// family-payable. The caution never blocks — it just makes staff look before
// they send.
export const INSURANCE_CAUTION =
  "This is an insurance-billed invoice — confirm the family should pay it before sending.";

// ── Eligibility ────────────────────────────────────────────────────────────
// Reasons are short because they are rendered as a disabled-button tooltip.
// Kept identical to the strings get_invoice_pay_link returns so the tooltip and
// a server rejection never word the same fact two different ways.
export const PAY_LINK_REASONS = {
  paid: "Invoice already paid",
  void: "Invoice is void",
  write_off: "Invoice was written off",
  draft: "Invoice is still a draft",
  notOpen: "Invoice is not open",
  noBalance: "Invoice has no balance due",
  noLlc: "Invoice has no LLC assigned",
  llcDisabled: "LLC not enabled for online payment",
  unknownLlc: "Online payment status for this LLC is still loading",
};

/**
 * Client-side mirror of the RPC's eligibility ladder, in the same order so the
 * tooltip and the server agree on WHICH reason to report when more than one
 * applies (a paid invoice also has a zero balance — status is the more useful
 * answer, so status is checked first).
 *
 * @param {object} invoice - accounting_invoice row (status, balance, llc_id)
 * @param {boolean|null|undefined} hostedCheckoutEnabled - the invoice's LLC's
 *   flag. Pass null/undefined while the LLC list is still loading.
 * @returns {{ eligible: boolean, reason: string|null }}
 */
export function getPayLinkEligibility(invoice, hostedCheckoutEnabled) {
  if (!invoice) return { eligible: false, reason: PAY_LINK_REASONS.notOpen };

  const status = invoice.status;
  if (status !== "open") {
    return {
      eligible: false,
      reason: PAY_LINK_REASONS[status] || PAY_LINK_REASONS.notOpen,
    };
  }

  if (Number(invoice.balance || 0) <= 0) {
    return { eligible: false, reason: PAY_LINK_REASONS.noBalance };
  }

  if (!invoice.llc_id) {
    return { eligible: false, reason: PAY_LINK_REASONS.noLlc };
  }

  // Undefined is "not loaded yet", false is "genuinely off" — distinguishing
  // them keeps the button from flashing a wrong reason on first paint.
  if (hostedCheckoutEnabled === undefined || hostedCheckoutEnabled === null) {
    return { eligible: false, reason: PAY_LINK_REASONS.unknownLlc };
  }
  if (hostedCheckoutEnabled !== true) {
    return { eligible: false, reason: PAY_LINK_REASONS.llcDisabled };
  }

  return { eligible: true, reason: null };
}

// ── Fetch ──────────────────────────────────────────────────────────────────
// Shared react-query key for the LLC lookup both surfaces need. `llc` is a
// ~20-row table readable by `authenticated`, so one cached list serves every
// rendered row instead of a request per invoice — the same trick
// InvoiceDeliveryActions uses for ["payer-aliases-all"].
export const LLC_HOSTED_CHECKOUT_QUERY_KEY = ["llc-hosted-checkout"];

/** Build a { llc_id -> hosted_checkout_enabled } map from an LLC list. */
export function buildHostedCheckoutMap(llcs = []) {
  const map = {};
  for (const l of llcs) {
    if (l?.llc_id) map[l.llc_id] = l.hosted_checkout_enabled === true;
  }
  return map;
}

/**
 * Call the mint/reuse endpoint for one invoice.
 *
 * Normalizes the three shapes the RPC can return into one object so callers
 * never have to tell an authorization failure from an ineligibility:
 *   { ok: true,  token, url, isInsurance, reused }
 *   { ok: false, reason }
 *
 * @param {object} base44 - the client (passed in so this stays import-cycle free)
 * @param {string} invoiceId
 */
export async function fetchInvoicePayLink(base44, invoiceId) {
  const res = await base44.functions.invoke("getInvoicePayLink", {
    invoice_id: invoiceId,
  });
  const data = res?.data || {};

  if (data.error === "not_authorized") {
    return { ok: false, reason: "You do not have permission to generate pay links." };
  }
  if (data.eligible === false) {
    return { ok: false, reason: data.reason || "This invoice is not eligible for a pay link." };
  }
  if (!data.token || !data.url) {
    return { ok: false, reason: "No pay link was returned. Try again." };
  }

  return {
    ok: true,
    token: data.token,
    url: data.url,
    isInsurance: data.is_insurance === true,
    reused: data.reused === true,
  };
}
