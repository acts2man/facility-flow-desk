import { createClientFromRequest } from 'npm:@base44/sdk@0.8.25';

Deno.serve(async (req) => {
  const base44 = createClientFromRequest(req);
  const user = await base44.auth.me();
  if (!user || user.role !== 'admin') {
    return Response.json({ error: 'Forbidden' }, { status: 403 });
  }

  // ── 1. Load all Resident IDs ──────────────────────────────────────────────
  const residents = await base44.asServiceRole.entities.Resident.list('created_date', 2000);
  const residentIds = new Set(residents.map(r => r.id));

  // ── 2. Load all non-soft-deleted invoices ─────────────────────────────────
  const invoices = await base44.asServiceRole.entities.AccountingInvoice.filter(
    { is_soft_deleted: false }, 'created_date', 2000
  );

  // ── 3. Load all non-soft-deleted payments ────────────────────────────────
  const payments = await base44.asServiceRole.entities.AccountingPayment.filter(
    { is_soft_deleted: false }, 'created_date', 2000
  );

  // ── 4. Cross-reference invoices ───────────────────────────────────────────
  const orphanedInvoices = invoices
    .filter(inv => !inv.resident_id || !residentIds.has(inv.resident_id))
    .map(inv => ({
      id: inv.id,
      number: inv.number,
      resident_id: inv.resident_id || null,
      total: inv.total,
      balance: inv.balance,
      status: inv.status,
      invoice_type: inv.invoice_type,
      is_legacy_import: inv.is_legacy_import,
      is_imported: inv.is_imported,
      import_source: inv.import_source,
      notes: inv.notes,
      llc_id: inv.llc_id,
      created_date: inv.created_date,
    }));

  // ── 5. Cross-reference payments ───────────────────────────────────────────
  const orphanedPayments = payments
    .filter(pay => !pay.resident_id || !residentIds.has(pay.resident_id))
    .map(pay => ({
      id: pay.id,
      invoice_id: pay.invoice_id,
      resident_id: pay.resident_id || null,
      amount: pay.amount,
      payment_date: pay.payment_date,
      method: pay.method,
      reference_number: pay.reference_number,
      status: pay.status,
      llc_id: pay.llc_id,
      notes: pay.notes,
      created_date: pay.created_date,
    }));

  // ── 6. Totals ─────────────────────────────────────────────────────────────
  const totalOrphanInvoiceBalance = orphanedInvoices.reduce((sum, i) => sum + (i.balance || 0), 0);
  const totalOrphanPaymentAmount = orphanedPayments.reduce((sum, p) => sum + (p.amount || 0), 0);

  // ── 7. Check for specific invoice LLC0001-INV-2026-0006 ──────────────────
  const targetInvoice = invoices.find(inv =>
    inv.number === 'LLC0001-INV-2026-0006' ||
    (inv.llc_id === 'LLC-0001' && inv.number && inv.number.includes('0006'))
  );

  return Response.json({
    environment_check: 'Production (null)',
    resident_count: residents.length,
    total_invoices_scanned: invoices.length,
    total_payments_scanned: payments.length,
    orphaned_invoices: orphanedInvoices,
    orphaned_payments: orphanedPayments,
    totals: {
      orphaned_invoice_count: orphanedInvoices.length,
      orphaned_invoice_balance_sum: Math.round(totalOrphanInvoiceBalance * 100) / 100,
      orphaned_payment_count: orphanedPayments.length,
      orphaned_payment_amount_sum: Math.round(totalOrphanPaymentAmount * 100) / 100,
    },
    target_invoice_LLC0001_0006: targetInvoice ? {
      found: true,
      id: targetInvoice.id,
      number: targetInvoice.number,
      resident_id: targetInvoice.resident_id,
      total: targetInvoice.total,
      balance: targetInvoice.balance,
      status: targetInvoice.status,
      is_orphan: !targetInvoice.resident_id || !residentIds.has(targetInvoice.resident_id),
    } : { found: false, note: 'No invoice matching LLC0001-INV-2026-0006 or LLC-0001 + 0006 found' },
  });
});