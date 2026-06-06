/**
 * removeOmahaNebraskaPipelineLead
 *
 * Deletes the Omaha Nebraska Lead record (from pipeline).
 * Preserves the Omaha Nebraska Resident record and all associated data.
 */
import { createClientFromRequest } from 'npm:@base44/sdk@0.8.25';

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me();

    if (user?.role !== 'admin') {
      return Response.json({ error: 'Forbidden: Admin access required' }, { status: 403 });
    }

    // Find Omaha Nebraska lead
    const omahaLeads = await base44.asServiceRole.entities.Lead.filter({
      first_name: 'Omaha',
      last_name: 'Nebraska',
    });

    console.log(`[removeOmahaNebraskaPipelineLead] Found ${omahaLeads.length} Omaha Nebraska leads`);

    if (omahaLeads.length === 0) {
      return Response.json({
        success: true,
        message: 'No Omaha Nebraska lead found to delete',
      });
    }

    // Delete the lead record
    const leadToDelete = omahaLeads[0];
    await base44.asServiceRole.entities.Lead.delete(leadToDelete.id);
    console.log(`[removeOmahaNebraskaPipelineLead] ✓ Deleted lead ${leadToDelete.id}`);

    // Verify Omaha Nebraska resident still exists
    const omahaResidents = await base44.asServiceRole.entities.Resident.filter({
      first_name: 'Omaha',
      last_name: 'Nebraska',
    });

    console.log(`[removeOmahaNebraskaPipelineLead] Omaha Nebraska residents remaining: ${omahaResidents.length}`);

    if (omahaResidents.length === 0) {
      return Response.json({
        success: false,
        error: 'Resident record not found after lead deletion',
      });
    }

    const omahaResident = omahaResidents[0];

    // Verify assignments
    const assignments = await base44.asServiceRole.entities.Assignment.filter({
      resident_id: omahaResident.id,
    });

    // Verify billing profiles
    const billingProfiles = await base44.asServiceRole.entities.BillingProfile.filter({
      resident_id: omahaResident.id,
    });

    console.log(`[removeOmahaNebraskaPipelineLead] Resident ${omahaResident.id} has ${assignments.length} assignments and ${billingProfiles.length} billing profiles`);

    return Response.json({
      success: true,
      lead_deleted: true,
      resident_intact: true,
      resident_id: omahaResident.id,
      resident_name: `${omahaResident.first_name} ${omahaResident.last_name}`,
      assigned_facility_id: omahaResident.assigned_facility_id,
      assignments_count: assignments.length,
      billing_profiles_count: billingProfiles.length,
      summary: `✓ Omaha Nebraska lead deleted from pipeline. Resident record intact (${assignments.length} assignment(s), ${billingProfiles.length} billing profile(s)).`,
    });
  } catch (error) {
    console.error('[removeOmahaNebraskaPipelineLead] ERROR:', error.message);
    return Response.json({ error: error.message }, { status: 500 });
  }
});