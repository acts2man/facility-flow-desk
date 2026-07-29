/**
 * deliveryCapability — single source of truth for whether an invoice can be
 * delivered / re-delivered ELECTRONICALLY (email via Resend), or must go through
 * the manual portal-upload path instead.
 *
 * Every email-based delivery action gates on this: today "Resend", and any
 * delivery action we add later (a future "Email statement", a bulk re-send, an
 * automated retry sweep). Keep the rule here so there is exactly ONE place that
 * decides "can this go out over email?" — never re-derive it inline in a button.
 *
 * ── The rule ────────────────────────────────────────────────────────────────
 *   canResend = !portalOnly && statusAllowsResend && hasPriorSend
 *
 * 1. PORTAL-ONLY PAYER — payer_alias.requires_manual_portal_upload === true.
 *    These payers (ASC, CalAIM ASC, Alta, Kaiser, Sutter) never receive email;
 *    the invoice is downloaded and manually uploaded to the payer's portal. This
 *    flag is intentional payer configuration — do NOT flip it to fix a UI symptom.
 *
 * 2. STATUS — an ALLOW-LIST (EMAIL_RESENDABLE_STATUSES), not a deny-list, so any
 *    delivery_status added later defaults to BLOCKED rather than silently
 *    becoming resendable. Only 'sent' means "an email went out and could go out
 *    again". Every other status blocks Resend independently of the payer flag:
 *      not_sent / queued / sending  → nothing sent yet, or a send is in flight
 *      portal_required / portal_uploaded → portal lane, never emailed
 *      manual_delivery_required / manual_delivered → paper/in-person lane
 *      failed → belongs to the RETRY lane, which must not require a prior send
 *
 * 3. PRIOR SEND — invoice.resend_id, the Resend message id stamped by
 *    send-invoices on a successful email. Deliberately NOT delivered_at: the
 *    portal-upload and manual-delivery paths both stamp delivered_at with
 *    resend_id left null, so delivered_at is evidence of *delivery*, not of an
 *    *email*. Using it made 89 never-emailed invoices look resendable (75
 *    manual_delivered + 14 portal_uploaded as of 2026-07-29). It also correctly
 *    excludes legacy imports whose status was set to 'sent' by the importer
 *    without any email ever being sent (invoices 244 and LEGACY-MC-CHISM-0426).
 *
 * The function is pure (no I/O, no React) so it is trivially unit-testable and
 * reusable from edge-adjacent code. Callers resolve the invoice's PayerAlias row
 * however they already load it and pass it in.
 *
 * @param {object} invoice - accounting_invoice row (reads delivery_status, resend_id)
 * @param {object|null} payerAlias - the invoice's payer_alias row, or null if unresolved
 * @returns {{
 *   canResend: boolean,          // may we show/enable an email Resend?
 *   portalOnly: boolean,         // payer is manual-portal-upload only
 *   statusAllowsResend: boolean, // delivery_status is in the allow-list
 *   hasPriorSend: boolean,       // a prior successful EMAIL send exists
 *   reason: ('portal_only'|'wrong_status'|'never_sent'|null),
 *   message: (string|null),      // user-facing explanation for the blocked reason
 * }}
 */

// The ONLY delivery_status values from which an email resend is meaningful.
// Allow-list on purpose — see rule 2 above.
export const EMAIL_RESENDABLE_STATUSES = new Set(["sent"]);

export function getDeliveryCapability(invoice, payerAlias) {
  const portalOnly = payerAlias?.requires_manual_portal_upload === true;
  const status = invoice?.delivery_status || "not_sent";
  const statusAllowsResend = EMAIL_RESENDABLE_STATUSES.has(status);
  const hasPriorSend = Boolean(invoice?.resend_id);
  const canResend = !portalOnly && statusAllowsResend && hasPriorSend;

  // First-hit reason, ordered from the broadest fact to the narrowest:
  // payer capability → delivery state → this invoice's send history.
  let reason = null;
  let message = null;
  if (portalOnly) {
    reason = "portal_only";
    message = PORTAL_ONLY_MESSAGE;
  } else if (!statusAllowsResend) {
    reason = "wrong_status";
    message = wrongStatusMessage(status);
  } else if (!hasPriorSend) {
    reason = "never_sent";
    message = NEVER_SENT_MESSAGE;
  }

  return { canResend, portalOnly, statusAllowsResend, hasPriorSend, reason, message };
}

// Shown in blocked-action tooltips and reusable by any future delivery UI.
export const PORTAL_ONLY_MESSAGE =
  "This payer is portal-upload only — invoices are uploaded to the payer's portal, not emailed. Download the PDF and mark it uploaded.";

export const NEVER_SENT_MESSAGE =
  "This invoice has no record of an email send, so there is nothing to resend. Use Send Now to deliver it for the first time.";

// Human-readable label per status, used in the wrong_status explanation.
const STATUS_LABELS = {
  not_sent: "has not been sent yet",
  queued: "is queued for delivery",
  sending: "is being sent right now",
  failed: "failed to send — use Retry",
  portal_required: "is awaiting a portal upload",
  portal_uploaded: "was delivered by portal upload, not email",
  manual_delivery_required: "is awaiting manual delivery",
  manual_delivered: "was delivered manually, not by email",
};

export function wrongStatusMessage(status) {
  const label = STATUS_LABELS[status] || `is in the "${status}" delivery state`;
  return `This invoice ${label}, so an email resend does not apply.`;
}
