/**
 * auditInvoicePaymentInstructions
 * Shows what billing/payment info is actually stored on invoices
 */
import { createClientFromRequest } from 'npm:@base44/sdk@0.8.25';

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me();

    if (!user || user.role !== 'admin') {
      return Response.json({ error: 'Admin access required' }, { status: 403 });
    }

    const allInvoices = await base44.asServiceRole.entities.AccountingInvoice.list();
    
    // Show a few invoices with all their fields to see what billing data is stored
    const sampleInvoices = allInvoices.slice(0, 5).map(inv => ({
      invoice_id: inv.id,
      invoice_number: inv.number,
      facility_id: inv.facility_id,
      customer_id: inv.customer_id,
      payer_alias_id: inv.payer_alias_id,
      total: inv.total,
      delivery_email: inv.delivery_email,
      notes: inv.notes,
      // All fields from invoice
      llc_id: inv.llc_id,
      resident_id: inv.resident_id,
      billing_profile_id: inv.billing_profile_id,
      revenue_period_id: inv.revenue_period_id,
      date: inv.date,
      due_date: inv.due_date,
      billing_start_date: inv.billing_start_date,
      period_start: inv.period_start,
      period_end: inv.period_end,
      status: inv.status,
      invoice_type: inv.invoice_type,
      pdf_url: inv.pdf_url ? 'yes' : 'no',
    }));

    return Response.json({
      total_invoices: allInvoices.length,
      sample_invoices: sampleInvoices,
      notes: "Looking for where 'make checks payable to' info is stored",
    });

  } catch (error) {
    console.error('[auditInvoicePaymentInstructions] ERROR:', error.message);
    return Response.json({ error: error.message }, { status: 500 });
  }
});