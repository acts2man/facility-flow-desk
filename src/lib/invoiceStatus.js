/**
 * CENTRALIZED INVOICE STATUS LOGIC
 * ─────────────────────────────────────────────────────────────────────────────
 * Single source of truth for computing what status an invoice should have
 * after a balance-changing transaction (payment, credit memo, or write-off).
 *
 * Rules:
 *   balance > 0  → "open" or "overdue" (keep existing; caller should not change)
 *   balance = 0, reduced by write_off → "write_off"
 *   balance = 0, reduced by payment → "paid"
 *   balance = 0, reduced by credit memo (bad_debt_write_off) → "write_off" (legacy path)
 *   balance = 0, reduced by credit memo (other reason) → "paid" (settled via credit)
 *   balance < 0  → "paid" (overpayment — treated as fully closed)
 *
 * @param {number} newBalance - The balance after the transaction
 * @param {"payment"|"credit_memo"|"write_off"} transactionType - What reduced the balance
 * @param {string|null} creditReason - The credit_reason if transactionType = credit_memo
 * @param {string} currentStatus - The invoice's current status (fallback for partial)
 * @returns {string} The new status to write to AccountingInvoice
 */
export function deriveInvoiceStatus(newBalance, transactionType, creditReason, currentStatus) {
  if (newBalance > 0) {
    // Still has a balance — don't change status here; let the overdue automation handle it
    return currentStatus || "open";
  }

  // Balance is 0 or negative — invoice is fully closed
  if (transactionType === "write_off") {
    return "write_off";
  }

  // Legacy: credit_memo with bad_debt_write_off reason → write_off
  if (transactionType === "credit_memo" && creditReason === "bad_debt_write_off") {
    return "write_off";
  }

  // All other zero-balance outcomes (payment, courtesy credit, adjustment, overpayment)
  return "paid";
}