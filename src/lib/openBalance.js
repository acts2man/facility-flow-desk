/**
 * openBalanceOf — the remaining balance an invoice actually owes, computed
 * from the raw ledger columns rather than the (possibly stale) `balance`
 * column or `status`. Live data has invoices whose status reads "paid" while
 * a balance remains, and vice versa — this is the single source of truth for
 * any "Open only" filter.
 *
 *   openBalance = total - amount_paid - credits_applied - write_offs_applied
 *
 * A remainder is "open" when it exceeds $0.005 (guards against float noise).
 */
export const OPEN_BALANCE_EPSILON = 0.005;

export function openBalanceOf(invoice) {
  return (invoice?.total || 0) - (invoice?.amount_paid || 0) - (invoice?.credits_applied || 0) - (invoice?.write_offs_applied || 0);
}

export function isOpenInvoice(invoice) {
  return openBalanceOf(invoice) > OPEN_BALANCE_EPSILON;
}
