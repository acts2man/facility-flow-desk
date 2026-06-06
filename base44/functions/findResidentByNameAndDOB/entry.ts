import { createClientFromRequest } from 'npm:@base44/sdk@0.8.25';

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me();

    if (!user) {
      return Response.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const { first_name, last_name, date_of_birth } = await req.json();

    // Fetch all residents and filter by name + DOB
    const residents = await base44.entities.Resident.list();

    const matches = residents.filter(r => {
      const nameMatch = 
        r.first_name.toLowerCase() === first_name.toLowerCase() &&
        r.last_name.toLowerCase() === last_name.toLowerCase();
      const dobMatch = !date_of_birth || r.date_of_birth === date_of_birth;
      return nameMatch && dobMatch;
    });

    return Response.json({
      success: true,
      residents: matches,
    });
  } catch (error) {
    return Response.json({ error: error.message }, { status: 500 });
  }
});