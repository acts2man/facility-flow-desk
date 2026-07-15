/**
 * invoiceBalance — THE single source of truth for an invoice's stored balance
 * and status after ANY manual balance-changing write.
 * ─────────────────────────────────────────────────────────────────────────────
 * WHY THIS EXISTS
 * The manual paths (edit, direct adjustment, credit application, payment
 * application, write-off, void) used to patch `balance` INCREMENTALLY, e.g.
 *   new_balance = old_balance + (new_total - old_total)
 * which silently ignores amount_paid / credits_applied / write_offs_applied. On
 * an invoice that already had money applied this strands the prior payments and
 * credits (a fully-paid $4,500 invoice edited 4500→4000 tracked to a bogus small
 * positive balance instead of a -$500 credit; a legacy invoice with credits went
 * to -$34,040 when its total was edited down).
 *
 * THE CANONICAL RULE — balance is ALWAYS recomputed from scratch, never by delta:
 *   balance = round(total - amount_paid - credits_applied - write_offs_applied, 2)
 *
 * Pass an invoice object whose total / amount_paid / credits_applied /
 * write_offs_applied / status fields already hold their intended POST-write
 * values; this returns { balance, status } to persist.
 *
 * NOTE ON "partial": a partially-paid invoice is stored within the open/overdue
 * vocabulary (the ~14 outstanding-AR / collections / apply-target predicates key
 * on ['open','overdue']). It is surfaced to users as "Partial" by the display
 * layer — reportLogic.getPaymentStatus() and statementDisplay.invoiceStatus() —
 * which derive it from amount_paid > 0 && balance > 0. Storing a distinct
 * 'partial' status would drop such invoices out of AR aging and collections, so
 * we deliberately do not.
 */

const toNum = (v) => {
  const n = parseFloat(v);
  return Number.isFinite(n) ? n : 0;
};

const round2 = (n) => Math.round(n * 100) / 100;

/**
 * @param {object} invoice AccountingInvoice with intended post-write field values
 *   (total, amount_paid, credits_applied, write_offs_applied, status).
 * @returns {{ balance: number, status: string }}
 */
export function recomputeInvoiceBalance(invoice = {}) {
  const status = invoice.status;

  // Terminal ledger states — status is authoritative and the balance is forced
  // to $0. A written-off / voided invoice never owes anything and must never
  // re-enter aging or collections. (Callers set status='write_off' only for a
  // FULL write-off; a partial write-off leaves status open and is handled by the
  // canonical formula below via write_offs_applied.)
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
  // existing 'overdue' marker; otherwise 'open'. A partially-paid invoice reads
  // "Partial" via the display layer (see the note above).
  return { balance, status: status === "overdue" ? "overdue" : "open" };
}

export default recomputeInvoiceBalance;
