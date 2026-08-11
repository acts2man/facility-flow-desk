/**
 * paymentKind (shared Edge Function helper)
 * ─────────────────────────────────────────────────────────────────────────────
 * EXACT port of src/lib/paymentKind.js — the ONE predicate separating money a
 * resident OWES (a care payment, applied to the invoice) from money collected
 * alongside it (a card surcharge / ACH processing fee, coded to expense category
 * 550 as cost recovery).
 *
 * The behaviour MUST stay identical to the frontend copy, for the same reason
 * recomputeInvoiceBalance.ts must: stripe-webhook WRITES the fee rows that the
 * frontend then has to exclude. If the two disagree about what a fee row is, a
 * surcharge silently becomes a payment on someone's invoice.
 * Do NOT "improve" one copy without the other.
 *
 * See the PR2 migration (20260811120000_accounting_payment_fee_rows.sql) for the
 * column definition and the full rationale.
 */

/** The kind assigned to every row that is money applied to an invoice. */
export const CARE_PAYMENT_KIND = "care";

/** Fee kinds — collected on top of care, coded to 550, excluded from balances. */
export const FEE_PAYMENT_KINDS = ["card_surcharge", "ach_processing"] as const;

export type FeePaymentKind = typeof FEE_PAYMENT_KINDS[number];
export type PaymentKind = "care" | FeePaymentKind;

export interface PaymentKindLike {
  payment_kind?: unknown;
  amount?: unknown;
}

/**
 * Is this row money applied to the invoice?
 *
 * NULL / undefined / '' reads as 'care'. That default is load-bearing: every
 * pre-PR2 row, and every writer that predates fees, produces a care payment.
 * Treating an unset kind as a fee would silently strand real money out of AR.
 * The unsafe value must be the one you have to ASK for.
 */
export function isCarePayment(payment: PaymentKindLike | null | undefined): boolean {
  const kind = String(payment?.payment_kind ?? "").trim();
  return kind === "" || kind === CARE_PAYMENT_KIND;
}

/** Inverse of isCarePayment — a surcharge / processing-fee row. */
export function isFeePayment(payment: PaymentKindLike | null | undefined): boolean {
  return !isCarePayment(payment);
}

/**
 * Keep only the rows that count toward an invoice balance / AR / statement.
 * Use this before ANY sum of accounting_payment.amount.
 */
export function filterCarePayments<T extends PaymentKindLike>(payments: T[] = []): T[] {
  return (Array.isArray(payments) ? payments : []).filter(isCarePayment);
}

/** Sum of the care rows only, rounded to cents. */
export function sumCarePayments(payments: PaymentKindLike[] = []): number {
  const total = filterCarePayments(payments).reduce((acc, p) => {
    const n = parseFloat(p?.amount as string);
    return acc + (Number.isFinite(n) ? n : 0);
  }, 0);
  return Math.round(total * 100) / 100;
}

export default isCarePayment;
