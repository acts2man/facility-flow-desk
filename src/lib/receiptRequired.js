/**
 * Which coded bank charges still owe a receipt ("Missing Receipts").
 *
 * Owner decision 2026-12-23: the office does not chase receipts for charges
 * before 2026-12-22. Older charges simply stop counting; nothing about them is
 * changed or deleted (their coding, any receipt already attached and the bank
 * row all stay). Recurring bills (rent, utilities, insurance, subscriptions)
 * never owe a receipt either: they are the same list that gets no receipt
 * email (isRecurringBill in cardReceiptMatch.js), so the two can't disagree.
 *
 * To move the start date, change RECEIPTS_REQUIRED_FROM here only.
 */
import { isRecurringBill } from "@/lib/cardReceiptMatch";

export const RECEIPTS_REQUIRED_FROM = "2026-12-22";

/** Server-side filter piece: only charges on/after the start date. */
export const RECEIPT_DATE_FILTER = { transaction_date: { $gte: RECEIPTS_REQUIRED_FROM } };

/** Columns a caller must read for isMissingReceipt() to decide. */
export const MISSING_RECEIPT_COLUMNS = "id,amount,status,receipt_url,transaction_date,description,vendor_name";

/** True when a coded charge still needs a receipt attached. */
export function isMissingReceipt(t) {
  if (!t || t.status !== "coded" || t.receipt_url) return false;
  const d = String(t.transaction_date || "").slice(0, 10);
  if (!d || d < RECEIPTS_REQUIRED_FROM) return false;
  return !isRecurringBill(t);
}
