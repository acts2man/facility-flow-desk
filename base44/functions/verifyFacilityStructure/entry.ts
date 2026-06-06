import { createClientFromRequest } from 'npm:@base44/sdk@0.8.23';

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    
    // Fetch all data
    const facilities = await base44.entities.Facility.list();
    const rooms = await base44.entities.Room.list();
    const beds = await base44.entities.Bed.list();
    
    // Build maps
    const roomsByFacility = {};
    const bedsByRoom = {};
    
    for (const r of rooms) {
      if (!roomsByFacility[r.facility_id]) roomsByFacility[r.facility_id] = [];
      roomsByFacility[r.facility_id].push(r);
    }
    
    for (const b of beds) {
      if (!bedsByRoom[b.room_id]) bedsByRoom[b.room_id] = [];
      bedsByRoom[b.room_id].push(b);
    }
    
    // Build result sorted by facility name
    const result = facilities
      .sort((a, b) => a.name.localeCompare(b.name))
      .map(f => {
        const facilityRooms = roomsByFacility[f.id] || [];
        const facilityBeds = facilityRooms.flatMap(r => bedsByRoom[r.id] || []);
        return {
          name: f.name,
          roomCount: facilityRooms.length,
          bedCount: facilityBeds.length,
        };
      });
    
    return Response.json({ facilities: result });
  } catch (error) {
    return Response.json({ error: error.message }, { status: 500 });
  }
});