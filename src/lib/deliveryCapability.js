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
 * An invoice CANNOT be electronically resent for either of two independent
 * reasons:
 *
 *   1. PORTAL-ONLY PAYER — payer_alias.requires_manual_portal_upload === true.
 *      These payers (e.g. Alta, Kaiser, Sutter) never receive email; the invoice
 *      is downloaded and manually uploaded to the payer's portal. This flag is
 *      intentional payer configuration — do NOT flip it to "fix" a UI symptom.
 *
 *   2. NEVER SENT — there is no prior successful email send to *re*-send. We
 *      treat "a prior send exists" as: a resend_id (the Resend message id stamped
 *      on the last successful email) OR a delivered_at timestamp. With neither,
 *      "Resend" is meaningless — the invoice has never gone out.
 *
 * Resend renders ONLY when both clear: canResend === !portalOnly && hasPriorSend.
 *
 * The function is pure (no I/O, no React) so it is trivially unit-testable and
 * reusable from edge-adjacent code. Callers resolve the invoice's PayerAlias row
 * however they already load it and pass it in.
 *
 * @param {object} invoice    - accounting_invoice row (reads resend_id, delivered_at)
 * @param {object|null} payerAlias - the invoice's payer_alias row, or null if unresolved
 * @returns {{
 *   canResend: boolean,     // may we show/enable an email Resend?
 *   portalOnly: boolean,    // payer is manual-portal-upload only
 *   hasPriorSend: boolean,  // a prior successful email send exists to resend
 *   reason: ('portal_only'|'never_sent'|null), // why canResend is false (first-hit)
 *   message: (string|null), // user-facing explanation for the blocked reason
 * }}
 */
export function getDeliveryCapability(invoice, payerAlias) {
  const portalOnly = payerAlias?.requires_manual_portal_upload === true;
  const hasPriorSend = Boolean(invoice?.resend_id || invoice?.delivered_at);
  const canResend = !portalOnly && hasPriorSend;

  // First-hit reason: portal-only is the stronger, payer-level fact, so it wins
  // when both are true (a portal-only invoice is also "never sent" by email).
  let reason = null;
  let message = null;
  if (portalOnly) {
    reason = "portal_only";
    message = PORTAL_ONLY_MESSAGE;
  } else if (!hasPriorSend) {
    reason = "never_sent";
    message = NEVER_SENT_MESSAGE;
  }

  return { canResend, portalOnly, hasPriorSend, reason, message };
}

// Shown in the disabled-Resend tooltip and reusable by any future delivery UI.
export const PORTAL_ONLY_MESSAGE =
  "This payer is portal-upload only — invoices are uploaded to the payer's portal, not emailed. Download the PDF and mark it uploaded.";

export const NEVER_SENT_MESSAGE =
  "This invoice has never been sent, so there is nothing to resend. Use Send Now to deliver it for the first time.";
