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
 * ineligibility and not a gate — the RPC mints regardless and reports
 * `needs_email`, which the button turns into an optional nudge under the link.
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
 *   { ok: true,  token, url, reused, residentName, owed, recipientEmail,
 *                needsEmail, emailSaved, hasPrivatePayProfile, emailSaveBlocked }
 *   { ok: false, reason }
 *
 * THERE IS NO "MISSING EMAIL" FAILURE. The RPC used to return
 * {error:'no_recipient_email'} and mint nothing for a resident with no address
 * on file; it no longer does, and that branch has been removed here rather than
 * left as unreachable code. A missing email now comes back on a SUCCESSFUL
 * response as needsEmail:true, alongside a perfectly usable link.
 *
 * @param {object} base44         the client (passed in so this stays cycle-free)
 * @param {string} residentId
 * @param {string|null} recipientEmail - only sent when the caller just typed one;
 *   the RPC saves it to billing_contact_email on the resident's private-pay
 *   billing profile (the PNI recipient) and returns emailSaved:true. With no
 *   private-pay profile nothing is saved (emailSaveBlocked:
 *   'no_private_pay_profile'). Omitted on every ordinary call.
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
    // Still worth asking for an address — but only after the link is on screen.
    // An address on file that is not a valid email counts as none (the RPC
    // returns needs_email:true for it).
    needsEmail: data.needs_email === true,
    emailSaved: data.email_saved === true,
    // No active private-pay profile: there is nowhere to save an address, so
    // the UI says to add a profile instead of asking. Absent (an older RPC) is
    // read as true so nothing is mislabelled.
    hasPrivatePayProfile: data.has_private_pay_profile !== false,
    emailSaveBlocked: data.email_save_blocked || null,
  };
}

/**
 * The STATEMENT path: get a resident's pay URL to print inside a PNI statement
 * PDF, or null.
 *
 * WHAT MAKES THIS DIFFERENT FROM THE BUTTON'S CALL: IT NEVER THROWS AND NEVER
 * REJECTS. A pay link is a convenience on a document whose actual job is to say
 * what is owed. If the resident has no active placement, or the LLC is not
 * enabled for online payment, or the balance settled a second ago, or the RPC is
 * briefly unreachable, the statement still has to come out — silently, with no
 * link. Every failure funnels to null here so the caller has nothing to handle
 * and no way to accidentally make the link load-bearing.
 *
 * It needs no special "mint without an email" mode: the RPC already mints for a
 * resident with no address on file, which is exactly the case a printed PDF
 * cares about (Lindsay Crabb owes $299.41 with an empty recipient_email).
 *
 * The URL is stable across statements: the RPC reuses the resident's existing
 * live token and mints only when there is none, so September's statement and
 * March's carry the SAME link rather than two live URLs for one account.
 *
 * @returns {Promise<string|null>} the /pay-pni/<token> URL, or null.
 */
export async function fetchPniPayLinkForStatement(base44, residentId) {
  if (!residentId) return null;
  try {
    const res = await fetchPniPayLink(base44, residentId);
    return res.ok ? res.url : null;
  } catch (err) {
    // Logged, not surfaced: nothing about this is worth a toast on a statement
    // that generated fine.
    console.warn("[pni statement] pay link unavailable, generating without one:", err);
    return null;
  }
}
