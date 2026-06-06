/**
 * previewMissingBillingEntities
 * Shows the 24 facilities missing billing_entity_id and what their proposed BillingEntity name would be
 * Strips #number prefix and Roman numeral/number suffixes (II, III, IV, 2, 3, etc.)
 */
import { createClientFromRequest } from 'npm:@base44/sdk@0.8.25';

function deriveBillingEntityName(facilityName) {
  if (!facilityName) return null;
  // Remove leading #number (e.g. "#10 ", "#3 ")
  let name = facilityName.replace(/^#\d+\s+/, '').trim();
  // Remove trailing Roman numerals and numbers (II, III, IV, V, 2, 3, etc.)
  name = name.replace(/\s+(II|III|IV|V|VI|VII|VIII|IX|X|\d+)$/i, '').trim();
  return name;
}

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

    const existingBENames = new Set(allBillingEntities.map(be => be.display_name?.toLowerCase()));

    const missing = allFacilities
      .filter(f => !f.billing_entity_id)
      .map(f => {
        const proposed = deriveBillingEntityName(f.name);
        return {
          facility_id: f.id,
          facility_name: f.name,
          proposed_billing_entity_name: proposed,
          already_exists: existingBENames.has(proposed?.toLowerCase()),
        };
      })
      .sort((a, b) => a.facility_name.localeCompare(b.facility_name));

    return Response.json({
      total: missing.length,
      facilities: missing,
    });

  } catch (error) {
    return Response.json({ error: error.message }, { status: 500 });
  }
});