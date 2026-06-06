import { createClientFromRequest } from 'npm:@base44/sdk@0.8.25';

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me();

    if (!user || user.role !== 'admin') {
      return Response.json({ error: 'Forbidden: Admin access required' }, { status: 403 });
    }

    // Find all Kenneth Ginnings records
    const residents = await base44.entities.Resident.filter({
      first_name: "Kenneth",
      last_name: "Ginnings"
    });

    if (residents.length < 2) {
      return Response.json({ message: "No duplicates found", count: residents.length });
    }

    // Sort by created_date, keep newest, delete older ones
    const sorted = residents.sort((a, b) => new Date(b.created_date) - new Date(a.created_date));
    const toKeep = sorted[0];
    const toDelete = sorted.slice(1);

    // For each duplicate, delete associated assignments first, then the resident
    for (const resident of toDelete) {
      // Delete assignments linked to this resident
      const assignments = await base44.entities.Assignment.filter({ resident_id: resident.id });
      for (const assignment of assignments) {
        await base44.entities.Assignment.delete(assignment.id);
      }
      // Delete the duplicate resident
      await base44.entities.Resident.delete(resident.id);
    }

    return Response.json({
      message: "Duplicates deleted",
      kept: { id: toKeep.id, created_at: toKeep.created_date },
      deleted: toDelete.map(r => ({ id: r.id, created_at: r.created_date }))
    });
  } catch (error) {
    return Response.json({ error: error.message }, { status: 500 });
  }
});