import { createClientFromRequest } from 'npm:@base44/sdk@0.8.23';

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const { facilityId } = await req.json();

    if (!facilityId) {
      return Response.json({ error: 'facilityId required' }, { status: 400 });
    }

    // Create option 1: Care Home & Operations
    const opt1 = await base44.asServiceRole.entities.FacilityIvrOption.create({
      facility_id: facilityId,
      digit: "1",
      label: "Care Home & Operations",
      action_type: "dial",
      target_phone_number: "+19166939246",
      order: 1,
      is_active: true,
    });

    // Create option 2: Placement Department
    const opt2 = await base44.asServiceRole.entities.FacilityIvrOption.create({
      facility_id: facilityId,
      digit: "2",
      label: "Placement Department",
      action_type: "dial",
      target_phone_number: "+19166939246",
      order: 2,
      is_active: true,
    });

    return Response.json({
      success: true,
      options: [opt1, opt2],
    });
  } catch (err) {
    return Response.json({ error: err.message }, { status: 500 });
  }
});