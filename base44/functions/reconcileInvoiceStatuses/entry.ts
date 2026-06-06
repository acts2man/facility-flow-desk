/**
 * reconcileInvoiceStatuses
 * Admin-only function that fixes existing invoices with incorrect status.
 *
 * Rules applied:
 *   - balance = 0, last touched by bad_debt_write_off credit memo → write_off
 *   - balance = 0, not a credit memo itself, not void → paid
 *   - balance < 0 → paid (overpayment)
 *   - balance > 0, status = paid → open (incorrectly marked paid)
 *   - credit_memo invoice_type → status = credit_memo (always)
 */
import { createClientFromRequest } from 'npm:@base44/sdk@0.8.23';

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me();
    if (user?.role !== 'admin') {
      return Response.json({ error: 'Forbidden: Admin only' }, { status: 403 });
    }

    // Load all invoices (not credit_memo type — those are already correct)
    const invoices = await base44.asServiceRole.entities.AccountingInvoice.list('-date', 2000);

    // Build a set of invoice IDs that have a bad_debt_write_off credit memo against them
    // Credit memos have notes like "Credit memo for invoice #LLC001-INV-2026-0002"
    const badDebtMemos = invoices.filter(
      i => i.invoice_type === 'credit_memo' && i.credit_reason === 'bad_debt_write_off'
    );

    // Map: original invoice number → true (has write-off memo)
    const writeOffInvoiceNumbers = new Set();
    for (const memo of badDebtMemos) {
      const match = memo.notes?.match(/#([A-Z0-9-]+)/);
      if (match) writeOffInvoiceNumbers.add(match[1]);
    }

    const fixes = [];
    const skipped = [];

    for (const inv of invoices) {
      // Never touch credit memos, voids, or drafts
      if (inv.invoice_type === 'credit_memo' || inv.status === 'void' || inv.status === 'draft') {
        skipped.push({ id: inv.id, number: inv.number, reason: 'skipped (credit_memo/void/draft)' });
        continue;
      }

      const balance = inv.balance ?? 0;
      let correctStatus = inv.status;

      if (balance <= 0) {
        // Zero or negative balance — should NOT be open/overdue
        if (writeOffInvoiceNumbers.has(inv.number)) {
          correctStatus = 'write_off';
        } else {
          correctStatus = 'paid';
        }
      } else if (balance > 0 && (inv.status === 'paid' || inv.status === 'write_off')) {
        // Has a balance but marked paid/write_off — revert to open
        correctStatus = 'open';
      }

      if (correctStatus !== inv.status) {
        await base44.asServiceRole.entities.AccountingInvoice.update(inv.id, {
          status: correctStatus,
          last_edited_by_email: user.email,
          last_edited_at: new Date().toISOString(),
        });
        fixes.push({ id: inv.id, number: inv.number, from: inv.status, to: correctStatus, balance });
      }
    }

    return Response.json({
      success: true,
      fixed: fixes.length,
      skipped: skipped.length,
      fixes,
    });
  } catch (error) {
    return Response.json({ error: error.message }, { status: 500 });
  }
});