/**
 * listAllMissingBillingEntity
 * Returns complete list of all 24 facilities missing billing_entity_id
 */
import { createClientFromRequest } from 'npm:@base44/sdk@0.8.25';

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me();

    if (!user || user.role !== 'admin') {
      return Response.json({ error: 'Admin access required' }, { status: 403 });
    }

    const [allFacilities, allLLCs] = await Promise.all([
      base44.asServiceRole.entities.Facility.list(),
      base44.asServiceRole.entities.LLC.list(),
    ]);

    const llcMap = Object.fromEntries(allLLCs.map(l => [l.llc_id, l]));

    const missingBE = allFacilities
      .filter(f => !f.billing_entity_id)
      .map(f => ({
        facility_id: f.id,
        facility_name: f.name,
        llc_id: f.llc_id,
        llc_name: f.llc_id ? llcMap[f.llc_id]?.name : null,
      }))
      .sort((a, b) => a.facility_name.localeCompare(b.facility_name));

    return Response.json({
      total_missing_billing_entity: missingBE.length,
      facilities: missingBE,
    });

  } catch (error) {
    console.error('[listAllMissingBillingEntity] ERROR:', error.message);
    return Response.json({ error: error.message }, { status: 500 });
  }
});