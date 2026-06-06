import { createClientFromRequest } from 'npm:@base44/sdk@0.8.23';

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me();
    
    if (!user) {
      return Response.json({ error: 'Unauthorized' }, { status: 401 });
    }

    // Find Avis Moore
    const residents = await base44.entities.Resident.list();
    const avisMoore = residents.find(r => r.first_name === 'Avis' && r.last_name === 'Moore');
    
    if (!avisMoore) {
      return Response.json({ error: 'Avis Moore not found' }, { status: 404 });
    }

    return Response.json({
      id: avisMoore.id,
      first_name: avisMoore.first_name,
      last_name: avisMoore.last_name,
      date_of_birth: avisMoore.date_of_birth || "NULL",
      gender: avisMoore.gender || "NULL",
      move_in_date: avisMoore.move_in_date || "NULL",
      status: avisMoore.status,
      placement_type: avisMoore.placement_type || "NULL",
      created_date: avisMoore.created_date,
      updated_date: avisMoore.updated_date,
    });
  } catch (error) {
    return Response.json({ error: error.message }, { status: 500 });
  }
});