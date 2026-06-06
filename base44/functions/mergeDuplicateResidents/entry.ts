import { createClientFromRequest } from 'npm:@base44/sdk@0.8.23';

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me();

    if (!user) {
      return Response.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const { primaryResidentId, duplicateResidentIds } = await req.json();

    if (!primaryResidentId || !duplicateResidentIds || duplicateResidentIds.length === 0) {
      return Response.json({ error: 'Missing primaryResidentId or duplicateResidentIds' }, { status: 400 });
    }

    let reassignedAssignments = 0;
    let reassignedBillingProfiles = 0;
    let deletedDuplicates = 0;

    // Reassign assignments
    const assignments = await base44.asServiceRole.entities.Assignment.list('', 1000);
    for (const dupId of duplicateResidentIds) {
      const dup_assignments = assignments.filter(a => a.resident_id === dupId);
      for (const assignment of dup_assignments) {
        await base44.asServiceRole.entities.Assignment.update(assignment.id, {
          resident_id: primaryResidentId,
        });
        reassignedAssignments++;
      }
    }

    // Reassign billing profiles
    const billingProfiles = await base44.asServiceRole.entities.BillingProfile.list('', 1000);
    for (const dupId of duplicateResidentIds) {
      const dup_profiles = billingProfiles.filter(p => p.resident_id === dupId);
      for (const profile of dup_profiles) {
        await base44.asServiceRole.entities.BillingProfile.update(profile.id, {
          resident_id: primaryResidentId,
        });
        reassignedBillingProfiles++;
      }
    }

    // Delete duplicate residents
    for (const dupId of duplicateResidentIds) {
      await base44.asServiceRole.entities.Resident.delete(dupId);
      deletedDuplicates++;
    }

    return Response.json({
      success: true,
      primaryResidentId,
      reassignedAssignments,
      reassignedBillingProfiles,
      deletedDuplicates,
    });
  } catch (error) {
    return Response.json({ error: error.message }, { status: 500 });
  }
});