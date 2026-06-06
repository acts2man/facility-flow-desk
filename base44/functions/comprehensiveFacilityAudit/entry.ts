/**
 * comprehensiveFacilityAudit
 * 
 * Lists ALL facilities in the system with their full configuration:
 * - LLC connection
 * - Billing entity connection
 * - Active status
 * - Helps identify orphaned, test, or legacy facilities
 */
import { createClientFromRequest } from 'npm:@base44/sdk@0.8.25';

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me();

    if (!user || user.role !== 'admin') {
      return Response.json({ error: 'Admin access required' }, { status: 403 });
    }

    console.log('[comprehensiveFacilityAudit] Starting full facility audit...');

    // Load all data
    const [allFacilities, allLLCs, allBillingEntities] = await Promise.all([
      base44.asServiceRole.entities.Facility.list(),
      base44.asServiceRole.entities.LLC.list(),
      base44.asServiceRole.entities.BillingEntity.list(),
    ]);

    const llcMap = Object.fromEntries(allLLCs.map(l => [l.llc_id, l]));
    const beMap = Object.fromEntries(allBillingEntities.map(be => [be.id, be]));

    const fullyConfigured = [];
    const missingBE = [];
    const missingLLC = [];
    const completelyMissing = [];

    for (const facility of allFacilities) {
      const llc = facility.llc_id ? llcMap[facility.llc_id] : null;
      const be = facility.billing_entity_id ? beMap[facility.billing_entity_id] : null;

      const record = {
        facility_id: facility.id,
        facility_name: facility.name,
        status: facility.status,
        llc_id: facility.llc_id || null,
        llc_name: llc?.name || null,
        billing_entity_id: facility.billing_entity_id || null,
        billing_entity_name: be?.display_name || be?.name || null,
        address: facility.address,
        capacity: facility.capacity,
      };

      if (llc && be) {
        fullyConfigured.push(record);
      } else if (llc && !be) {
        missingBE.push(record);
      } else if (!llc && be) {
        missingLLC.push(record);
      } else {
        completelyMissing.push(record);
      }
    }

    console.log(`[comprehensiveFacilityAudit] Found: ${fullyConfigured.length} complete, ${missingBE.length} missing BE, ${missingLLC.length} missing LLC, ${completelyMissing.length} completely unconfigured`);

    return Response.json({
      audit_status: 'complete',
      timestamp: new Date().toISOString(),
      total_facilities: allFacilities.length,
      fully_configured: {
        count: fullyConfigured.length,
        facilities: fullyConfigured.sort((a, b) => a.facility_name.localeCompare(b.facility_name)),
      },
      missing_billing_entity: {
        count: missingBE.length,
        facilities: missingBE.sort((a, b) => a.facility_name.localeCompare(b.facility_name)),
      },
      missing_llc: {
        count: missingLLC.length,
        facilities: missingLLC.sort((a, b) => a.facility_name.localeCompare(b.facility_name)),
      },
      completely_unconfigured: {
        count: completelyMissing.length,
        facilities: completelyMissing.sort((a, b) => a.facility_name.localeCompare(b.facility_name)),
      },
    });

  } catch (error) {
    console.error('[comprehensiveFacilityAudit] ERROR:', error.message);
    return Response.json({ error: error.message }, { status: 500 });
  }
});