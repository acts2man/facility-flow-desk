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
  past_due_notice_pending: "A past-due notice for this invoice is waiting to be sent, so no separate reminder was sent.",
  already_sent_today: "A reminder or invoice email for this invoice already went out today, so no second email was sent. Try again tomorrow if it is still unpaid.",
  possibly_sent_today: "An email for this invoice may already have gone out today (Resend's answer could not be read). Check Resend before sending another.",
  log_unreadable: "Could not check whether an email for this invoice already went out today, so nothing was sent.",
};

/** Plain message for a refusal code; falls back to the server's own reason. */
export function overdueRefusalMessage(code, serverReason) {
  return OVERDUE_REFUSAL_MESSAGES[code] || serverReason || "The reminder was not sent.";
}
