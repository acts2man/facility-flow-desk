// overdueReminder — the rules and the wording of send-invoices' "overdue
// reminder" mode (body: reminder:true + overdue_reminder:true + an explicit
// invoice_id / invoice_ids). Pure: no Deno globals, no remote imports, so vitest
// can test it (see send-invoices/__tests__/overdueReminder.test.ts).
//
// WHY A MODE OF ITS OWN. reminder:true was written for the pre-due ladder: its
// wording says "is due in N days" and it prints a late-fee warning when the
// invoice is due within a day. Neither is true of an invoice that is already
// past due. A confirm_resend send would use the original invoice wording and
// overwrite delivered_at. This mode keeps the reminder-only behaviour (the
// invoice's delivery state is put back exactly as it was) and changes only the
// refusal rules and the words.
//
// EVERY NUMBER HERE IS COMPUTED BY THE SERVER. Days past due comes from the
// invoice's due_date and the Pacific date; nothing the browser sends is used.
//
// THE WORDING WAS APPROVED BY TROY ON 2026-12-10. It lives only in
// overdueReminderCopy() below; change the strings there and nowhere else.

import { pacificDate } from "./resendOutcome.ts";
import { reminderUnknownContextKey } from "./billingAlerts.ts";

// Live invoice statuses (read 2026-12-09): paid, open, write_off, void,
// credit_memo. An allow-list on purpose: a status nobody has thought about
// (a future "disputed", say) must not be dunned by default.
export const OVERDUE_ELIGIBLE_STATUSES = ["open", "overdue"] as const;

export type OverdueRefusalCode =
  | "deleted"
  | "voided"
  | "not_open"
  | "no_balance"
  | "no_due_date"
  | "not_past_due"
  | "never_sent"
  | "not_emailed"
  | "past_due_notice_pending"
  | "already_sent_today"
  | "possibly_sent_today"
  | "sent_today_not_recorded"
  | "log_unreadable";

// The browser keeps its own plain-language copy of these (src/lib/overdueReminder.js);
// a test fails if the two code lists differ.
export const OVERDUE_REFUSAL_CODES: OverdueRefusalCode[] = [
  "deleted", "voided", "not_open", "no_balance", "no_due_date", "not_past_due",
  "never_sent", "not_emailed", "past_due_notice_pending", "already_sent_today", "possibly_sent_today",
  "sent_today_not_recorded", "log_unreadable",
];

export type OverdueCheck =
  | { ok: true; daysPastDue: number }
  | { ok: false; code: OverdueRefusalCode; reason: string };

const usDate = (d: string): string => {
  const m = String(d).slice(0, 10).split("-");
  return m.length === 3 ? `${m[1]}/${m[2]}/${m[0]}` : String(d);
};

const dayNumber = (ymd: string): number | null => {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(ymd ?? ""));
  if (!m) return null;
  return Math.round(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) / 86_400_000);
};

// Whole days from due_date to today (both calendar dates, Pacific). Positive =
// past due. null when either date cannot be read.
export function daysPastDue(dueDate: unknown, todayPT: string): number | null {
  const due = dayNumber(String(dueDate ?? ""));
  const today = dayNumber(todayPT);
  if (due === null || today === null) return null;
  return today - due;
}

// Can an overdue reminder go out for this invoice row? Pure, and it writes
// nothing: a refusal means nothing was claimed, rendered or sent. `inv` should
// be a row read immediately before the claim (index.ts re-reads the fields).
export function overdueReminderEligibility(inv: Record<string, any>, todayPT: string): OverdueCheck {
  const number = inv?.number ?? "this invoice";
  if (inv?.is_soft_deleted === true) {
    return { ok: false, code: "deleted", reason: `Invoice ${number} has been deleted, so no reminder was sent.` };
  }
  const status = String(inv?.status ?? "").toLowerCase();
  if (inv?.voided_at || status === "void" || status === "voided") {
    return { ok: false, code: "voided", reason: `Invoice ${number} is void, so no reminder was sent.` };
  }
  if (!(OVERDUE_ELIGIBLE_STATUSES as readonly string[]).includes(status)) {
    return {
      ok: false, code: "not_open",
      reason: status === "paid"
        ? `Invoice ${number} is already paid, so no reminder was sent.`
        : `Invoice ${number} is not open (status: ${status || "unknown"}), so no reminder was sent.`,
    };
  }
  const balance = Number(inv?.balance);
  if (!Number.isFinite(balance) || balance <= 0) {
    return { ok: false, code: "no_balance", reason: `Invoice ${number} has no balance owing, so no reminder was sent.` };
  }
  if (!inv?.due_date) {
    return { ok: false, code: "no_due_date", reason: `Invoice ${number} has no due date, so it cannot be past due and no reminder was sent.` };
  }
  const days = daysPastDue(inv.due_date, todayPT);
  if (days === null) {
    return { ok: false, code: "no_due_date", reason: `Invoice ${number} has a due date that could not be read, so no reminder was sent.` };
  }
  if (days < 1) {
    return {
      ok: false, code: "not_past_due",
      reason: `Invoice ${number} is not past due yet (due ${usDate(inv.due_date)}), so no overdue reminder was sent.`,
    };
  }
  // "Was it emailed" is resend_id ONLY, in this mode ONLY (Troy, 2026-12-10).
  // delivered_at is also stamped by a portal upload and by hand delivery, which
  // are not emails: a payer who gets invoices through a portal, or on paper, must
  // not get an email reminder from here. The shared "has it been sent" rule used
  // by the other send paths (resend_id OR delivered_at) is deliberately unchanged.
  if (!String(inv?.resend_id ?? "").trim()) {
    const deliveredElsewhere = Boolean(inv?.delivered_at)
      || ["portal_uploaded", "manual_delivered"].includes(String(inv?.delivery_status ?? "").toLowerCase());
    return deliveredElsewhere
      ? {
          ok: false, code: "not_emailed",
          reason: `Invoice ${number} was delivered by portal or by hand, not by email, so it can't get an email reminder here. Follow up through the portal or by phone.`,
        }
      : {
          ok: false, code: "never_sent",
          reason: `Invoice ${number} has never been sent, so there is nothing to remind about. Send the invoice first.`,
        };
  }
  // A queued late-fee notice is a different email with different words; this
  // mode must not turn into it (it would also write delivery state). Let that
  // notice go out first.
  if (inv?.pending_past_due_notice === true) {
    return {
      ok: false, code: "past_due_notice_pending",
      reason: `A past-due notice for invoice ${number} is waiting to be sent, so no separate reminder was sent.`,
    };
  }
  return { ok: true, daysPastDue: days };
}

// ── Same Pacific day: at most one email per invoice ─────────────────────────
// invoice_delivery_log is the durable record of every Resend call. It has no
// column saying WHAT an email was (an invoice, a reminder, an overdue
// reminder), so this rule is deliberately the broader one: any email for this
// invoice that Resend accepted today (Pacific), or that may have been accepted
// (outcome unknown), blocks another. Sandbox and real sends are kept apart: a
// sandbox copy went to bookkeeping, so it never blocks the real one.
export interface DeliveryLogRow {
  sent_at?: string | null;
  resend_id?: string | null;
  error?: string | null;
  sandbox?: boolean | null;
}

export type SameDayBlock =
  | null
  | { code: "already_sent_today" | "possibly_sent_today" | "sent_today_not_recorded"; reason: string };

export function sameDayBlocker(rows: DeliveryLogRow[] | null | undefined, todayPT: string, effectiveSandbox: boolean): SameDayBlock {
  const today = (rows ?? []).filter((r) =>
    Boolean(r?.sandbox) === effectiveSandbox
    && r?.sent_at && pacificDate(new Date(r.sent_at)) === todayPT);
  if (today.some((r) => r.resend_id && !r.error)) {
    return {
      code: "already_sent_today",
      reason: "A reminder or invoice email for this invoice already went out today, so no second email was sent. Try again tomorrow if it is still unpaid.",
    };
  }
  if (today.some((r) => !r.resend_id && typeof r.error === "string" && r.error.startsWith("outcome unknown:"))) {
    return {
      code: "possibly_sent_today",
      reason: "An email for this invoice may already have gone out today (Resend's answer could not be read). Check Resend before sending another.",
    };
  }
  return null;
}

// ── A second same-day signal, for when the log cannot be written ───────────
// invoice_delivery_log is the guard's main proof that an email went out. If
// Resend accepted an email and that insert then fails twice, the guard would be
// blind and a second request the same day would send again. So, for a REAL send
// only (a sandbox copy goes to bookkeeping, not the payer), up to two more
// signals are left behind, with NO schema change:
//
//   1. a system_alert (billing) whose context_key is per invoice per Pacific day
//      (unloggedAlertKey, or the existing reminderUnknownContextKey when Resend's
//      answer was unreadable). Counted whether it is open OR resolved, so a
//      person clearing the alert does not reopen the day.
//   2. only if that alert could not be written either: a marker in
//      accounting_invoice.last_delivery_error, written in the SAME update that
//      restores the delivery state (so it costs no extra write). No screen reads
//      last_delivery_error; send-invoices only writes it on failures / parks, and
//      a marker for an earlier date never blocks.
//
// What this relies on: system_alert and accounting_invoice being writable by the
// service role while invoice_delivery_log is not (a table-specific failure), and
// the guard being able to read both (fail closed if it cannot). It does NOT help
// if the whole database is down, or if the alert AND the restore both fail: then
// only Resend's same-day idempotency key remains, which is not verified here.
export const UNLOGGED_MARKER_PREFIX = "overdue_reminder_sent_unlogged:";

export const unloggedAlertKey = (invoiceId: string, todayPT: string): string =>
  `overdue_reminder_unlogged_${invoiceId}_${todayPT}`;

export const unloggedMarker = (todayPT: string, resendId: string | null): string =>
  `${UNLOGGED_MARKER_PREFIX}${todayPT}:${resendId ?? "unknown"} - email accepted but the delivery log write failed; no second overdue reminder today`;

// The alert keys the guard checks (any state), for one invoice and Pacific day.
export const sameDayAlertKeys = (invoiceId: string, todayPT: string): string[] => [
  unloggedAlertKey(invoiceId, todayPT),
  reminderUnknownContextKey(invoiceId, todayPT),
];

export function unloggedSignalBlocker(
  a: { alertExists: boolean; lastDeliveryError?: string | null; todayPT: string },
): SameDayBlock {
  const marked = typeof a.lastDeliveryError === "string"
    && a.lastDeliveryError.startsWith(`${UNLOGGED_MARKER_PREFIX}${a.todayPT}:`);
  if (a.alertExists || marked) {
    return {
      code: "sent_today_not_recorded",
      reason: "An email for this invoice went out today but could not be recorded, so no second email was sent. Check Resend, and try again tomorrow if it is still unpaid.",
    };
  }
  return null;
}

// ── Wording (approved by Troy, 2026-12-10) ──────────────────────────────────
// Body, exactly: "This is a reminder that invoice {number} for {resident} was due
// on {date} and is now {N} days past due. A copy is attached. If you have already
// sent payment, thank you. Please contact us at 916-538-6066 so we can apply it."
// N = 1 reads "1 day". No late-fee text. The pay link and the WHAT IS OWED block
// are added by send-invoices around this opening, not here.
export const OVERDUE_CONTACT_PHONE = "916-538-6066";

export function overdueReminderCopy(a: { number: string; residentName: string; dueDate: string; daysPastDue: number }) {
  const n = a.daysPastDue;
  const days = n === 1 ? "1 day" : `${n} days`;
  return {
    subject: `Overdue reminder: invoice ${a.number} for ${a.residentName}`,
    openingHtml:
      `<p>This is a reminder that invoice <b>${a.number}</b> for ${a.residentName} was due on ${usDate(a.dueDate)} and is now <b>${days} past due</b>. A copy is attached.</p>`
      + `<p style="color:#666">If you have already sent payment, thank you. Please contact us at ${OVERDUE_CONTACT_PHONE} so we can apply it.</p>`,
  };
}
