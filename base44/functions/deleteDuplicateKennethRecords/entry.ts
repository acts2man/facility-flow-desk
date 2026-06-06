import { createClientFromRequest } from 'npm:@base44/sdk@0.8.25';

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me();

    if (user?.role !== 'admin') {
      return Response.json({ error: 'Forbidden: Admin access required' }, { status: 403 });
    }

    // Find all Kenneth Ginnings residents
    const residents = await base44.entities.Resident.filter({});
    const kennethDuplicates = residents.filter(r => 
      r.first_name?.toLowerCase() === 'kenneth' && 
      r.last_name?.toLowerCase() === 'ginnings'
    );

    if (kennethDuplicates.length < 2) {
      return Response.json({ 
        message: 'No duplicates found',
        count: kennethDuplicates.length
      });
    }

    // Sort by created_date ascending (oldest first)
    kennethDuplicates.sort((a, b) => {
      const dateA = new Date(a.created_date);
      const dateB = new Date(b.created_date);
      return dateA - dateB;
    });

    // Keep newest, delete all older ones
    const newestId = kennethDuplicates[kennethDuplicates.length - 1].id;
    const toDelete = kennethDuplicates.slice(0, -1);

    const deleteResults = [];

    for (const resident of toDelete) {
      // Find and delete all assignments for this resident
      const assignments = await base44.entities.Assignment.filter({
        resident_id: resident.id
      });

      for (const assignment of assignments) {
        await base44.entities.Assignment.delete(assignment.id);
      }

      // Delete the resident
      await base44.entities.Resident.delete(resident.id);

      deleteResults.push({
        resident_id: resident.id,
        created_date: resident.created_date,
        assignments_deleted: assignments.length
      });
    }

    return Response.json({
      message: 'Cleanup complete',
      newest_resident_id: newestId,
      deleted_residents: deleteResults
    });
  } catch (error) {
    return Response.json({ error: error.message }, { status: 500 });
  }
});