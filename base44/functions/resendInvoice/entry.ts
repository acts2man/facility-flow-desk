/**
 * resendInvoice
 * Schedules or immediately sends an invoice by updating delivery status
 * 
 * If sendNow=true, invokes processInvoiceDelivery immediately
 * If sendNow=false, sets scheduled_send_at to 15 min from now
 */
import { createClientFromRequest } from 'npm:@base44/sdk@0.8.23';

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me();
    
    if (!user) {
      return Response.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const { invoice_id, sendNow } = await req.json();
    if (!invoice_id) {
      return Response.json({ error: 'Missing invoice_id' }, { status: 400 });
    }

    // Fetch the invoice
    const invoices = await base44.asServiceRole.entities.AccountingInvoice.filter({ id: invoice_id });
    if (!invoices || invoices.length === 0) {
      return Response.json({ error: `Invoice not found: ${invoice_id}` }, { status: 404 });
    }

    const invoice = invoices[0];

    // Resolve delivery email: full priority chain
    // invoice.delivery_email → billing_contact.email → profile.payer_email → alias.invoice_email → customer.contact_email
    let deliveryEmail = invoice.delivery_email || null;

    if (!deliveryEmail && invoice.billing_profile_id) {
      const profiles = await base44.asServiceRole.entities.BillingProfile.filter({ id: invoice.billing_profile_id });
      const profile = profiles?.[0];

      if (profile) {
        // Check billing contact email
        if (!deliveryEmail && profile.billing_contact_email) {
          deliveryEmail = profile.billing_contact_email;
        }
        // Check payer email
        if (!deliveryEmail && profile.payer_email) {
          deliveryEmail = profile.payer_email;
        }
        // Check payer alias invoice email
        if (!deliveryEmail && profile.payer_alias_id) {
          const aliases = await base44.asServiceRole.entities.PayerAlias.filter({ id: profile.payer_alias_id });
          const alias = aliases?.[0];
          if (alias?.invoice_email) deliveryEmail = alias.invoice_email;
          else if (alias?.default_invoice_email) deliveryEmail = alias.default_invoice_email;

          // Check accounting customer contact email
          if (!deliveryEmail && alias?.canonical) {
            const customers = await base44.asServiceRole.entities.AccountingCustomer.list();
            const customer = customers.find(c => c.canonical_key === alias.canonical);
            if (customer?.contact_email) deliveryEmail = customer.contact_email;
          }
        }
      }
    }

    // Validate delivery prerequisites — must have an email to send
    if (!deliveryEmail) {
      return Response.json({
        success: false,
        error: 'MISSING_DELIVERY_EMAIL: No delivery email found. Ensure the billing profile has billing_contact_email, payer_email, or the payer alias has invoice_email configured.',
        details: {
          invoice_id,
          billing_profile_id: invoice.billing_profile_id,
          reason: 'Email resolution failed at all fallback levels',
        },
      }, { status: 400 });
    }

    if (sendNow) {
      // Trigger immediate delivery
      const processRes = await base44.functions.invoke('processInvoiceDelivery', {
        invoice_id,
        delivery_email: deliveryEmail,
      });

      // Audit: invoice resent
      if (processRes?.data?.success) {
        await base44.asServiceRole.entities.BillingAuditLog.create({
          resident_id: invoice.resident_id || null,
          entity_type: 'Invoice',
          entity_id: invoice_id,
          action: 'resent',
          field_changes: JSON.stringify({
            delivery_email: deliveryEmail,
            invoice_number: invoice.number,
            sent_at: new Date().toISOString(),
          }),
          performed_by: user.email || 'system',
          performed_at: new Date().toISOString(),
          notes: `Invoice ${invoice.number} resent to ${deliveryEmail} by ${user.email}`,
        }).catch(() => {});
      }

      return Response.json(processRes.data);
    } else {
      // Schedule delivery for 15 minutes from now
      const scheduledTime = new Date(Date.now() + 15 * 60 * 1000).toISOString();
      await base44.asServiceRole.entities.AccountingInvoice.update(invoice_id, {
        delivery_status: 'queued',
        scheduled_send_at: scheduledTime,
        delivery_email: deliveryEmail,
      });

      // Audit: invoice queued for resend
      await base44.asServiceRole.entities.BillingAuditLog.create({
        resident_id: invoice.resident_id || null,
        entity_type: 'Invoice',
        entity_id: invoice_id,
        action: 'resent',
        field_changes: JSON.stringify({
          delivery_email: deliveryEmail,
          invoice_number: invoice.number,
          scheduled_send_at: scheduledTime,
        }),
        performed_by: user.email || 'system',
        performed_at: new Date().toISOString(),
        notes: `Invoice ${invoice.number} queued for resend to ${deliveryEmail} by ${user.email}`,
      }).catch(() => {});

      return Response.json({
        success: true,
        invoice_id,
        delivery_status: 'queued',
        scheduled_send_at: scheduledTime,
      });
    }
  } catch (error) {
    return Response.json({ error: error.message }, { status: 500 });
  }
});