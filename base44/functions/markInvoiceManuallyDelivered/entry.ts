/**
 * markInvoiceManuallyDelivered
 *
 * Marks a manual_delivery_required invoice as delivered out-of-band — used
 * when an operator has handed the invoice to the resident in person, mailed
 * a paper copy, or otherwise delivered it without going through the email
 * send path. No email is sent.
 *
 * Mirrors the structure of markInvoiceUploaded but is intentionally a
 * separate function so the two flows can evolve independently (portal
 * upload vs in-person delivery).
 *
 * Note on enum value: the existing AccountingInvoice.delivery_status enum
 * uses the value `manual_delivered` (already present at
 * base44/entities/AccountingInvoice.jsonc:152). This function writes that
 * value rather than introducing a near-duplicate `manually_delivered`.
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

    const invoices = await base44.asServiceRole.entities.AccountingInvoice.filter({ id: invoice_id });
    if (!invoices || invoices.length === 0) {
      return Response.json({ error: `Invoice not found: ${invoice_id}` }, { status: 404 });
    }

    const invoice = invoices[0];

    if (invoice.delivery_status !== 'manual_delivery_required') {
      return Response.json({
        success: false,
        error: `Invoice must be in manual_delivery_required status, not ${invoice.delivery_status}`,
        invoice_id,
      }, { status: 400 });
    }

    await base44.asServiceRole.entities.AccountingInvoice.update(invoice_id, {
      delivery_status: 'manual_delivered',
    });

    if (invoice.resident_id) {
      try {
        await base44.asServiceRole.entities.BillingAuditLog.create({
          resident_id: invoice.resident_id,
          entity_type: 'Invoice',
          entity_id: invoice_id,
          action: 'status_change',
          field_changes: JSON.stringify({
            delivery_status: { from: 'manual_delivery_required', to: 'manual_delivered' },
          }),
          performed_by: user.email || 'unknown',
          performed_at: new Date().toISOString(),
          notes: `Invoice ${invoice.number || invoice_id} marked as manually delivered (in-person / paper / out-of-band)`,
        });
      } catch (auditErr) {
        console.warn(`[markInvoiceManuallyDelivered] BillingAuditLog write failed: ${auditErr.message}`);
      }
    }

    return Response.json({
      success: true,
      invoice_id,
      delivery_status: 'manual_delivered',
    });
  } catch (error) {
    return Response.json({ error: error.message }, { status: 500 });
  }
});
