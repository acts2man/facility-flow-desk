/**
 * cleanupDuplicateResidents
 *
 * Deletes duplicate test resident records and their associated data:
 * - Assignments
 * - BillingProfiles
 * - AccountingInvoices
 *
 * Keeps the most recent resident record with the most complete data.
 */
import { createClientFromRequest } from 'npm:@base44/sdk@0.8.25';

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me();

    // Admin-only check
    if (user?.role !== 'admin') {
      return Response.json({ error: 'Forbidden: Admin access required' }, { status: 403 });
    }

    // Get count before cleanup
    const allResidentsBefore = await base44.asServiceRole.entities.Resident.list();
    const countBefore = allResidentsBefore.length;

    // Find all Redhair Stepchild residents
    const redhairs = await base44.asServiceRole.entities.Resident.filter({
      first_name: 'Redhair',
      last_name: 'Stepchild',
    });

    console.log(`[cleanupDuplicateResidents] Found ${redhairs.length} Redhair Stepchild records`);

    if (redhairs.length <= 1) {
      return Response.json({
        success: true,
        message: 'No duplicates found to delete',
        count_before: countBefore,
        count_after: countBefore,
        redhair_count_remaining: redhairs.length,
      });
    }

    // Sort by updated_date descending (most recent first)
    // Then score by data completeness
    const scored = redhairs.map(r => {
      let score = 0;
      if (r.date_of_birth) score += 10;
      if (r.assigned_facility_id) score += 20;
      if (r.responsible_party_name) score += 10;
      if (r.move_in_date) score += 10;
      const updatedTs = new Date(r.updated_date || r.created_date).getTime();
      return { resident: r, score, updatedTs };
    });

    scored.sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score; // higher score first
      return b.updatedTs - a.updatedTs; // more recent first
    });

    const keepResident = scored[0].resident;
    const deleteResidents = scored.slice(1).map(s => s.resident);

    console.log(`[cleanupDuplicateResidents] Keeping resident ${keepResident.id} (${keepResident.first_name} ${keepResident.last_name})`);
    console.log(`[cleanupDuplicateResidents] Deleting ${deleteResidents.length} duplicate residents`);

    // Delete assignments, billing profiles, invoices for each duplicate
    for (const resident of deleteResidents) {
      // Get and delete assignments
      const assignments = await base44.asServiceRole.entities.Assignment.filter({
        resident_id: resident.id,
      });

      for (const assignment of assignments) {
        await base44.asServiceRole.entities.Assignment.delete(assignment.id);
      }

      // Get and delete billing profiles
      const profiles = await base44.asServiceRole.entities.BillingProfile.filter({
        resident_id: resident.id,
      });

      for (const profile of profiles) {
        // Get and delete invoices for this profile
        const invoices = await base44.asServiceRole.entities.AccountingInvoice.filter({
          billing_profile_id: profile.id,
        });

        for (const invoice of invoices) {
          await base44.asServiceRole.entities.AccountingInvoice.delete(invoice.id);
        }

        // Delete the profile
        await base44.asServiceRole.entities.BillingProfile.delete(profile.id);
      }

      // Delete the resident
      await base44.asServiceRole.entities.Resident.delete(resident.id);
    }

    // Get count after cleanup
    const allResidentsAfter = await base44.asServiceRole.entities.Resident.list();
    const countAfter = allResidentsAfter.length;

    // Verify Redhair Stepchild count
    const redhairsAfter = await base44.asServiceRole.entities.Resident.filter({
      first_name: 'Redhair',
      last_name: 'Stepchild',
    });

    // Check if Omaha Nebraska exists
    const omahaNebraska = await base44.asServiceRole.entities.Resident.filter({
      first_name: 'Omaha',
      last_name: 'Nebraska',
    });

    console.log(`[cleanupDuplicateResidents] ✓ Deleted ${deleteResidents.length} duplicates`);
    console.log(`[cleanupDuplicateResidents] Redhair Stepchild count after: ${redhairsAfter.length}`);
    console.log(`[cleanupDuplicateResidents] Omaha Nebraska found: ${omahaNebraska.length > 0}`);

    return Response.json({
      success: true,
      count_before: countBefore,
      count_after: countAfter,
      residents_deleted: deleteResidents.length,
      redhair_count_remaining: redhairsAfter.length,
      omaha_nebraska_exists: omahaNebraska.length > 0,
      kept_resident_id: keepResident.id,
      summary: `Deleted ${deleteResidents.length} Redhair Stepchild duplicates. ${redhairsAfter.length} remaining. Total residents: ${countBefore} → ${countAfter} (${countBefore - countAfter} removed).`,
    });
  } catch (error) {
    console.error('[cleanupDuplicateResidents] ERROR:', error.message);
    return Response.json({ error: error.message }, { status: 500 });
  }
});