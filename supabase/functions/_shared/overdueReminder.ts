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
// THE WORDING IS PENDING OWNER APPROVAL. It lives only in overdueReminderCopy()
// below; change the strings there and nowhere else.

import { pacificDate } from "./resendOutcome.ts";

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
  | "past_due_notice_pending"
  | "already_sent_today"
  | "possibly_sent_today"
  | "log_unreadable";

// The browser keeps its own plain-language copy of these (src/lib/overdueReminder.js);
// a test fails if the two code lists differ.
export const OVERDUE_REFUSAL_CODES: OverdueRefusalCode[] = [
  "deleted", "voided", "not_open", "no_balance", "no_due_date", "not_past_due",
  "never_sent", "past_due_notice_pending", "already_sent_today", "possibly_sent_today", "log_unreadable",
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
  // Same test the existing require_prior_send guard applies to a single invoice.
  if (!(inv?.resend_id || inv?.delivered_at)) {
    return {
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
  | { code: "already_sent_today" | "possibly_sent_today"; reason: string };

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

// ── Wording (pending owner approval) ────────────────────────────────────────
export function overdueReminderCopy(a: { number: string; residentName: string; dueDate: string; daysPastDue: number }) {
  const n = a.daysPastDue;
  const days = n === 1 ? "1 day" : `${n} days`;
  return {
    subject: `Overdue reminder: invoice ${a.number} for ${a.residentName}`,
    openingHtml:
      `<p>This is a reminder that invoice <b>${a.number}</b> for ${a.residentName} was due on ${usDate(a.dueDate)} and is now <b>${days} past due</b>. A copy is attached.</p>`
      + `<p style="color:#666">If you have already sent payment, thank you. Please contact us so we can apply it.</p>`,
  };
}
