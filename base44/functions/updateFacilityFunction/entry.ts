import { createClientFromRequest } from 'npm:@base44/sdk@0.8.23';

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const { facilityId, ...updates } = await req.json();

    if (!facilityId) {
      return Response.json({ error: 'facilityId is required' }, { status: 400 });
    }

    const facility = await base44.asServiceRole.entities.Facility.update(facilityId, updates);

    return Response.json({ facility });
  } catch (error) {
    return Response.json({ error: error.message }, { status: 500 });
  }
});