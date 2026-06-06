import { createClientFromRequest } from 'npm:@base44/sdk@0.8.25';

/**
 * Collections report grouped by billing contact.
 * 
 * Returns all outstanding balances aggregated by:
 * - billing_contact_name
 * - billing_contact_type
 * 
 * Includes:
 * - Total residents per contact
 * - Total outstanding balance
 * - Contact email for bulk outreach
 */
Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);

    const [invoices, billingProfiles, billingContacts] = await Promise.all([
      base44.asServiceRole.entities.AccountingInvoice.list(),
      base44.asServiceRole.entities.BillingProfile.list(),
      base44.asServiceRole.entities.BillingContact.list(),
    ]);

    // Build contact map
    const contactMap = new Map(
      (billingContacts || []).map(c => [c.id, c])
    );

    // Build profile map for quick lookups
    const profileMap = new Map(
      (billingProfiles || []).map(p => [p.id, p])
    );

    // Group invoices by billing contact
    const groupedByContact = new Map();

    for (const invoice of invoices || []) {
      // Skip paid/void/credited invoices
      if (invoice.status === 'paid' || invoice.status === 'void' || invoice.status === 'credit_memo') {
        continue;
      }

      const profile = profileMap.get(invoice.billing_profile_id);
      if (!profile) continue;

      // Resolve contact
      let contactName = null;
      let contactType = null;
      let contactEmail = null;

      if (profile.billing_contact_id) {
        const contact = contactMap.get(profile.billing_contact_id);
        if (contact) {
          contactName = contact.name;
          contactType = contact.type;
          contactEmail = contact.email;
        }
      } else if (profile.billing_contact_name) {
        contactName = profile.billing_contact_name;
        contactEmail = profile.billing_contact_email;
      }

      if (!contactName) {
        contactName = 'Unassigned';
        contactType = 'other';
      }

      const key = `${contactName}|${contactType}`;
      if (!groupedByContact.has(key)) {
        groupedByContact.set(key, {
          contact_name: contactName,
          contact_type: contactType,
          contact_email: contactEmail,
          residents: new Set(),
          invoices: [],
          total_outstanding: 0,
        });
      }

      const group = groupedByContact.get(key);
      group.residents.add(invoice.resident_id);
      group.invoices.push(invoice.id);
      group.total_outstanding += invoice.balance || 0;
    }

    // Convert to sorted array
    const report = Array.from(groupedByContact.values())
      .map(g => ({
        contact_name: g.contact_name,
        contact_type: g.contact_type,
        contact_email: g.contact_email,
        resident_count: g.residents.size,
        invoice_count: g.invoices.length,
        total_outstanding: parseFloat(g.total_outstanding.toFixed(2)),
      }))
      .sort((a, b) => b.total_outstanding - a.total_outstanding);

    return Response.json({
      summary: {
        total_contacts: report.length,
        total_residents_in_outstanding: new Set(
          (billingProfiles || [])
            .filter(p => {
              const inv = (invoices || []).find(i => 
                i.billing_profile_id === p.id && 
                (i.status === 'open' || i.status === 'overdue') &&
                (i.balance || 0) > 0
              );
              return !!inv;
            })
            .map(p => p.resident_id)
        ).size,
        total_outstanding: report.reduce((s, g) => s + g.total_outstanding, 0),
      },
      groups: report,
    });

  } catch (error) {
    console.error(`[GetCollectionsByContact] Error: ${error.message}`);
    return Response.json({ error: error.message }, { status: 500 });
  }
});