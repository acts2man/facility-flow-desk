/**
 * auditFacilityBillingEntityConnections
 * 
 * Checks all facilities and their billing entity configurations.
 * Returns a list of:
 * - Facilities WITH billing entities configured
 * - Facilities MISSING billing entities
 */
import { createClientFromRequest } from 'npm:@base44/sdk@0.8.25';

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me();

    if (!user || user.role !== 'admin') {
      return Response.json({ error: 'Admin access required' }, { status: 403 });
    }

    console.log('[auditFacilityBillingEntityConnections] Starting audit...');

    // Load all facilities and billing entities
    const [allFacilities, allBillingEntities] = await Promise.all([
      base44.asServiceRole.entities.Facility.list(),
      base44.asServiceRole.entities.BillingEntity.list(),
    ]);

    const billingEntityMap = Object.fromEntries(
      allBillingEntities.map(be => [be.id, be])
    );

    const configured = [];
    const missing = [];

    for (const facility of allFacilities) {
      const hasId = !!facility.billing_entity_id;
      const entity = hasId ? billingEntityMap[facility.billing_entity_id] : null;

      const record = {
        facility_id: facility.id,
        facility_name: facility.name,
        llc_id: facility.llc_id,
        billing_entity_id: facility.billing_entity_id || null,
        billing_entity_name: entity?.display_name || entity?.name || null,
      };

      if (hasId && entity) {
        configured.push(record);
      } else {
        missing.push(record);
      }
    }

    console.log(`[auditFacilityBillingEntityConnections] Audit complete — ${configured.length} configured, ${missing.length} missing`);

    return Response.json({
      audit_status: 'complete',
      timestamp: new Date().toISOString(),
      total_facilities: allFacilities.length,
      configured_count: configured.length,
      missing_count: missing.length,
      configured: configured.sort((a, b) => a.facility_name.localeCompare(b.facility_name)),
      missing: missing.sort((a, b) => a.facility_name.localeCompare(b.facility_name)),
    });

  } catch (error) {
    console.error('[auditFacilityBillingEntityConnections] ERROR:', error.message);
    return Response.json({ error: error.message }, { status: 500 });
  }
});