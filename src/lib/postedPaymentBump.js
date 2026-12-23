/**
 * postedPaymentBump — credit an invoice for a payment row that was just inserted.
 * ─────────────────────────────────────────────────────────────────────────────
 * WHY THIS EXISTS (migration 20261216104500)
 * Inserting an accounting_payment row fires trg_payment_clears_collections, which
 * runs cascade_payment_to_oldest(). When the payment is bigger than its invoice,
 * the cascade moves the extra onto the resident's oldest open invoices for the
 * same payer: it credits those invoices itself and REDUCES the payment row to
 * what stays on this invoice.
 *
 * The insert's RETURNING row is taken before that AFTER trigger runs, so it still
 * shows the full amount. Bumping this invoice by the typed amount would count the
 * moved part twice (once on the older invoice, once as a fake credit here), which
 * is exactly the double count found on live in Dec 2026. So:
 *   1. re-read the payment row and use ITS amount;
 *   2. re-read the invoice, because an earlier line of the same split may have
 *      cascaded onto it a moment ago, and a stale copy would overwrite that credit.
 *
 * Returns { amountApplied, invoice, balance, status } where invoice is the fresh
 * copy that was bumped.
 */
import { recomputeInvoiceBalance } from "@/lib/invoiceBalance";

export function roundMoney(n) {
  return Math.round((Number(n) || 0) * 100) / 100;
}

/** Pure: the fields to write on the invoice for amountApplied. */
export function bumpedInvoiceFields(freshInvoice, amountApplied) {
  const amount_paid = roundMoney((Number(freshInvoice?.amount_paid) || 0) + (Number(amountApplied) || 0));
  const { balance, status } = recomputeInvoiceBalance({ ...freshInvoice, amount_paid });
  return { amount_paid, balance, status };
}

/**
 * @param {object} entities   base44.entities (AccountingPayment, AccountingInvoice)
 * @param {object} payment    the row returned by AccountingPayment.create
 * @param {object} invoice    the caller's copy of the invoice (fallback only)
 * @param {number} typedAmount the amount the person entered (fallback only)
 */
export async function creditInvoiceForPostedPayment({ entities, payment, invoice, typedAmount }) {
  const canGet = (e) => typeof e?.get === "function";
  // When the entity layer can read the row back, its amount is the only one
  // used: a failed or empty read stops here (the screen shows the error) rather
  // than falling back to the typed amount, which is the double count. The typed
  // amount is used only where no reader exists at all (test doubles).
  let amountApplied;
  if (payment?.id && canGet(entities.AccountingPayment)) {
    const freshPayment = await entities.AccountingPayment.get(payment.id);
    if (!freshPayment || freshPayment.amount == null || !Number.isFinite(Number(freshPayment.amount))) {
      throw new Error("The payment was saved, but its amount could not be read back to update the invoice. Refresh and check the invoice before posting again.");
    }
    amountApplied = Number(freshPayment.amount);
  } else {
    amountApplied = Number(typedAmount);
  }
  let freshInvoice = invoice;
  if (canGet(entities.AccountingInvoice)) {
    freshInvoice = await entities.AccountingInvoice.get(invoice.id);
    // A stale copy could overwrite a credit the cascade just made: stop instead.
    if (!freshInvoice) {
      throw new Error("The payment was saved, but the invoice could not be read back to update it. Refresh and check the invoice before posting again.");
    }
  }
  const fields = bumpedInvoiceFields(freshInvoice, amountApplied);
  await entities.AccountingInvoice.update(invoice.id, fields);
  return { amountApplied: roundMoney(amountApplied), invoice: freshInvoice, ...fields };
}
