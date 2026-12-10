// Browser side of send-invoices' "overdue reminder" mode
// (supabase/functions/send-invoices, rules in _shared/overdueReminder.ts).
//
// An overdue reminder is NOT a resend of the invoice. It is a reminder-only
// send: the invoice's delivery state (status, attempts, delivered_at, resend_id)
// is put back exactly as it was, and the email says the invoice is past due.
//
// The request NEVER carries confirm_resend (that path uses the original invoice
// wording and overwrites delivered_at) and NEVER carries force_real. The server
// works out days past due itself; nothing here sends a number of days.

/** The exact body sent to send-invoices for one invoice. */
export function overdueReminderBody(invoiceId) {
  return {
    invoice_id: invoiceId,
    reminder: true,
    overdue_reminder: true,
    require_prior_send: true,
  };
}

// Plain-language text for every refusal code the server can return. The server
// also returns its own reason (with the invoice number); this copy is what the
// person sees when the code is known, so the wording can be changed here
// without a deploy. A test fails if this list and the server's code list differ
// (src/api/__tests__/overdueReminderClient.test.js).
export const OVERDUE_REFUSAL_MESSAGES = {
  deleted: "This invoice has been deleted, so no reminder was sent.",
  voided: "This invoice is void, so no reminder was sent.",
  not_open: "This invoice is not open (it may be paid, written off or a credit memo), so no reminder was sent.",
  no_balance: "This invoice has no balance owing, so no reminder was sent.",
  no_due_date: "This invoice has no readable due date, so no reminder was sent.",
  not_past_due: "This invoice is not past due yet, so no overdue reminder was sent.",
  never_sent: "This invoice has never been sent, so there is nothing to remind about. Send the invoice first.",
  not_emailed: "This invoice was delivered by portal or by hand, not by email, so it can't get an email reminder here. Follow up through the portal or by phone.",
  past_due_notice_pending: "A past-due notice for this invoice is waiting to be sent, so no separate reminder was sent.",
  already_sent_today: "A reminder or invoice email for this invoice already went out today, so no second email was sent. Try again tomorrow if it is still unpaid.",
  possibly_sent_today: "An email for this invoice may already have gone out today (Resend's answer could not be read). Check Resend before sending another.",
  sent_today_not_recorded: "An email for this invoice went out today but could not be recorded, so no second email was sent. Check Resend, and try again tomorrow if it is still unpaid.",
  log_unreadable: "Could not check whether an email for this invoice already went out today, so nothing was sent.",
};

/** Plain message for a refusal code; falls back to the server's own reason. */
export function overdueRefusalMessage(code, serverReason) {
  return OVERDUE_REFUSAL_MESSAGES[code] || serverReason || "The reminder was not sent.";
}

// ── A send that DID go out but needs a person to look ───────────────────────
// The server answers "sent" and adds restore_error (the invoice's delivery
// state could not be put back, even after one retry) and/or unlogged:true (the
// delivery-log write failed, so the app has a weaker record that it went out).
// Neither is plain success, and neither is a failure: the email left.
export const OVERDUE_WARNING_MESSAGES = {
  restore_failed: "Email sent, but the invoice record could not be reset. Tell Troy.",
  not_recorded: "Email sent, but it could not be recorded in the delivery log. Do not send another for this invoice today. Tell Troy.",
};

/** Warning codes for one server result entry (empty when it is a clean send). */
export function overdueWarningCodes(result) {
  const codes = [];
  if (result?.restore_error) codes.push("restore_failed");
  if (result?.unlogged === true) codes.push("not_recorded");
  return codes;
}

/** Plain messages for a list of warning codes; unknown codes are dropped. */
export function overdueWarningMessages(codes) {
  return (Array.isArray(codes) ? codes : []).map((c) => OVERDUE_WARNING_MESSAGES[c]).filter(Boolean);
}

/** A failure message, plus a warning when the invoice record could not be reset either. */
export function withRestoreNote(message, result) {
  return result?.restore_error
    ? `${message} The invoice record could not be reset either. Tell Troy.`
    : message;
}
