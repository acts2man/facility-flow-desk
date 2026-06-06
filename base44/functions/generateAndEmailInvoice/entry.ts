/**
 * generateAndEmailInvoice (UPDATED)
 * Legacy entry point for generating and immediately sending an invoice
 * 
 * NOW DELEGATES TO CANONICAL FLOW:
 * 1. Create invoice record
 * 2. Call generateInvoiceDocument
 * 3. Use processInvoiceDelivery for email send
 */
import { createClientFromRequest } from 'npm:@base44/sdk@0.8.23';

const TEST_EMAIL = 'troy@reputationguardians.net';

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me();
    if (!user) {
      return Response.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const body = await req.json();
    const { residentId, invoiceNumber, invoiceDate, dueDate, lineItems, facilityId, billingProfileId, testMode } = body;

    if (!residentId || !facilityId) {
      return Response.json({ error: 'Missing required fields: residentId and facilityId' }, { status: 400 });
    }

    // Fetch resident, facility, billing profile
    const [resident, facility, billingProfile] = await Promise.all([
      base44.asServiceRole.entities.Resident.filter({ id: residentId }).then(r => r[0]),
      base44.asServiceRole.entities.Facility.filter({ id: facilityId }).then(f => f[0]),
      billingProfileId
        ? base44.asServiceRole.entities.BillingProfile.filter({ id: billingProfileId }).then(bp => bp[0])
        : Promise.resolve(null),
    ]);

    if (!resident || !facility) {
      return Response.json({ error: 'Resident or facility not found' }, { status: 404 });
    }

    // ── Resolve recipient email ──────────────────────────────────────────────
    let recipientEmail = null;
    let emailSource = null;

    if (testMode) {
      recipientEmail = TEST_EMAIL;
      emailSource = 'test_mode';
    } else if (billingProfile?.payer_email) {
      recipientEmail = billingProfile.payer_email;
      emailSource = 'billing_profile';
    } else if (resident.responsible_party_email) {
      recipientEmail = resident.responsible_party_email;
      emailSource = 'responsible_party';
    }

    if (!recipientEmail && !testMode) {
      return Response.json({
        error: 'No recipient email found',
        details: 'The billing profile has no payer_email and the resident has no responsible_party_email.',
        missing_email: true,
        resident_name: `${resident.first_name} ${resident.last_name}`,
      }, { status: 422 });
    }

    // Calculate totals from line items
    let subtotal = 0;
    if (Array.isArray(lineItems)) {
      for (const item of lineItems) {
        subtotal += (item.quantity || 1) * (item.rate || 0);
      }
    }

    const total = subtotal;

    // Create invoice record
    const invoice = await base44.asServiceRole.entities.AccountingInvoice.create({
      llc_id: facility.llc_id || '',
      facility_id: facilityId,
      resident_id: residentId,
      billing_profile_id: billingProfileId || undefined,
      number: invoiceNumber,
      date: invoiceDate || new Date().toISOString().slice(0, 10),
      due_date: dueDate || null,
      subtotal,
      tax: 0,
      total,
      balance: total,
      status: 'draft',
      delivery_status: 'not_sent',
      delivery_email: recipientEmail,
      invoice_type: 'standard',
    });

    // Create line items
    if (Array.isArray(lineItems)) {
      for (const item of lineItems) {
        await base44.asServiceRole.entities.InvoiceLineItem.create({
          invoice_id: invoice.id,
          description: item.description,
          quantity: item.quantity || 1,
          unit_price: item.rate || 0,
        });
      }
    }

    // If testMode or not ready to send, just return invoice created
    if (testMode) {
      return Response.json({
        success: true,
        invoice_id: invoice.id,
        invoice_number: invoiceNumber,
        status: 'created_test_mode',
        total,
      });
    }

    // Send immediately using canonical flow (processInvoiceDelivery)
    const sendRes = await base44.functions.invoke('processInvoiceDelivery', {
      invoice_id: invoice.id,
      delivery_email: recipientEmail,
    });

    if (sendRes.data?.success) {
      return Response.json({
        success: true,
        invoice_id: invoice.id,
        invoice_number: invoiceNumber,
        status: 'sent',
        total,
        sentTo: recipientEmail,
      });
    } else {
      // Invoice created but send failed
      return Response.json({
        success: false,
        invoice_id: invoice.id,
        invoice_number: invoiceNumber,
        error: 'Invoice created but delivery failed',
        details: sendRes.data?.error || 'Unknown error',
      }, { status: 500 });
    }

  } catch (error) {
    console.error('Invoice generation error:', error);
    return Response.json({ error: error.message }, { status: 500 });
  }
});