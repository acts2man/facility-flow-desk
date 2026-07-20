/**
 * applyDepositAcrossInvoices — the single source of truth for posting one
 * payment source across N open invoices and (optionally) reconciling the
 * originating bank deposit.
 *
 * Extracted from PostPaymentSplitDialog's per-invoice loop so BOTH the
 * single-resident deposit match AND the multi-resident MasterCare batch apply
 * post payments through identical writes. This is what keeps reversal
 * consistent: every payment row is stamped with the SAME bank_transaction_id and
 * a shared reference_number, exactly as before, so the sibling-aware reversal in
 * PaymentHistory (delete one → restore that invoice; un-reconcile the deposit
 * only when the LAST linked payment is gone) and the unreconcileDeposit RPC keep
 * working unchanged.
 *
 * Per line it: creates one AccountingPayment (resident_id/llc_id/facility_id/
 * customer_id/payer_alias_id taken from THAT line's invoice — never a fixed
 * prop), bumps amount_paid, recomputes invoice.balance + status canonically via
 * the shared recomputeInvoiceBalance helper, and writes a billing-audit row.
 *
 * The deposit reconcile flip is centralized in markDepositReconciled() so the
 * exact field set lives in one place and both callers stay byte-identical.
 */

import { base44 } from "@/api/base44Client";
import { logBillingAudit, displayActor } from "@/lib/billingAudit";
import { recomputeInvoiceBalance } from "@/lib/invoiceBalance";

/**
 * Flip a bank deposit to fully reconciled. Mirrors the block that previously
 * lived inline in PostPaymentSplitDialog (status/reconciled/reconciled_at/
 * reconciled_by_user_id/has_matched_payments). has_matched_payments is the
 * queue-filter flag the reverse path clears when the last linked payment is
 * deleted.
 */
export async function markDepositReconciled(depositId, user) {
  if (!depositId) return;
  await base44.entities.BankTransaction.update(depositId, {
    status: "reconciled",
    reconciled: true,
    reconciled_at: new Date().toISOString(),
    reconciled_by_user_id: user?.id,
    has_matched_payments: true,
  });
}

/**
 * Post one payment per invoice line and optionally reconcile the deposit.
 *
 * @param {object}   args
 * @param {object|null} args.deposit  Bank deposit (credit) row, or null for a
 *   manual (non-deposit) payment. When present, every payment row is stamped
 *   with bank_transaction_id = deposit.id.
 * @param {Array<{invoice: object, amount: number}>} args.lines  Allocations.
 * @param {string}   args.method      Payment method (e.g. 'ach', 'check').
 * @param {string}   [args.reference] Shared reference_number across the rows.
 * @param {string}   args.paymentDate yyyy-MM-dd.
 * @param {object}   args.user        Resolved actor ({ id, email, ... }).
 * @param {string}   [args.notes]     Optional base note.
 * @param {string[]} [args.attachmentUrls] Optional proof-of-payment URLs.
 * @param {boolean}  [args.reconcileDeposit=true]  When true AND a deposit is
 *   given AND at least one payment was created, flip the deposit to reconciled.
 *   Pass false to leave the deposit open (the partial-batch case — the caller
 *   decides when the deposit is fully covered).
 * @param {string}   [args.checkGroupId]  Shared uuid stamped on check_group_id
 *   of every payment row so the rows minted from one physical check (invoice
 *   rows + any sibling PNI deposit) are linkable. Undefined = no group (leaves
 *   the column NULL, the ordinary single-payment case).
 * @param {string}   [args.groupAuditNote]  Optional sentence appended to each
 *   payment's billing-audit note (e.g. the PNI-portion note).
 * @param {boolean}  [args.cashNotDeposited=false]  When true, every payment row
 *   is stamped cash_not_deposited=true (+ cash_taken_by / cash_disposition) and
 *   a "CASH NOT DEPOSITED — …" stamp is prepended to its notes. Such a payment
 *   still settles its invoice exactly like any other, but is EXCLUDED from bank
 *   reconciliation / deposit matching (it will never appear as a bank deposit).
 * @param {string}   [args.cashTakenBy]      Who physically took/cashed the cash.
 * @param {string}   [args.cashDisposition]  'owner_draw' | '1099'.
 * @param {Object<string,string>} [args.facilityNameById]  facility_id → clean
 *   home name, used only to render the "Home {facility}" part of the cash stamp.
 *
 * @returns {Promise<{payments: Array, residentIds: string[], reconciled: boolean}>}
 *   payments: [{ id, invoice, resident_id, amount }]; residentIds: distinct
 *   resident ids touched (so callers can sync collections per resident).
 */
export async function applyDepositAcrossInvoices({
  deposit = null,
  lines = [],
  method,
  reference,
  paymentDate,
  user,
  notes,
  attachmentUrls = [],
  reconcileDeposit = true,
  checkGroupId = null,
  groupAuditNote = "",
  cashNotDeposited = false,
  cashTakenBy = null,
  cashDisposition = null,
  facilityNameById = {},
}) {
  const activeLines = (lines || []).filter(l => l && l.invoice && Number(l.amount) > 0);
  const total = activeLines.length;
  const createdRows = [];
  const residentIds = new Set();

  for (let i = 0; i < activeLines.length; i++) {
    const { invoice, amount } = activeLines[i];

    // Cash — not deposited: prepend the audit stamp to the user's notes (only if
    // not already present — keeps a re-post idempotent). The facility comes from
    // THIS line's invoice so a split across homes stamps each row correctly.
    let userNotes = notes || "";
    if (cashNotDeposited && !/CASH NOT DEPOSITED/i.test(userNotes)) {
      const facName = facilityNameById[invoice.facility_id] || invoice.facility_id || "—";
      const dispLabel = cashDisposition === "owner_draw" ? "owner draw" : "1099";
      const stamp = `CASH NOT DEPOSITED — cashed by ${cashTakenBy || "unknown"} — ${dispLabel} — Home ${facName} — ${paymentDate}`;
      userNotes = userNotes ? `${stamp} — ${userNotes}` : stamp;
    }
    const rowNotes = total > 1
      ? `Split payment ${i + 1} of ${total}${userNotes ? ` — ${userNotes}` : ""}${reference ? ` (Ref: ${reference})` : ""}`
      : (userNotes || undefined);

    const payment = await base44.entities.AccountingPayment.create({
      llc_id: invoice.llc_id,
      facility_id: invoice.facility_id,
      invoice_id: invoice.id,
      resident_id: invoice.resident_id,
      customer_id: invoice.customer_id,
      payer_alias_id: invoice.payer_alias_id,
      // Link to the originating bank deposit so the match is reversible and the
      // deposit can be reconciled. Undefined for the manual (non-deposit) flow.
      bank_transaction_id: deposit?.id || undefined,
      // Shared uuid tying together every row minted from one physical check
      // (split invoice rows + any carved-out PNI deposit). Undefined = no group.
      check_group_id: checkGroupId || undefined,
      amount,
      payment_date: paymentDate,
      method,
      reference_number: reference || undefined,
      status: "completed",
      notes: rowNotes,
      // Cash-not-deposited flag + disposition. Only written when the flag is on,
      // so ordinary deposited payments are byte-identical to before (the column
      // defaults to false in the DB).
      ...(cashNotDeposited ? {
        cash_not_deposited: true,
        cash_taken_by: cashTakenBy || undefined,
        cash_disposition: cashDisposition || undefined,
      } : {}),
      posted_by_email: user?.email,
      attachment_urls: attachmentUrls.length > 0 ? attachmentUrls : undefined,
    });

    // Reduce the invoice — bump amount_paid and recompute the balance canonically
    // via the shared recomputeInvoiceBalance helper (never delta-patched), so this
    // surface flips balance + status identically to every other apply path.
    const newAmountPaid = (invoice.amount_paid || 0) + amount;
    const { balance: newBalance, status: newStatus } = recomputeInvoiceBalance({
      ...invoice,
      amount_paid: newAmountPaid,
    });
    await base44.entities.AccountingInvoice.update(invoice.id, {
      balance: newBalance,
      amount_paid: newAmountPaid,
      status: newStatus,
    });

    await logBillingAudit({
      resident_id: invoice.resident_id,
      entity_type: "Payment",
      entity_id: invoice.id,
      action: "payment_posted",
      notes: `Payment of $${amount.toFixed(2)} via ${method}${reference ? ` (Ref: ${reference})` : ""} applied to invoice #${invoice.number} (split ${i + 1}/${total}). New balance: $${newBalance.toFixed(2)}.${groupAuditNote ? ` ${groupAuditNote}` : ""}`,
      performed_by: displayActor(user),
    });

    createdRows.push({ id: payment.id, invoice, resident_id: invoice.resident_id, amount });
    if (invoice.resident_id) residentIds.add(invoice.resident_id);
  }

  let reconciled = false;
  if (deposit && reconcileDeposit && createdRows.length > 0) {
    await markDepositReconciled(deposit.id, user);
    reconciled = true;
  }

  return { payments: createdRows, residentIds: [...residentIds], reconciled };
}
