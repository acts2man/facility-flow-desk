import { createClientFromRequest } from 'npm:@base44/sdk@0.8.23';

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me();

    if (!user) {
      return Response.json({ error: 'Unauthorized' }, { status: 401 });
    }

    // Fetch all residents
    const residents = await base44.asServiceRole.entities.Resident.list('', 1000);

    // Group by resident_match_key
    const groups = {};
    residents.forEach(resident => {
      const key = resident.resident_match_key;
      if (!key) return;

      if (!groups[key]) {
        groups[key] = [];
      }
      groups[key].push(resident);
    });

    // Find duplicates (groups with 2+ residents)
    const duplicates = Object.entries(groups)
      .filter(([_, residents]) => residents.length > 1)
      .map(([key, residents]) => {
        // Sort by created_date to identify oldest
        const sorted = residents.sort((a, b) => new Date(a.created_date) - new Date(b.created_date));
        
        return {
          matchKey: key,
          count: residents.length,
          residents: sorted.map(r => ({
            id: r.id,
            name: `${r.first_name} ${r.last_name}`,
            dateOfBirth: r.date_of_birth,
            status: r.status,
            createdDate: r.created_date,
            isOldest: r.id === sorted[0].id,
          })),
        };
      });

    return Response.json({
      totalResidents: residents.length,
      duplicateGroups: duplicates,
      duplicateCount: duplicates.length,
      affectedResidents: duplicates.reduce((sum, g) => sum + g.count, 0),
    });
  } catch (error) {
    return Response.json({ error: error.message }, { status: 500 });
  }
});