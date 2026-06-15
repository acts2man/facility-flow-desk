import { deriveInvoiceStatus } from "@/lib/invoiceStatus";

// Shared apply-funds math — the SINGLE source of truth for applying a resident's
// available funds (unapplied credit memos + held cash-on-account payments) to an
// invoice. Extracted verbatim from ApplyCreditDialog.jsx and ApplyPaymentDialog.jsx
// so the dialogs and the manual auto-apply hook stay byte-identical.
//
// NOTE: these helpers contain only the apply math + entity writes. Validation,
// audit logging, toasts, and cache invalidation stay with each caller so existing
// dialog behavior is unchanged.

/**
 * Apply a list of unapplied credit memos to one invoice (FIFO, up to balance).
 * Mirrors ApplyCreditDialog: each credit's applied_to_invoice_id is set; a credit
 * that overshoots the remaining balance is split (shrink original to the applied
 * portion, create a new unapplied credit memo for the remainder). The invoice's
 * balance / credits_applied / status are updated once at the end.
 *
 * @returns {{ totalApplied, newBalance, newCreditsApplied, newStatus, splitCount, applied }}
 */
export async function applyCreditsToInvoice({ base44, invoice, credits, user }) {
  const invoiceBalance = invoice?.balance || 0;
  let remainingBalance = invoiceBalance;
  let totalApplied = 0;
  let splitCount = 0;
  const applied = [];

  for (const credit of credits) {
    if (remainingBalance <= 0) break;
    const creditAmount = Math.abs(credit.total || 0);

    if (creditAmount <= remainingBalance) {
      // Fully consumed — mark as applied, no split needed
      await base44.entities.AccountingInvoice.update(credit.id, {
        applied_to_invoice_id: invoice.id,
      });
      totalApplied += creditAmount;
      remainingBalance -= creditAmount;
      applied.push({ id: credit.id, amount: creditAmount });
    } else {
      // Partially consumed — split required
      const appliedPortion = remainingBalance;
      const leftoverPortion = creditAmount - appliedPortion;

      // Shrink original credit to applied portion only
      await base44.entities.AccountingInvoice.update(credit.id, {
        applied_to_invoice_id: invoice.id,
        total: -appliedPortion,
        subtotal: -appliedPortion,
        balance: -appliedPortion,
        notes: `Split from credit memo — applied $${appliedPortion.toFixed(2)} to invoice #${invoice.number}`,
      });

      // Create new unapplied credit for the remainder
      await base44.entities.AccountingInvoice.create({
        llc_id: credit.llc_id,
        facility_id: credit.facility_id,
        customer_id: credit.customer_id,
        resident_id: credit.resident_id,
        billing_profile_id: credit.billing_profile_id,
        payer_alias_id: credit.payer_alias_id,
        date: credit.date,
        total: -leftoverPortion,
        subtotal: -leftoverPortion,
        balance: -leftoverPortion,
        status: "credit_memo",
        invoice_type: "credit_memo",
        credit_reason: credit.credit_reason,
        delivery_status: "not_sent",
        applied_to_invoice_id: null,
        notes: `Remainder from split credit memo #${credit.number} — $${leftoverPortion.toFixed(2)} unapplied`,
        created_by_email: user?.email,
      });

      totalApplied += appliedPortion;
      remainingBalance = 0;
      splitCount++;
      applied.push({ id: credit.id, amount: appliedPortion, split: true });
    }
  }

  // Reduce invoice balance
  const newCreditsApplied = (invoice.credits_applied || 0) + totalApplied;
  const newBalance = Math.max(0, invoiceBalance - totalApplied);
  const newStatus = deriveInvoiceStatus(newBalance, "credit_memo", null, invoice.status);
  await base44.entities.AccountingInvoice.update(invoice.id, {
    balance: newBalance,
    credits_applied: newCreditsApplied,
    status: newStatus,
  });

  return { totalApplied, newBalance, newCreditsApplied, newStatus, splitCount, applied };
}

/**
 * Apply a list of held (unapplied) payments to one invoice (FIFO, up to balance).
 * Mirrors ApplyPaymentDialog: each held payment is linked to the invoice (with
 * facility/llc/customer/payer stamped from the invoice); a payment that overshoots
 * the remaining balance is split (shrink original to the applied portion, create a
 * new held payment for the remainder). The invoice's amount_paid / balance / status
 * are updated once at the end (PAYMENT math, not credits_applied).
 *
 * @returns {{ totalApplied, newBalance, newStatus, splitCount, applied }}
 */
export async function applyPaymentsToInvoice({ base44, invoice, payments, user, residentId }) {
  const invoiceBalance = invoice?.balance || 0;
  let remainingBalance = invoiceBalance;
  let totalApplied = 0;
  let splitCount = 0;
  const applied = [];

  for (const payment of payments) {
    if (remainingBalance <= 0) break;
    const amt = Math.abs(payment.amount || 0);

    if (amt <= remainingBalance) {
      // Fully applied — link to the invoice and stamp invoice attribution.
      await base44.entities.AccountingPayment.update(payment.id, {
        invoice_id: invoice.id,
        facility_id: invoice.facility_id,
        llc_id: invoice.llc_id,
        customer_id: invoice.customer_id,
        payer_alias_id: invoice.payer_alias_id || payment.payer_alias_id,
        notes: `${payment.notes ? `${payment.notes} ` : ""}Applied to invoice #${invoice.number}.`,
      });
      totalApplied += amt;
      remainingBalance -= amt;
      applied.push({ id: payment.id, amount: amt });
    } else {
      // Partially applied — split: shrink this row to the applied portion,
      // and create a new held payment for the leftover.
      const appliedPortion = remainingBalance;
      const leftoverPortion = amt - appliedPortion;

      await base44.entities.AccountingPayment.update(payment.id, {
        invoice_id: invoice.id,
        facility_id: invoice.facility_id,
        llc_id: invoice.llc_id,
        customer_id: invoice.customer_id,
        payer_alias_id: invoice.payer_alias_id || payment.payer_alias_id,
        amount: appliedPortion,
        notes: `Split from cash on account — applied $${appliedPortion.toFixed(2)} to invoice #${invoice.number}.`,
      });

      await base44.entities.AccountingPayment.create({
        invoice_id: null,
        status: "completed",
        resident_id: payment.resident_id || residentId,
        amount: leftoverPortion,
        payment_date: payment.payment_date,
        method: payment.method,
        reference_number: payment.reference_number || undefined,
        notes: `Remainder from split payment — $${leftoverPortion.toFixed(2)} held as cash on account.`,
        posted_by_email: user?.email,
        customer_id: payment.customer_id,
        payer_alias_id: payment.payer_alias_id,
        // Keep the held remainder attributed so it stays visible in
        // facility-filtered statements / LLC-scoped reports.
        llc_id: payment.llc_id,
        facility_id: payment.facility_id,
      });

      totalApplied += appliedPortion;
      remainingBalance = 0;
      splitCount++;
      applied.push({ id: payment.id, amount: appliedPortion, split: true });
    }
  }

  // Update the target invoice with PAYMENT math (not credits_applied).
  const newBalance = Math.max(0, invoiceBalance - totalApplied);
  const newStatus = deriveInvoiceStatus(newBalance, "payment", null, invoice.status);
  await base44.entities.AccountingInvoice.update(invoice.id, {
    amount_paid: (invoice.amount_paid || 0) + totalApplied,
    balance: newBalance,
    status: newStatus,
  });

  return { totalApplied, newBalance, newStatus, splitCount, applied };
}

/**
 * Compute a resident's available funds:
 *   - unapplied credit memos (AccountingInvoice credit_memo, applied_to_invoice_id null, not write-off)
 *   - held payments / cash on account (AccountingPayment, invoice_id null, not reversed)
 */
export async function getAvailableFunds({ base44, residentId }) {
  const [invoices, payments] = await Promise.all([
    base44.entities.AccountingInvoice.filter({ resident_id: residentId }, "-date", 200),
    base44.entities.AccountingPayment.filter({ resident_id: residentId }, "-payment_date", 200),
  ]);

  const credits = (invoices || []).filter(i =>
    (i.invoice_type === "credit_memo" || i.status === "credit_memo") &&
    !i.applied_to_invoice_id &&
    i.invoice_type !== "write_off" &&
    i.status !== "write_off"
  );
  const heldPayments = (payments || []).filter(p => !p.invoice_id && p.status !== "reversed");

  const creditTotal = credits.reduce((s, c) => s + Math.abs(c.total || 0), 0);
  const cashTotal = heldPayments.reduce((s, p) => s + Math.abs(p.amount || 0), 0);

  return { credits, heldPayments, creditTotal, cashTotal, total: creditTotal + cashTotal };
}

/**
 * Auto-apply a resident's available funds to a single target invoice.
 * Order: CREDITS FIRST, then held cash. FIFO within each, only up to the
 * invoice's balance; stops when the balance hits $0 or funds run out.
 *
 * Reuses applyCreditsToInvoice / applyPaymentsToInvoice (the same math the
 * dialogs use). Does NOT log audit / send anything — the caller decides delivery.
 *
 * @returns {{ newBalance, appliedCredits, appliedPayments }}
 */
export async function autoApplyFundsToInvoice({ base44, invoice, residentId, user, funds }) {
  const f = funds || (await getAvailableFunds({ base44, residentId }));

  // FIFO oldest-first within each pool.
  const credits = [...f.credits].sort(
    (a, b) => new Date(a.date || a.created_date || 0) - new Date(b.date || b.created_date || 0)
  );
  const heldPayments = [...f.heldPayments].sort(
    (a, b) => new Date(a.payment_date || a.created_date || 0) - new Date(b.payment_date || b.created_date || 0)
  );

  let working = { ...invoice };
  let appliedCredits = { totalApplied: 0, splitCount: 0, applied: [] };
  let appliedPayments = { totalApplied: 0, splitCount: 0, applied: [] };

  // 1) CREDITS FIRST
  if ((working.balance || 0) > 0 && credits.length > 0) {
    appliedCredits = await applyCreditsToInvoice({ base44, invoice: working, credits, user });
    working = {
      ...working,
      balance: appliedCredits.newBalance,
      credits_applied: appliedCredits.newCreditsApplied,
      status: appliedCredits.newStatus,
    };
  }

  // 2) THEN HELD CASH
  if ((working.balance || 0) > 0 && heldPayments.length > 0) {
    appliedPayments = await applyPaymentsToInvoice({ base44, invoice: working, payments: heldPayments, user, residentId });
    working = {
      ...working,
      amount_paid: (working.amount_paid || 0) + appliedPayments.totalApplied,
      balance: appliedPayments.newBalance,
      status: appliedPayments.newStatus,
    };
  }

  return { newBalance: working.balance || 0, appliedCredits, appliedPayments };
}
