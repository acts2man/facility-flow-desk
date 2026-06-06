/**
 * auditFacilitiesWithBillingEntity
 * Shows the 5 facilities that HAVE billing_entity_id and their invoices
 */
import { createClientFromRequest } from 'npm:@base44/sdk@0.8.25';

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me();

    if (!user || user.role !== 'admin') {
      return Response.json({ error: 'Admin access required' }, { status: 403 });
    }

    const [allFacilities, allBillingEntities, allInvoices] = await Promise.all([
      base44.asServiceRole.entities.Facility.list(),
      base44.asServiceRole.entities.BillingEntity.list(),
      base44.asServiceRole.entities.AccountingInvoice.list(),
    ]);

    const beMap = Object.fromEntries(allBillingEntities.map(be => [be.id, be]));

    // Find facilities WITH billing_entity_id
    const withBE = allFacilities
      .filter(f => f.billing_entity_id)
      .map(f => ({
        facility_id: f.id,
        facility_name: f.name,
        billing_entity_id: f.billing_entity_id,
        billing_entity_display_name: beMap[f.billing_entity_id]?.display_name,
        billing_entity_legal_name: beMap[f.billing_entity_id]?.legal_name,
      }));

    // Get invoices for these facilities and show what billing info is stored
    const invoicesForTheseFacilities = allInvoices
      .filter(inv => withBE.some(wbe => wbe.facility_id === inv.facility_id))
      .slice(0, 10)
      .map(inv => ({
        invoice_id: inv.id,
        invoice_number: inv.number,
        facility_id: inv.facility_id,
        customer_id: inv.customer_id,
        total: inv.total,
        delivery_email: inv.delivery_email,
        notes: inv.notes,
      }));

    return Response.json({
      facilities_with_billing_entity: withBE,
      total_with_be: withBE.length,
      sample_invoices_from_these_facilities: invoicesForTheseFacilities,
    });

  } catch (error) {
    console.error('[auditFacilitiesWithBillingEntity] ERROR:', error.message);
    return Response.json({ error: error.message }, { status: 500 });
  }
});