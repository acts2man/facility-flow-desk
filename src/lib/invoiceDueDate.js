import { parseISO, addDays } from "date-fns";

/**
 * The due date for an invoice — the day it becomes overdue.
 *
 * Prefer the invoice's explicit due_date when present: it already encodes the
 * payer's payment terms (net_15 / net_45 / …) as written at invoice time, and
 * legacy imports always set it. It is used AS-IS — no grace is added. Grace is a
 * LATE-FEE concept in this system and applyLateFees is the only place that applies
 * it; AR aging buckets, the dunning schedule, the Overdue Invoices report, and
 * useFinanceAlerts all count from day 1 past due_date.
 *
 * Only when due_date is missing do we reconstruct it from invoice.date (the real
 * invoice date, NOT created_date — created_date is the system insertion timestamp
 * and would mis-age backdated legacy imports) plus terms and grace.
 *
 * Lives in lib/ rather than in the useFinanceAlerts hook so it stays pure and
 * unit-testable — importing that hook drags in base44Client, which needs `window`.
 * Previously duplicated verbatim in FinanceReports.jsx; this is the only copy.
 *
 * @param {{due_date?: string, date?: string}} invoice
 * @param {{grace_period_days?: number, payment_terms_days?: number, canonical?: string}|null} payerAlias
 * @returns {Date|null} the due date, or null when no date can be established
 */
export function calculateDueDate(invoice, payerAlias) {
  if (invoice.due_date) {
    try { return parseISO(invoice.due_date); } catch { /* fall through */ }
  }
  if (!invoice.date) return null;
  let termsDays = 30; // default
  let graceDays = 5; // default

  if (payerAlias?.canonical?.toLowerCase().includes("mastercare") && payerAlias.canonical.toLowerCase().includes("recuperative")) {
    termsDays = 45;
  } else if (payerAlias?.canonical?.toLowerCase().includes("private")) {
    termsDays = 30;
  } else if (payerAlias?.payment_terms_days) {
    termsDays = payerAlias.payment_terms_days;
  }

  if (payerAlias?.grace_period_days) {
    graceDays = payerAlias.grace_period_days;
  }

  return addDays(parseISO(invoice.date), termsDays + graceDays);
}
