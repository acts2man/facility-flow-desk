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

// ── In-transit conversion: ONLY the bank accounts and the note may change ───────
// An in_transit transfer has already started at the bank, so converting it to a
// cash transfer only must not be a back door for rewriting what was sent. These are
// the fields that are FROZEN; the service and the dialog both use this one list.
const sameText = (a, b) => ((a ?? "") === "" ? null : String(a)) === ((b ?? "") === "" ? null : String(b));
const sameAmount = (a, b) => Math.abs(Number(a) - Number(b)) < 0.005;

/**
 * Names of the frozen fields the caller tried to change. A field the caller did not
 * supply (undefined) counts as unchanged. Empty array = the conversion is allowed.
 * @param {object} fresh  the stored transfer row
 * @param {object} input  { amount, fromLlcId, toLlcId, residentId, expectedBy, reference, reasonId, paymentMethod }
 */
export function inTransitConversionChanges(fresh, input = {}) {
  const out = [];
  const has = (v) => v !== undefined;
  if (has(input.amount) && !sameAmount(input.amount, fresh?.amount)) out.push("amount");
  if (has(input.fromLlcId) && !sameText(input.fromLlcId, fresh?.from_llc_id)) out.push("from LLC");
  if (has(input.toLlcId) && !sameText(input.toLlcId, fresh?.to_llc_id)) out.push("to LLC");
  if (has(input.residentId) && !sameText(input.residentId, fresh?.resident_id)) out.push("resident");
  if (has(input.expectedBy) && !sameText(input.expectedBy, fresh?.expected_by)) out.push("expected-by date");
  if (has(input.reference) && !sameText(input.reference, fresh?.reference)) out.push("reference");
  if (has(input.reasonId) && !sameText(input.reasonId, fresh?.reason_id)) out.push("reason category");
  if (has(input.paymentMethod) && !sameText(input.paymentMethod || "intercompany", fresh?.payment_method || "intercompany")) out.push("payment method");
  return out;
}

/**
 * Split pending transfers into check groups and singles for the Pending tab.
 * A transfer is grouped only when it has a check_group_id AND is not a cash
 * transfer only: a cash-only row never belongs to a multi-invoice group card, so
 * "Confirm group" can never confirm it (belt and braces on top of the service
 * clearing check_group_id when a line is converted).
 */
export function splitPendingByCheckGroup(pending = []) {
  const byGid = new Map();
  const singles = [];
  for (const t of pending) {
    if (t.check_group_id && !isCashOnly(t)) {
      if (!byGid.has(t.check_group_id)) byGid.set(t.check_group_id, { gid: t.check_group_id, lines: [] });
      byGid.get(t.check_group_id).lines.push(t);
    } else {
      singles.push(t);
    }
  }
  return { groups: [...byGid.values()], singles };
}
