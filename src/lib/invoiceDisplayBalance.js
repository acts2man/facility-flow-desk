/**
 * What an invoice row should SHOW as its remaining balance.
 *
 * A credit memo is stored with total = balance = -amount (that negative number is
 * the memo's own amount, not money owed or owed back). Once it is applied to an
 * invoice (applied_to_invoice_id set), the credit already sits on that invoice's
 * credits_applied, so the memo itself has nothing left: show $0.00 and "Fully
 * applied". An unapplied memo shows its amount as credit still available.
 *
 * Display only. Never write this back to invoice.balance, and never use it for A/R.
 */
export function isCreditMemo(inv) {
  return !!inv && (inv.invoice_type === "credit_memo" || inv.status === "credit_memo");
}

export function invoiceDisplayBalance(inv) {
  if (!inv) return { balance: 0, label: null };
  const raw = Number(inv.balance || 0);
  if (isCreditMemo(inv)) {
    if (inv.applied_to_invoice_id) return { balance: 0, label: "Fully applied" };
    return { balance: 0, label: `Unapplied credit $${Math.abs(raw).toFixed(2)}` };
  }
  return { balance: raw, label: null };
}
