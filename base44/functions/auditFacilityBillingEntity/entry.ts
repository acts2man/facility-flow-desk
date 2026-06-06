/**
 * auditFacilityBillingEntity
 * Validates that ALL Facilities have a valid billing_entity_id assignment
 * 
 * Returns:
 * - valid: Facilities with proper assignments
 * - missing: Facilities without billing_entity_id (MUST BE FIXED)
 * - suggestions: Name-based matching hints for manual assignment
 */
import { createClientFromRequest } from 'npm:@base44/sdk@0.8.23';

function stripFacilityPrefix(name) {
  if (!name) return name;
  return name.replace(/^#\d+\s*/, '').trim();
}

function calculateSimilarity(str1, str2) {
  const s1 = str1.toLowerCase();
  const s2 = str2.toLowerCase();
  if (s1 === s2) return 1.0;
  if (s1.includes(s2) || s2.includes(s1)) return 0.8;
  // Simple substring matching for partial matches
  const words1 = s1.split(/\s+/);
  const words2 = s2.split(/\s+/);
  const matching = words1.filter(w => words2.includes(w)).length;
  return matching / Math.max(words1.length, words2.length);
}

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

    const results = {
      total_facilities: facilities.length,
      valid: [],
      missing: [],
      suggestions: [],
    };

    // Check each facility
    for (const facility of facilities) {
      if (facility.billing_entity_id) {
        // Verify the billing entity actually exists
        const entity = billingEntities.find(e => e.id === facility.billing_entity_id);
        if (entity) {
          results.valid.push({
            facility_id: facility.id,
            facility_name: facility.name,
            billing_entity_id: facility.billing_entity_id,
            billing_entity_name: entity.display_name,
          });
        } else {
          // billing_entity_id points to non-existent entity — also flagged as error
          results.missing.push({
            facility_id: facility.id,
            facility_name: facility.name,
            issue: 'billing_entity_id points to deleted or invalid entity',
          });
        }
      } else {
        // Missing assignment — generate suggestions
        const cleanName = stripFacilityPrefix(facility.name);
        const suggestions = billingEntities
          .map(entity => ({
            entity_id: entity.id,
            entity_name: entity.display_name,
            similarity_score: calculateSimilarity(cleanName, entity.display_name),
          }))
          .sort((a, b) => b.similarity_score - a.similarity_score)
          .slice(0, 3); // Top 3 suggestions

        results.missing.push({
          facility_id: facility.id,
          facility_name: facility.name,
          cleaned_name: cleanName,
        });

        results.suggestions.push({
          facility_id: facility.id,
          facility_name: facility.name,
          cleaned_name: cleanName,
          available_matches: suggestions,
        });
      }
    }

    const criticalFailure = results.missing.length > 0;

    return Response.json({
      success: !criticalFailure,
      audit: results,
      summary: {
        total: results.total_facilities,
        valid: results.valid.length,
        missing: results.missing.length,
        status: criticalFailure ? "CRITICAL: Facilities missing billing_entity_id" : "OK",
      },
      action_required: criticalFailure
        ? `${results.missing.length} Facility(ies) must be assigned a BillingEntity before invoices can be sent. See suggestions below.`
        : "All facilities properly configured.",
    });

  } catch (error) {
    return Response.json({ error: error.message }, { status: 500 });
  }
});