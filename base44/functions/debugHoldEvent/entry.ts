import { createClientFromRequest } from 'npm:@base44/sdk@0.8.23';

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me();
    
    if (user?.role !== 'admin') {
      return Response.json({ error: 'Forbidden: Admin access required' }, { status: 403 });
    }

    const { residentName } = await req.json();
    
    // Find resident by name
    const residents = await base44.asServiceRole.entities.Resident.list();
    const resident = residents.find(r => 
      `${r.first_name} ${r.last_name}`.toLowerCase() === residentName.toLowerCase()
    );
    
    if (!resident) {
      return Response.json({ error: `Resident "${residentName}" not found` }, { status: 404 });
    }

    // Get all hold events for this resident
    const holdEvents = await base44.asServiceRole.entities.ResidentHoldEvent.filter(
      { resident_id: resident.id },
      '-hold_start'
    );

    return Response.json({
      resident: { id: resident.id, name: `${resident.first_name} ${resident.last_name}` },
      holdEvents: holdEvents.map(h => ({
        id: h.id,
        hold_start: h.hold_start,
        hold_reason: h.hold_reason,
        status: h.status,
        payer_alias_canonical: h.payer_alias_canonical,
        payer_alias_id: h.payer_alias_id,
        billing_profile_id: h.billing_profile_id,
        payer_name: h.payer_name,
        notification_sent: h.notification_sent,
      })),
    });

  } catch (error) {
    return Response.json({ error: error.message }, { status: 500 });
  }
});