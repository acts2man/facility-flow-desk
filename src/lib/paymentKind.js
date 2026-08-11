/**
 * paymentKind — THE single predicate that separates money a resident OWES from
 * money collected alongside it.
 * ─────────────────────────────────────────────────────────────────────────────
 * WHY THIS EXISTS
 * PR1's custom checkout (/pay/<token>) charges care + fee as ONE Stripe
 * PaymentIntent. PR2 books the fee as its own accounting_payment row so the
 * collected money actually lands in the ledger (coded to expense category 550,
 * "Bank & Merchant Fees", as cost recovery — see the PR2 migration).
 *
 * That row shares the care row's invoice_id, resident_id, llc_id and
 * facility_id, because those are all true of it. What is NOT true of it is that
 * the resident owes it. A surcharge is the price of paying by credit card; it is
 * not part of the invoice.
 *
 * SO: a fee row must NEVER count toward
 *   • invoice.amount_paid or invoice.balance
 *   • outstanding AR, aging, or collections figures
 *   • the payments section of a resident statement
 *
 * accounting_payment.payment_kind is the discriminator:
 *   'care'            money applied to the invoice. The DEFAULT, and every row
 *                     written before PR2 (backfilled).
 *   'card_surcharge'  credit-card surcharge collected on top.
 *   'ach_processing'  bank-debit processing fee collected on top.
 *
 * Anything that sums payment rows toward a balance calls isCarePayment() /
 * filterCarePayments() rather than open-coding a string comparison, so there is
 * exactly one place to change if a fourth kind is ever added.
 *
 * ── KEEP IN SYNC ─────────────────────────────────────────────────────────────
 * This file has an EXACT port at supabase/functions/_shared/paymentKind.ts, used
 * by the edge functions (stripe-webhook writes the rows this excludes). The two
 * must stay byte-for-byte equivalent in behaviour, for the same reason
 * invoiceBalance.js and _shared/recomputeInvoiceBalance.ts do: a webhook-written
 * fee row and a hand-keyed one cannot be allowed to be classified differently.
 * Do NOT "improve" one copy without the other.
 */

/** The kind assigned to every row that is money applied to an invoice. */
export const CARE_PAYMENT_KIND = "care";

/** Fee kinds — collected on top of care, coded to 550, excluded from balances. */
export const FEE_PAYMENT_KINDS = ["card_surcharge", "ach_processing"];

/**
 * Is this row money applied to the invoice?
 *
 * NULL / undefined / '' reads as 'care'. That default is load-bearing, not
 * laziness: every pre-PR2 row, and every writer that predates fees, produces a
 * care payment. Treating an unset kind as a fee would silently strand real money
 * out of AR. The unsafe value must be the one you have to ASK for.
 */
export function isCarePayment(payment) {
  const kind = String(payment?.payment_kind ?? "").trim();
  return kind === "" || kind === CARE_PAYMENT_KIND;
}

/** Inverse of isCarePayment — a surcharge / processing-fee row. */
export function isFeePayment(payment) {
  return !isCarePayment(payment);
}

/**
 * Keep only the rows that count toward an invoice balance / AR / statement.
 * Use this before ANY sum of accounting_payment.amount.
 */
export function filterCarePayments(payments = []) {
  return (Array.isArray(payments) ? payments : []).filter(isCarePayment);
}

/** Sum of the care rows only, rounded to cents. */
export function sumCarePayments(payments = []) {
  const total = filterCarePayments(payments).reduce((acc, p) => {
    const n = parseFloat(p?.amount);
    return acc + (Number.isFinite(n) ? n : 0);
  }, 0);
  return Math.round(total * 100) / 100;
}

export default isCarePayment;
