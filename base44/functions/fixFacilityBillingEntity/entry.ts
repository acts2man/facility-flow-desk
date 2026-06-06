/**
 * fixFacilityBillingEntity
 * Bulk assigns billing_entity_id to Facilities based on explicit mappings
 * 
 * Usage:
 * {
 *   "assignments": [
 *     { "facility_id": "fac_123", "billing_entity_id": "be_456" },
 *     { "facility_id": "fac_789", "billing_entity_id": "be_012" }
 *   ]
 * }
 */
import { createClientFromRequest } from 'npm:@base44/sdk@0.8.23';

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me();
    
    if (!user || user.role !== 'admin') {
      return Response.json({ error: 'Admin access required' }, { status: 403 });
    }

    const { assignments } = await req.json();
    if (!Array.isArray(assignments) || assignments.length === 0) {
      return Response.json({ error: 'Missing or empty assignments array' }, { status: 400 });
    }

    const results = {
      success_count: 0,
      failed: [],
    };

    // Validate all assignments exist before applying
    const facilities = await base44.asServiceRole.entities.Facility.list();
    const billingEntities = await base44.asServiceRole.entities.BillingEntity.list();
    const facilityMap = Object.fromEntries(facilities.map(f => [f.id, f]));
    const entityMap = Object.fromEntries(billingEntities.map(e => [e.id, e]));

    // Apply each assignment
    for (const assignment of assignments) {
      const { facility_id, billing_entity_id } = assignment;

      // Validate both exist
      if (!facilityMap[facility_id]) {
        results.failed.push({
          facility_id,
          error: `Facility not found: ${facility_id}`,
        });
        continue;
      }

      if (!entityMap[billing_entity_id]) {
        results.failed.push({
          facility_id,
          error: `BillingEntity not found: ${billing_entity_id}`,
        });
        continue;
      }

      // Apply assignment
      try {
        await base44.asServiceRole.entities.Facility.update(facility_id, {
          billing_entity_id,
        });
        results.success_count += 1;
      } catch (err) {
        results.failed.push({
          facility_id,
          error: err.message,
        });
      }
    }

    return Response.json({
      success: results.failed.length === 0,
      results,
      summary: {
        attempted: assignments.length,
        successful: results.success_count,
        failed: results.failed.length,
      },
    });

  } catch (error) {
    return Response.json({ error: error.message }, { status: 500 });
  }
});