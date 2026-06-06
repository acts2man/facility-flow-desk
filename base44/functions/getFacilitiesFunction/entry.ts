import { createClientFromRequest } from 'npm:@base44/sdk@0.8.23';

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);

    // Fetch all facilities from Base44
    const facilities = await base44.asServiceRole.entities.Facility.list();

    return Response.json({ facilities: facilities || [] });
  } catch (error) {
    return Response.json({ error: error.message }, { status: 500 });
  }
});