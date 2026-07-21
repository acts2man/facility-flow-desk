/**
 * recomputeInvoiceBalance (shared Edge Function helper)
 * ─────────────────────────────────────────────────────────────────────────────
 * EXACT port of src/lib/invoiceBalance.js — the frontend's single source of truth
 * for an invoice's stored balance and status after any balance-changing write.
 * The formula MUST stay byte-for-byte identical to the frontend so a webhook-
 * recorded payment and a hand-keyed payment can never diverge. Do NOT "improve"
 * one copy without the other.
 *
 * THE CANONICAL RULE — balance is ALWAYS recomputed from scratch, never by delta:
 *   balance = round(total - amount_paid - credits_applied - write_offs_applied, 2)
 *
 * Pass an invoice object whose total / amount_paid / credits_applied /
 * write_offs_applied / status fields already hold their intended POST-write
 * values; this returns { balance, status } to persist.
 *
 * NOTE ON "partial": a partially-paid invoice is stored within the open/overdue
 * vocabulary; it is surfaced to users as "Partial" by the display layer. Storing
 * a distinct 'partial' status would drop such invoices out of AR aging and
 * collections, so we deliberately do not.
 */

const toNum = (v: unknown): number => {
  const n = parseFloat(v as string);
  return Number.isFinite(n) ? n : 0;
};

const round2 = (n: number): number => Math.round(n * 100) / 100;

export interface InvoiceLike {
  total?: unknown;
  amount_paid?: unknown;
  credits_applied?: unknown;
  write_offs_applied?: unknown;
  status?: string;
}

/**
 * @param invoice AccountingInvoice with intended post-write field values
 *   (total, amount_paid, credits_applied, write_offs_applied, status).
 * @returns { balance, status }
 */
export function recomputeInvoiceBalance(
  invoice: InvoiceLike = {},
): { balance: number; status: string } {
  const status = invoice.status;

  // Terminal ledger states — status is authoritative and the balance is forced
  // to $0. A written-off / voided invoice never owes anything and must never
  // re-enter aging or collections.
  if (status === "void" || status === "write_off") {
    return { balance: 0, status };
  }

  const total = toNum(invoice.total);
  const amountPaid = toNum(invoice.amount_paid);
  const creditsApplied = toNum(invoice.credits_applied);
  const writeOffsApplied = toNum(invoice.write_offs_applied);

  const balance = round2(total - amountPaid - creditsApplied - writeOffsApplied);
  const moneyApplied = amountPaid + creditsApplied + writeOffsApplied > 0;

  // balance <= 0 with money applied → fully settled. Any overpayment is left as a
  // NEGATIVE balance (surfaced as a credit) rather than a bogus small positive.
  if (balance <= 0 && moneyApplied) {
    return { balance, status: "paid" };
  }

  // Balance remains (or a zero-total invoice with nothing applied). Preserve an
  // existing 'overdue' marker; otherwise 'open'.
  return { balance, status: status === "overdue" ? "overdue" : "open" };
}

export default recomputeInvoiceBalance;
