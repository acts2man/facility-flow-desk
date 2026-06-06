/**
 * markInvoiceUploaded
 * Updates a portal_required invoice to portal_uploaded status
 */
import { createClientFromRequest } from 'npm:@base44/sdk@0.8.23';

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me();
    
    if (!user) {
      return Response.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const { invoice_id } = await req.json();
    if (!invoice_id) {
      return Response.json({ error: 'Missing invoice_id' }, { status: 400 });
    }

    // Fetch the invoice
    const invoices = await base44.asServiceRole.entities.AccountingInvoice.filter({ id: invoice_id });
    if (!invoices || invoices.length === 0) {
      return Response.json({ error: `Invoice not found: ${invoice_id}` }, { status: 404 });
    }

    const invoice = invoices[0];

    // Only allow marking portal_required invoices as uploaded
    if (invoice.delivery_status !== 'portal_required') {
      return Response.json({
        success: false,
        error: `Invoice must be in portal_required status, not ${invoice.delivery_status}`,
        invoice_id,
      }, { status: 400 });
    }

    // Update to portal_uploaded
    await base44.asServiceRole.entities.AccountingInvoice.update(invoice_id, {
      delivery_status: 'portal_uploaded',
    });

    return Response.json({
      success: true,
      invoice_id,
      delivery_status: 'portal_uploaded',
    });
  } catch (error) {
    return Response.json({ error: error.message }, { status: 500 });
  }
});