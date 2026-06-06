/**
 * backfillFacilityBillingEntity
 * Assigns billing_entity_id to all facilities based on facility name matching
 * 
 * Logic:
 * 1. Strip facility number prefix from name (e.g., "#23 Vita Bella" → "Vita Bella")
 * 2. Match cleaned name to BillingEntity.display_name
 * 3. Update facility with matched billing_entity_id
 * 4. Report unmatched facilities for manual assignment
 */
import { createClientFromRequest } from 'npm:@base44/sdk@0.8.23';

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me();
    
    if (!user || user.role !== 'admin') {
      return Response.json({ error: 'Admin access required' }, { status: 403 });
    }

    // Fetch all facilities and billing entities
    const facilities = await base44.asServiceRole.entities.Facility.list();
    const billingEntities = await base44.asServiceRole.entities.BillingEntity.list();

    // Helper: strip facility number prefix
    function stripFacilityPrefix(name) {
      if (!name) return name;
      return name.replace(/^#\d+\s*/, '').trim();
    }

    // Build map of display_name → BillingEntity for fast lookup
    const entityMap = {};
    for (const entity of billingEntities) {
      entityMap[entity.display_name.toLowerCase()] = entity.id;
    }

    const results = {
      matched: 0,
      unmatched: [],
      errors: [],
    };

    // Process each facility
    for (const facility of facilities) {
      try {
        // Skip if already has billing_entity_id
        if (facility.billing_entity_id) {
          continue;
        }

        const cleanName = stripFacilityPrefix(facility.name).toLowerCase();
        const entityId = entityMap[cleanName];

        if (entityId) {
          // Update facility with matched billing entity
          await base44.asServiceRole.entities.Facility.update(facility.id, {
            billing_entity_id: entityId,
          });
          results.matched += 1;
        } else {
          // No match found — requires manual assignment
          results.unmatched.push({
            facility_id: facility.id,
            facility_name: facility.name,
            cleaned_name: cleanName,
            available_entities: billingEntities.map(e => e.display_name),
          });
        }
      } catch (err) {
        results.errors.push({
          facility_id: facility.id,
          facility_name: facility.name,
          error: err.message,
        });
      }
    }

    return Response.json({
      success: true,
      summary: {
        total_facilities: facilities.length,
        matched: results.matched,
        unmatched: results.unmatched.length,
      },
      results,
    });
  } catch (error) {
    return Response.json({ error: error.message }, { status: 500 });
  }
});