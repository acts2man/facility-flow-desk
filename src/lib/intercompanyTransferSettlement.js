import { parseTransferAmount } from "@/lib/intercompanyTransferCap";

/**
 * Intercompany-transfer SETTLEMENT TYPE — PURE, no base44 import, so the service,
 * the dialog, both pages and the unit tests share one definition.
 *
 *   apply_to_invoice  (default; NULL reads as this) — confirming posts an
 *                     `intercompany` payment on the target invoice.
 *   cash_only         — the invoices were already paid. No invoice, no payment, no
 *                     collections hold. Confirming only closes the transfer.
 *
 * The same list is the CHECK in supabase/migrations/*_intercompany_transfer_cash_only.sql;
 * intercompanyCashOnly.test.js fails if the two drift.
 */
export const SETTLEMENT_APPLY = "apply_to_invoice";
export const SETTLEMENT_CASH_ONLY = "cash_only";
export const SETTLEMENT_TYPES = [SETTLEMENT_APPLY, SETTLEMENT_CASH_ONLY];

export const isCashOnly = (t) => t?.settlement_type === SETTLEMENT_CASH_ONLY;

// True for a cash-only row AND for the legacy rows that were created with no
// invoice (live: 10 on 2026-11-25). Drives the "No invoice" badge.
export const hasNoInvoice = (t) => !t?.invoice_id;

export function settlementLabel(t) {
  if (isCashOnly(t)) return "Cash only";
  if (hasNoInvoice(t)) return "No invoice (legacy)";
  return "Applied to invoice";
}

/**
 * Everything a cash-only transfer needs, in the words shown to the operator.
 * The database CHECK enforces the bank accounts + note independently; this gives
 * the person a sentence instead of a constraint name.
 * `invoiceId` is passed so a stray invoice link is reported, not silently kept.
 */
export function cashOnlyProblems({ toLlcId, fromLlcId, fromBankAccountId, toBankAccountId, note, amount, invoiceId } = {}) {
  const out = [];
  if (!toLlcId) out.push("A receiving (to) LLC is required.");
  if (!fromBankAccountId) out.push("A sending (from) bank account is required.");
  if (!toBankAccountId) out.push("A receiving (to) bank account is required.");
  if (fromLlcId && toLlcId && fromLlcId === toLlcId) out.push("The sending and receiving LLC must be different.");
  if (!(parseTransferAmount(amount) > 0)) out.push("Amount must be greater than zero.");
  if (!String(note ?? "").trim()) out.push("A note is required for a cash transfer only (say which invoices it settled and why none is applied).");
  if (invoiceId) out.push("A cash transfer only cannot have a target invoice.");
  return out;
}
