/**
 * postBankTransactionToGL
 *
 * Posts a coded/approved BankTransaction to the General Ledger.
 * Supports multi-line allocations: iterates ALL TransactionAllocation records
 * and creates one GeneralLedgerTransaction per allocation line.
 *
 * Validation:
 *   - All allocations must sum to the BankTransaction total amount (within $0.01 tolerance)
 *   - At least one allocation must have a gl_code
 *   - Transaction must be status "coded" or "approved"
 *   - Idempotent: skips if already posted (posted_to_gl = true)
 *
 * Payload:
 *   bank_transaction_id  string  — BankTransaction ID to post
 *
 * Returns:
 *   { success: true, gl_transaction_ids: string[], lines_posted: number }
 */
import { createClientFromRequest } from 'npm:@base44/sdk@0.8.25';

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me();

    if (!user) {
      return Response.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const { bank_transaction_id } = await req.json();

    if (!bank_transaction_id) {
      return Response.json({ error: 'bank_transaction_id required' }, { status: 400 });
    }

    // Fetch the BankTransaction
    const allTxns = await base44.entities.BankTransaction.list();
    const bankTxn = allTxns.find(t => t.id === bank_transaction_id);

    if (!bankTxn) {
      return Response.json({ error: 'BankTransaction not found' }, { status: 404 });
    }

    // Idempotency check
    if (bankTxn.posted_to_gl || bankTxn.gl_transaction_id) {
      return Response.json({
        success: true,
        message: 'Already posted to GL',
        gl_transaction_id: bankTxn.gl_transaction_id,
      });
    }

    // Status guard
    if (bankTxn.status !== 'coded' && bankTxn.status !== 'approved') {
      return Response.json({
        success: false,
        message: `BankTransaction status is '${bankTxn.status}', expected 'coded' or 'approved'`,
      }, { status: 400 });
    }

    // Fetch all TransactionAllocations for this transaction
    const allAllocations = await base44.entities.TransactionAllocation.list();
    const allocations = allAllocations.filter(a => a.bank_transaction_id === bank_transaction_id);

    if (!allocations.length) {
      return Response.json({
        error: 'No TransactionAllocation records found for this transaction. Code the transaction first.',
      }, { status: 400 });
    }

    // Validate: every allocation must have a gl_code
    const missingCode = allocations.filter(a => !a.gl_code);
    if (missingCode.length > 0) {
      return Response.json({
        error: `${missingCode.length} allocation line(s) are missing a GL code. All lines must have a GL code before posting.`,
        missing_gl_code_allocations: missingCode.map(a => ({ id: a.id, amount: a.amount, facility_id: a.facility_id })),
      }, { status: 400 });
    }

    // Validate: allocation lines must sum to the transaction amount (within $0.01)
    const allocationTotal = allocations.reduce((sum, a) => sum + (a.amount || 0), 0);
    const txnAmount = Math.abs(bankTxn.amount || 0);
    const delta = Math.abs(allocationTotal - txnAmount);

    if (delta > 0.01) {
      return Response.json({
        error: `Allocation mismatch: allocation lines sum to $${allocationTotal.toFixed(2)} but transaction amount is $${txnAmount.toFixed(2)} (difference: $${delta.toFixed(2)}). Correct the allocation split before posting.`,
        allocation_total: allocationTotal,
        transaction_amount: txnAmount,
        delta,
        allocation_count: allocations.length,
      }, { status: 400 });
    }

    // Determine transaction type from amount sign
    const txnType = bankTxn.amount >= 0 ? 'income' : 'expense';

    // Post one GL line per allocation
    const glTransactionIds = [];
    const glResults = [];

    for (const alloc of allocations) {
      const facility_id = alloc.facility_id || bankTxn.facility_id || null;
      const lineDesc = allocations.length > 1
        ? `${bankTxn.vendor_name || 'Transaction'} [Line ${glResults.length + 1}/${allocations.length}] - From BankTransaction ${bank_transaction_id}`
        : `${bankTxn.vendor_name || 'Transaction'} - From BankTransaction ${bank_transaction_id}`;

      const glTxn = await base44.entities.GeneralLedgerTransaction.create({
        llc_id: bankTxn.llc_id,
        facility_id,
        transaction_date: bankTxn.transaction_date,
        amount: alloc.amount,
        gl_code: alloc.gl_code,
        description: lineDesc,
        type: txnType,
        payment_method: bankTxn.payment_method || 'unknown',
        receipt_attached: !!bankTxn.receipt_url,
        bank_account_id: bankTxn.bank_account_id,
        reference_number: bank_transaction_id,
        notes: alloc.notes || bankTxn.notes || '',
        reconciled: false,
      });

      glTransactionIds.push(glTxn.id);
      glResults.push({
        gl_transaction_id: glTxn.id,
        gl_code: alloc.gl_code,
        facility_id,
        amount: alloc.amount,
      });

      console.log(`[postBankTransactionToGL] Posted GL line ${glResults.length}/${allocations.length}: gl_code=${alloc.gl_code}, amount=$${alloc.amount}, facility=${facility_id || 'none'}`);
    }

    // Update BankTransaction — store first GL id for backward-compat, mark posted
    await base44.entities.BankTransaction.update(bank_transaction_id, {
      gl_transaction_id: glTransactionIds[0],
      posted_to_gl: true,
      posted_at: new Date().toISOString(),
    });

    console.log(`[postBankTransactionToGL] ✓ Posted ${glTransactionIds.length} GL line(s) for BankTransaction ${bank_transaction_id} (total: $${allocationTotal.toFixed(2)})`);

    return Response.json({
      success: true,
      message: `BankTransaction posted to GL (${glTransactionIds.length} line${glTransactionIds.length !== 1 ? 's' : ''})`,
      bank_transaction_id,
      lines_posted: glTransactionIds.length,
      gl_transaction_ids: glTransactionIds,
      gl_lines: glResults,
      total_posted: allocationTotal,
    });

  } catch (error) {
    console.error('[postBankTransactionToGL] ERROR:', error.message);
    return Response.json({ error: error.message }, { status: 500 });
  }
});