import { createClientFromRequest } from 'npm:@base44/sdk@0.8.23';

const BED_LABELS = ["A", "B", "C", "D", "E", "F"];

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me();
    if (!user) {
      return Response.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const { facility_name, room_number, num_beds } = await req.json();
    if (!facility_name || !room_number || !num_beds) {
      return Response.json({ error: 'Missing facility_name, room_number, or num_beds' }, { status: 400 });
    }

    // Find facility
    const facilities = await base44.entities.Facility.filter({});
    const facility = facilities.find(f => f.name.trim().toLowerCase() === facility_name.trim().toLowerCase());
    if (!facility) {
      return Response.json({ error: `Facility "${facility_name}" not found` }, { status: 400 });
    }

    // Find room
    const rooms = await base44.entities.Room.filter({ facility_id: facility.id });
    const room = rooms.find(r => String(r.room_number).trim() === String(room_number).trim());
    if (!room) {
      return Response.json({ error: `Room "${room_number}" not found in ${facility_name}` }, { status: 400 });
    }

    // Get existing beds for this room
    const existingBeds = await base44.entities.Bed.filter({ room_id: room.id });
    const nextIndex = existingBeds.length;

    if (nextIndex + num_beds > BED_LABELS.length) {
      return Response.json({ error: `Cannot create ${num_beds} beds. Max capacity is ${BED_LABELS.length}` }, { status: 400 });
    }

    // Create new beds
    const newBeds = [];
    for (let i = 0; i < num_beds; i++) {
      const bed = await base44.entities.Bed.create({
        room_id: room.id,
        bed_label: BED_LABELS[nextIndex + i],
        status: "vacant",
      });
      newBeds.push(bed);
    }

    return Response.json({
      success: true,
      facility: facility.name,
      room: room.room_number,
      created: newBeds.length,
      beds: newBeds.map(b => ({ id: b.id, label: b.bed_label })),
    });
  } catch (error) {
    return Response.json({ error: error.message }, { status: 500 });
  }
});