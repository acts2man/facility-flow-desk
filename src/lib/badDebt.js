/**
 * Bad debt rules for the Finance Reports "Bad Debt Write-Offs" report.
 *
 * An invoice is bad debt when any part of it was written off:
 *  - write_offs_applied > 0 (partial or full write-off on the invoice itself; the
 *    invoice can still read "paid" when the rest was collected), or
 *  - status / invoice_type 'write_off' (older full write-offs), or
 *  - a legacy credit memo whose credit_reason is 'bad_debt_write_off'.
 *
 * The written-off amount is write_offs_applied when it is set, never the whole
 * invoice total: an invoice of $3,742 with $1,242 collected and $2,500 written off
 * is $2,500 of bad debt. Rows with no write_offs_applied (older full write-offs,
 * legacy credit memos) fall back to the invoice total, as the report did before.
 */
export function isLegacyBadDebtMemo(inv) {
  return (inv?.invoice_type === "credit_memo" || inv?.status === "credit_memo")
    && inv?.credit_reason === "bad_debt_write_off";
}

export function isBadDebtInvoice(inv) {
  if (!inv) return false;
  return Number(inv.write_offs_applied || 0) > 0
    || inv.invoice_type === "write_off" || inv.status === "write_off"
    || isLegacyBadDebtMemo(inv);
}

export function badDebtWriteOffAmount(inv) {
  const wo = Number(inv?.write_offs_applied || 0);
  if (wo > 0) return Math.round(wo * 100) / 100;
  return Math.abs(Number(inv?.total || 0));
}
