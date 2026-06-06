/**
 * migrateBillingCredits
 * 
 * Scans all AccountingInvoice records and reports/applies normalization changes.
 * Pass { apply_write_off_fix: true } in the request body to actually write changes.
 * Default is dry-run (no writes).
 *
 * Changes detected:
 * 1. credit_memo invoices with credit_reason=bad_debt_write_off → should be invoice_type=write_off
 * 2. credit_memo invoices with applied_to_invoice_id=null that appear to have reduced an invoice balance
 *    (heuristic: invoice.credits_applied > 0 but no linked credit memo) → flag for review
 * 3. invoices where credits_applied or write_offs_applied are 0 but linked credit/write-off docs exist
 *
 * Returns a dry-run report JSON.
 */
import { createClientFromRequest } from 'npm:@base44/sdk@0.8.23';

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me();
    if (user?.role !== 'admin') {
      return Response.json({ error: 'Admin only' }, { status: 403 });
    }

    // Fetch all invoices (up to 2000)
    const invoices = await base44.asServiceRole.entities.AccountingInvoice.list('-date', 2000);

    const body = await req.json().catch(() => ({}));
    const applyWriteOffFix = body.apply_write_off_fix === true;

    const report = {
      dry_run: !applyWriteOffFix,
      apply_write_off_fix: applyWriteOffFix,
      generated_at: new Date().toISOString(),
      changes: [],
      applied: [],
      summary: {
        write_off_type_mismatches: 0,
        unapplied_credit_memos: 0,
        credits_applied_zero_but_has_linked: 0,
        write_offs_applied_zero_but_has_linked: 0,
      }
    };

    // Build lookup maps
    const invoiceMap = Object.fromEntries(invoices.map(i => [i.id, i]));

    // Index credit memos and write-offs by applied_to_invoice_id
    const creditsByInvoice = {}; // invoice_id → [credit_memo docs]
    const writeOffsByInvoice = {}; // invoice_id → [write_off docs]

    for (const inv of invoices) {
      const isWriteOff = inv.invoice_type === 'write_off' || inv.status === 'write_off';
      const isCreditMemo = !isWriteOff && (inv.invoice_type === 'credit_memo' || inv.status === 'credit_memo');

      if (isCreditMemo && inv.applied_to_invoice_id) {
        if (!creditsByInvoice[inv.applied_to_invoice_id]) creditsByInvoice[inv.applied_to_invoice_id] = [];
        creditsByInvoice[inv.applied_to_invoice_id].push(inv);
      }

      if (isWriteOff && inv.applied_to_invoice_id) {
        if (!writeOffsByInvoice[inv.applied_to_invoice_id]) writeOffsByInvoice[inv.applied_to_invoice_id] = [];
        writeOffsByInvoice[inv.applied_to_invoice_id].push(inv);
      }
    }

    for (const inv of invoices) {
      const isWriteOff = inv.invoice_type === 'write_off' || inv.status === 'write_off';
      const isCreditMemo = !isWriteOff && (inv.invoice_type === 'credit_memo' || inv.status === 'credit_memo');

      // ISSUE 1: credit_memo doc with bad_debt_write_off reason should be write_off type
      if (isCreditMemo && inv.credit_reason === 'bad_debt_write_off') {
        report.changes.push({
          issue: 'write_off_type_mismatch',
          invoice_id: inv.id,
          invoice_number: inv.number || '(no number)',
          resident_id: inv.resident_id,
          current_invoice_type: inv.invoice_type,
          current_status: inv.status,
          proposed_invoice_type: 'write_off',
          proposed_status: 'write_off',
          amount: inv.total,
          notes: 'credit_memo with bad_debt_write_off reason should be invoice_type=write_off',
        });
        report.summary.write_off_type_mismatches++;

        if (applyWriteOffFix) {
          await base44.asServiceRole.entities.AccountingInvoice.update(inv.id, {
            invoice_type: 'write_off',
            status: 'write_off',
          });
          report.applied.push({ invoice_id: inv.id, invoice_number: inv.number, fix: 'write_off_type_normalized' });
        }
      }

      // ISSUE 2: credit_memo doc with no applied_to_invoice_id (unapplied orphans)
      if (isCreditMemo && !inv.applied_to_invoice_id) {
        report.changes.push({
          issue: 'unapplied_credit_memo',
          invoice_id: inv.id,
          invoice_number: inv.number || '(no number)',
          resident_id: inv.resident_id,
          amount: inv.total,
          credit_reason: inv.credit_reason,
          notes: 'Credit memo has no applied_to_invoice_id — unapplied or legacy. Review manually to determine if it should be linked.',
        });
        report.summary.unapplied_credit_memos++;
      }

      // ISSUE 3: Standard invoice where credits_applied=0 but linked credit memos exist
      const standardTypes = ['standard', 'manual_charge', 'late_fee'];
      if (standardTypes.includes(inv.invoice_type) && inv.status !== 'void') {
        const linkedCredits = creditsByInvoice[inv.id] || [];
        const linkedWriteOffs = writeOffsByInvoice[inv.id] || [];

        const totalLinkedCredits = linkedCredits.reduce((s, c) => s + Math.abs(c.total || 0), 0);
        const totalLinkedWriteOffs = linkedWriteOffs.reduce((s, c) => s + Math.abs(c.total || 0), 0);

        if (totalLinkedCredits > 0 && (inv.credits_applied || 0) < totalLinkedCredits) {
          report.changes.push({
            issue: 'credits_applied_underreported',
            invoice_id: inv.id,
            invoice_number: inv.number || '(no number)',
            resident_id: inv.resident_id,
            current_credits_applied: inv.credits_applied || 0,
            expected_credits_applied: totalLinkedCredits,
            linked_credit_memo_ids: linkedCredits.map(c => c.id),
            notes: 'credits_applied field is lower than sum of linked credit memos — would be updated to match.',
          });
          report.summary.credits_applied_zero_but_has_linked++;
        }

        if (totalLinkedWriteOffs > 0 && (inv.write_offs_applied || 0) < totalLinkedWriteOffs) {
          report.changes.push({
            issue: 'write_offs_applied_underreported',
            invoice_id: inv.id,
            invoice_number: inv.number || '(no number)',
            resident_id: inv.resident_id,
            current_write_offs_applied: inv.write_offs_applied || 0,
            expected_write_offs_applied: totalLinkedWriteOffs,
            linked_write_off_ids: linkedWriteOffs.map(c => c.id),
            notes: 'write_offs_applied field is lower than sum of linked write-offs — would be updated to match.',
          });
          report.summary.write_offs_applied_zero_but_has_linked++;
        }
      }
    }

    return Response.json(report);

  } catch (error) {
    console.error('[migrateBillingCredits]', error.message);
    return Response.json({ error: error.message }, { status: 500 });
  }
});