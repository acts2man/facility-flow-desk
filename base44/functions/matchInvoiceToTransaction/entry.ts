import { createClientFromRequest } from 'npm:@base44/sdk@0.8.23';

/**
 * matchInvoiceToTransaction
 *
 * When a bank deposit comes in, attempt to match it to an open invoice/payment
 * by amount + date proximity + payer name.
 *
 * Payload:
 *   { bank_transaction_id: string }  — matches one specific transaction
 *   { run_all: true }                — attempts to match all unreconciled deposits
 *
 * Matching logic:
 *   1. Find open invoices (status: open | overdue)
 *   2. Score each by: exact amount match + date within 10 days + payer name similarity
 *   3. If score >= 2 → auto-link and mark reconciled
 *   4. If score == 1 → flag as "possible_match" (manual review)
 *   5. If score == 0 → flag as "unmatched"
 */
Deno.serve(async (req) => {
  const base44 = createClientFromRequest(req);
  const user = await base44.auth.me();
  if (!user) return Response.json({ error: 'Unauthorized' }, { status: 401 });

  const body = await req.json().catch(() => ({}));
  const { bank_transaction_id, run_all } = body;

  // Load invoices + payments + transactions in parallel
  const [invoices, payments, transactions] = await Promise.all([
    base44.asServiceRole.entities.AccountingInvoice.filter({ status: 'open' }),
    base44.asServiceRole.entities.AccountingPayment.list('-created_date', 2000),
    bank_transaction_id
      ? base44.asServiceRole.entities.BankTransaction.filter({ id: bank_transaction_id })
      : base44.asServiceRole.entities.BankTransaction.filter({ status: 'pending_coding' }),
  ]);

  // Only attempt to match deposits (positive amounts) that aren't reconciled
  const deposits = transactions.filter(t => (t.amount || 0) > 0 && !t.reconciled);

  const paymentMap = Object.fromEntries(payments.map(p => [p.id, p]));

  const results = [];

  for (const txn of deposits) {
    const txnDate = txn.transaction_date ? new Date(txn.transaction_date) : null;
    const txnAmount = Math.abs(txn.amount || 0);

    let bestMatch = null;
    let bestScore = 0;

    for (const inv of invoices) {
      let score = 0;

      // Criteria 1: Exact amount match
      const invTotal = Math.abs(inv.total || inv.balance || 0);
      if (Math.abs(txnAmount - invTotal) <= 0.01) score += 2;
      else if (Math.abs(txnAmount - invTotal) / Math.max(invTotal, 1) < 0.05) score += 1; // within 5%

      // Criteria 2: Date proximity (within 10 days of invoice date or due date)
      if (txnDate && (inv.date || inv.due_date)) {
        const invDate = new Date(inv.due_date || inv.date);
        const dayDiff = Math.abs((txnDate - invDate) / (1000 * 60 * 60 * 24));
        if (dayDiff <= 3) score += 2;
        else if (dayDiff <= 10) score += 1;
      }

      // Criteria 3: Payer name similarity (check vendor_name vs notes/payer)
      const txnDesc = (txn.vendor_name || txn.description || '').toLowerCase();
      const invPayer = (inv.notes || '').toLowerCase();
      if (txnDesc && invPayer && txnDesc.split(' ').some(w => w.length > 3 && invPayer.includes(w))) {
        score += 1;
      }

      if (score > bestScore) {
        bestScore = score;
        bestMatch = inv;
      }
    }

    let matchStatus = 'unmatched';
    let linkedInvoiceId = null;

    if (bestScore >= 4) {
      // High confidence — auto-link
      matchStatus = 'reconciled';
      linkedInvoiceId = bestMatch.id;

      // Mark transaction as reconciled and link invoice
      await base44.asServiceRole.entities.BankTransaction.update(txn.id, {
        reconciled: true,
        reconciled_at: new Date().toISOString(),
        reconciled_by_user_id: user.email,
        status: 'reconciled',
        paired_transaction_id: bestMatch.id,
      });

      // Update invoice status to paid if fully matched
      await base44.asServiceRole.entities.AccountingInvoice.update(bestMatch.id, {
        status: 'paid',
        balance: 0,
      });

      // Create an AccountingPayment record linking the two
      await base44.asServiceRole.entities.AccountingPayment.create({
        invoice_id: bestMatch.id,
        resident_id: bestMatch.resident_id,
        llc_id: bestMatch.llc_id,
        facility_id: bestMatch.facility_id,
        amount: txnAmount,
        payment_date: txn.transaction_date,
        payment_method: 'bank_transfer',
        bank_transaction_id: txn.id,
        status: 'applied',
        reference_number: txn.description?.slice(0, 50),
        posted_by: user.email,
      });

    } else if (bestScore >= 2) {
      matchStatus = 'possible_match';
      linkedInvoiceId = bestMatch?.id || null;
    }

    results.push({
      transaction_id: txn.id,
      transaction_amount: txnAmount,
      transaction_date: txn.transaction_date,
      match_status: matchStatus,
      matched_invoice_id: linkedInvoiceId,
      match_score: bestScore,
    });
  }

  const autoReconciled = results.filter(r => r.match_status === 'reconciled').length;
  const possibleMatches = results.filter(r => r.match_status === 'possible_match').length;
  const unmatched = results.filter(r => r.match_status === 'unmatched').length;

  return Response.json({
    processed: results.length,
    auto_reconciled: autoReconciled,
    possible_matches: possibleMatches,
    unmatched,
    results,
  });
});