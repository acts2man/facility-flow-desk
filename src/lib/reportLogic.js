/**
 * reportLogic.js
 * Shared pure functions for finance report calculations.
 * Used by FinanceReports, InvoiceTableRow, CollectionTableRow.
 */
import { differenceInDays, parseISO } from "date-fns";
import { isCarePayment } from "@/lib/paymentKind";

// ─── Aging ────────────────────────────────────────────────────────────────────

export function getBucket(dueDateStr, asOf) {
  if (!dueDateStr) return "current";
  try {
    const ref = asOf ? parseISO(asOf) : new Date();
    const d = differenceInDays(ref, parseISO(dueDateStr));
    if (d <= 0) return "current";
    if (d <= 30) return "0-30";
    if (d <= 60) return "31-60";
    if (d <= 90) return "61-90";
    if (d <= 120) return "91-120";
    return "120+";
  } catch { return "current"; }
}

export function isOverdue(dueDateStr, asOf) {
  if (!dueDateStr) return false;
  try {
    const ref = asOf ? parseISO(asOf) : new Date();
    return differenceInDays(ref, parseISO(dueDateStr)) > 0;
  } catch { return false; }
}

// ─── Payment Status ───────────────────────────────────────────────────────────
// Derived from invoice fields. "Partial" = paid > 0 but balance still remains.

export function getPaymentStatus(invoice) {
  const { status, total = 0, balance = 0, amount_paid = 0 } = invoice;
  // Terminal / non-collectible states never derive as overdue — pass them through
  // (write_off/void/credit_memo/draft) so a written-off or voided invoice is never
  // shown as "overdue" and never pollutes aging.
  if (status === "void" || status === "draft" || status === "credit_memo" || status === "write_off") return status;
  if (balance <= 0 || status === "paid") return "paid";
  if (amount_paid > 0 && balance > 0) return "partial";
  if (isOverdue(invoice.due_date)) return "overdue";
  return "unpaid";
}

export const PAYMENT_STATUS_COLORS = {
  paid:        "bg-emerald-100 text-emerald-700",
  partial:     "bg-blue-100 text-blue-700",
  unpaid:      "bg-gray-100 text-gray-600",
  overdue:     "bg-orange-100 text-orange-700",
  void:        "bg-gray-100 text-gray-400",
  draft:       "bg-gray-100 text-gray-500",
  credit_memo: "bg-purple-100 text-purple-700",
  write_off:   "bg-red-100 text-red-800",
};

export const PAYMENT_STATUS_LABELS = {
  paid:        "Paid",
  partial:     "Partial",
  unpaid:      "Unpaid",
  overdue:     "Overdue",
  void:        "Void",
  draft:       "Draft",
  credit_memo: "Credit Memo",
  write_off:   "Bad Debt Write-Off",
};

// ─── PTP Status ───────────────────────────────────────────────────────────────
// Computed purely from data — do not trust the stored ptp.status field blindly.
// Rules:
//   recorded  → NOT A PROMISE. Returned verbatim, before anything is computed.
//   kept      → a payment exists for this resident >= promised amount on/before promise date
//   kept_late / partial → money did arrive; the stored verdict is honored (see below)
//   broken    → promise date has passed AND no qualifying payment found
//   pending   → promise date is in the future

export function computePTPStatus(ptp, paymentsForResident, asOf) {
  if (!ptp) return null;

  // A `recorded` row is a remittance line the import wrote against an invoice.
  // Nobody promised anything, so there is nothing to keep or break: computing a
  // verdict over it would manufacture a broken promise the day after its date
  // and put a resident on the collections list who never made a commitment.
  if (ptp.status === "recorded") return "recorded";

  const ref = asOf ? parseISO(asOf) : new Date();
  const promiseDate = parseISO(ptp.promise_date);
  const promisedAmount = ptp.amount || 0;

  // kept = a completed payment >= promised amount was posted on or before the promise date
  const qualifyingPayments = (paymentsForResident || []).filter(p => {
    // PR2: a card surcharge / ACH processing fee is not the resident paying down
    // what they promised — it is the cost of the payment rail, coded to 550.
    // Counting it could push a resident over the promised amount and flip a
    // BROKEN promise to "kept", silently suppressing collections follow-up.
    if (!isCarePayment(p)) return false;
    if (p.status !== "completed") return false;
    try {
      const pd = parseISO(p.payment_date);
      return pd <= promiseDate;
    } catch { return false; }
  });
  const totalPaid = qualifyingPayments.reduce((s, p) => s + (p.amount || 0), 0);

  // Only mark kept if an actual payment exists (totalPaid > 0) AND it meets the threshold
  if (totalPaid > 0 && totalPaid >= promisedAmount) return "kept";
  // Honor a collector's manual early "broken" mark. A stored 'kept' is intentionally
  // NOT honored — "kept" must always be computed from a real qualifying payment above.
  if (ptp.status === "broken") return "broken";
  // 'kept_late' and 'partial' are honored where 'kept' is not, and the asymmetry
  // is deliberate. Both describe money that arrived AFTER the promise date or
  // fell SHORT of it — facts the qualifying-payment test above cannot see,
  // because it only counts payments on or before the date and only at the full
  // amount. Neither clears the account: the collector still sees a promise that
  // did not land as agreed, so nothing is suppressed by trusting them. A stored
  // 'kept', by contrast, would claim the debt is settled, which must be earned
  // from a real payment.
  if (ptp.status === "kept_late" || ptp.status === "partial") return ptp.status;
  // broken = promise date passed AND no qualifying payment
  if (ref > promiseDate) return "broken";
  return "pending";
}

// ─── Last Activity ────────────────────────────────────────────────────────────
// Returns { date: string, source: "payment" | "effort" | "invoice" } for the
// most recent activity across the three signals.

export function getLastActivity(invoice, paymentsForResident, effortsForCase) {
  const candidates = [];

  // 1. Most recent payment. PR2: fee rows excluded — a surcharge is not resident
  // activity, and letting one reset the collections clock would hide a stalled
  // account behind a payment the resident did not choose to make.
  const carePayments = (paymentsForResident || []).filter(isCarePayment);
  if (carePayments.length > 0) {
    const latest = carePayments.reduce((a, b) => (a.payment_date || "") > (b.payment_date || "") ? a : b);
    if (latest.payment_date) candidates.push({ date: latest.payment_date, source: "payment" });
  }

  // 2. Most recent collection effort
  if (effortsForCase?.length > 0) {
    const latest = effortsForCase.reduce((a, b) => (a.contact_date || "") > (b.contact_date || "") ? a : b);
    if (latest.contact_date) candidates.push({ date: latest.contact_date, source: "effort" });
  }

  // 3. Invoice last edited / created
  const invoiceDate = invoice?.last_edited_at
    ? invoice.last_edited_at.slice(0, 10)
    : invoice?.date;
  if (invoiceDate) candidates.push({ date: invoiceDate, source: "invoice" });

  if (candidates.length === 0) return null;
  return candidates.reduce((a, b) => a.date > b.date ? a : b);
}