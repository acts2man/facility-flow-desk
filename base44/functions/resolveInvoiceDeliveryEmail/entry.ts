import { createClientFromRequest } from 'npm:@base44/sdk@0.8.25';

/**
 * Resolves the correct email for invoice delivery using the unified priority chain:
 * 
 * 1. billing_contact.email (PRIMARY — who actually receives invoices)
 * 2. billing_profile.payer_email (explicit payer system override)
 * 3. payer_alias.invoice_email
 * 4. customer.contact_email (final fallback)
 * 
 * Returns: { email, source, warning }
 */
Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const body = await req.json();
    const { billing_profile_id, resident_id } = body;

    if (!billing_profile_id) {
      return Response.json({ error: 'Missing billing_profile_id' }, { status: 400 });
    }

    // Fetch billing profile
    const profiles = await base44.asServiceRole.entities.BillingProfile.filter({ id: billing_profile_id });
    if (!profiles || profiles.length === 0) {
      return Response.json({ error: `BillingProfile not found: ${billing_profile_id}` }, { status: 404 });
    }
    const profile = profiles[0];

    let email = null;
    let source = null;
    let warning = null;

    // 1. billing_contact.email (PRIMARY)
    if (profile.billing_contact_id) {
      const contacts = await base44.asServiceRole.entities.BillingContact.filter({ id: profile.billing_contact_id });
      if (contacts && contacts.length > 0 && contacts[0].email) {
        email = contacts[0].email;
        source = `billing_contact.email (${contacts[0].name})`;
        return Response.json({ email, source });
      }
    }

    // Fallback: manual billing_contact_email
    if (profile.billing_contact_email) {
      email = profile.billing_contact_email;
      source = 'billing_contact_email (manual)';
      return Response.json({ email, source });
    }

    // 2. billing_profile.payer_email (explicit override)
    if (profile.payer_email) {
      email = profile.payer_email;
      source = 'billing_profile.payer_email (explicit)';
      return Response.json({ email, source });
    }

    // 3. payer_alias.invoice_email
    if (profile.payer_alias_id) {
      const aliases = await base44.asServiceRole.entities.PayerAlias.filter({ id: profile.payer_alias_id });
      if (aliases && aliases.length > 0) {
        const alias = aliases[0];
        if (alias.invoice_email) {
          email = alias.invoice_email;
          source = `payer_alias.invoice_email (${alias.alias})`;
          return Response.json({ email, source });
        }
        if (alias.default_invoice_email) {
          email = alias.default_invoice_email;
          source = `payer_alias.default_invoice_email (${alias.alias})`;
          return Response.json({ email, source });
        }
      }
    }

    // 4. customer.contact_email (final fallback)
    if (profile.payer_alias_id) {
      const aliases = await base44.asServiceRole.entities.PayerAlias.filter({ id: profile.payer_alias_id });
      if (aliases && aliases.length > 0) {
        const alias = aliases[0];
        const customers = await base44.asServiceRole.entities.AccountingCustomer.list();
        const customer = (customers || []).find(c => 
          c.canonical_key?.toLowerCase() === alias.canonical?.toLowerCase()
        );
        if (customer && customer.contact_email) {
          email = customer.contact_email;
          source = `customer.contact_email (${customer.name})`;
          warning = 'Using customer fallback email — configure billing_contact or payer_email for primary contact';
          return Response.json({ email, source, warning });
        }
      }
    }

    // No email found
    return Response.json({
      email: null,
      source: null,
      warning: 'No invoice delivery email configured for this billing profile. Cannot send invoice.',
    });

  } catch (error) {
    console.error(`[ResolveInvoiceDeliveryEmail] Error: ${error.message}`);
    return Response.json({ error: error.message }, { status: 500 });
  }
});