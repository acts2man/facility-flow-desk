/**
 * pniPayLink — the ONE place the front end decides who may generate a PNI pay
 * link, mirroring src/lib/invoicePayLink.js for the other payable.
 *
 * ── WHAT A PNI PAY LINK IS ──────────────────────────────────────────────────
 * PNI = personal needs / incidentals. A home buys things for a resident
 * (purchases), the family puts money in (deposits), owed = purchases -
 * deposits. It is a RUNNING ACCOUNT, so the link is per RESIDENT, carries no
 * amount, and quotes the LIVE owed figure at page load.
 *
 * ── WHAT THIS IS NOT ────────────────────────────────────────────────────────
 * Not a security boundary. The real gate is the SECURITY DEFINER RPC
 * public.get_pni_pay_link (supabase/migrations/20260903150000_pni_pay_links
 * .sql), which re-checks the caller's role and re-derives the balance, the LLC
 * and the placement from live rows. What is below exists so the button can be
 * hidden or disabled with a useful reason instead of firing a doomed request.
 */

// Same billing-office tier as the invoice pay link, and deliberately the same
// list: minting a pay link is one kind of work, whatever is being paid. The
// server-side allow-list in get_pni_pay_link is the copy that matters.
export { PAY_LINK_ROLES, canGeneratePayLink } from "@/lib/invoicePayLink";

/**
 * Client-side mirror of the RPC's eligibility ladder, in the same order, so a
 * disabled-button tooltip and a server rejection never word the same fact two
 * different ways.
 *
 * NOTE what is NOT checked here: the recipient email. A missing email is not an
 * ineligibility — it is a prompt (see the button), because the RPC will save one
 * the caller types and mint on the spot.
 *
 * @param {object} row - one get_pni_outstanding row (owed, llc_id)
 * @param {boolean|null|undefined} hostedCheckoutEnabled - that LLC's flag; pass
 *   null/undefined while the LLC list is still loading.
 */
export const PNI_PAY_LINK_REASONS = {
  noBalance: "This resident has no PNI balance owing",
  noLlc: "Resident has no LLC assigned",
  llcDisabled: "LLC not enabled for online payment",
  unknownLlc: "Online payment status for this LLC is still loading",
};

export function getPniPayLinkEligibility(row, hostedCheckoutEnabled) {
  if (!row) return { eligible: false, reason: PNI_PAY_LINK_REASONS.noBalance };

  if (Number(row.owed || 0) <= 0) {
    return { eligible: false, reason: PNI_PAY_LINK_REASONS.noBalance };
  }
  if (!row.llc_id) {
    return { eligible: false, reason: PNI_PAY_LINK_REASONS.noLlc };
  }
  // undefined is "not loaded yet", false is "genuinely off" — telling them
  // apart keeps the button from flashing a wrong reason on first paint.
  if (hostedCheckoutEnabled === undefined || hostedCheckoutEnabled === null) {
    return { eligible: false, reason: PNI_PAY_LINK_REASONS.unknownLlc };
  }
  if (hostedCheckoutEnabled !== true) {
    return { eligible: false, reason: PNI_PAY_LINK_REASONS.llcDisabled };
  }
  return { eligible: true, reason: null };
}

/**
 * Call the mint/reuse endpoint for one resident.
 *
 * Normalizes every shape the RPC can return into one object:
 *   { ok: true,  token, url, reused, residentName, owed, recipientEmail }
 *   { ok: false, needsEmail: true }        — prompt for an address, then retry
 *   { ok: false, reason }
 *
 * @param {object} base44         the client (passed in so this stays cycle-free)
 * @param {string} residentId
 * @param {string|null} recipientEmail - only sent when the caller just typed one;
 *   the RPC saves it to resident.responsible_party_email and mints.
 */
export async function fetchPniPayLink(base44, residentId, recipientEmail = null) {
  const res = await base44.functions.invoke("getPniPayLink", {
    resident_id: residentId,
    recipient_email: recipientEmail,
  });
  const data = res?.data || {};

  if (data.error === "not_authorized") {
    return { ok: false, reason: "You do not have permission to generate pay links." };
  }
  if (data.error === "no_recipient_email") {
    return { ok: false, needsEmail: true };
  }
  if (data.eligible === false) {
    return { ok: false, reason: data.reason || "This resident is not eligible for a pay link." };
  }
  if (!data.token || !data.url) {
    return { ok: false, reason: "No pay link was returned. Try again." };
  }

  return {
    ok: true,
    token: data.token,
    url: data.url,
    reused: data.reused === true,
    residentName: data.resident_name || "",
    owed: Number(data.owed || 0),
    recipientEmail: data.recipient_email || "",
    emailSaved: data.email_saved === true,
  };
}
