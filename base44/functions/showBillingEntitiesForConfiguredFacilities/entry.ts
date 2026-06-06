/**
 * showBillingEntitiesForConfiguredFacilities
 * Shows the actual BillingEntity records for the 5 facilities that have billing_entity_id
 */
import { createClientFromRequest } from 'npm:@base44/sdk@0.8.25';

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me();

    if (!user || user.role !== 'admin') {
      return Response.json({ error: 'Admin access required' }, { status: 403 });
    }

    const [allFacilities, allBillingEntities] = await Promise.all([
      base44.asServiceRole.entities.Facility.list(),
      base44.asServiceRole.entities.BillingEntity.list(),
    ]);

    const beMap = Object.fromEntries(allBillingEntities.map(be => [be.id, be]));

    // Find facilities WITH billing_entity_id
    const withBE = allFacilities
      .filter(f => f.billing_entity_id)
      .map(f => ({
        facility_id: f.id,
        facility_name: f.name,
        billing_entity_id: f.billing_entity_id,
        billing_entity: beMap[f.billing_entity_id] ? {
          id: beMap[f.billing_entity_id].id,
          display_name: beMap[f.billing_entity_id].display_name,
          legal_name: beMap[f.billing_entity_id].legal_name,
        } : null,
      }));

    return Response.json({
      facilities_with_billing_entity_configured: withBE,
    });

  } catch (error) {
    console.error('[showBillingEntitiesForConfiguredFacilities] ERROR:', error.message);
    return Response.json({ error: error.message }, { status: 500 });
  }
});