/**
 * cancelInvoiceSend
 * Cancels a scheduled invoice delivery by reverting status to not_sent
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

    // Only allow cancelling queued invoices
    if (invoice.delivery_status !== 'queued') {
      return Response.json({
        success: false,
        error: `Cannot cancel invoice with status: ${invoice.delivery_status}`,
        invoice_id,
      }, { status: 400 });
    }

    // Revert to not_sent and clear scheduled time
    await base44.asServiceRole.entities.AccountingInvoice.update(invoice_id, {
      delivery_status: 'not_sent',
      scheduled_send_at: null,
    });

    return Response.json({
      success: true,
      invoice_id,
      delivery_status: 'not_sent',
    });
  } catch (error) {
    return Response.json({ error: error.message }, { status: 500 });
  }
});