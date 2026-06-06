import { createClientFromRequest } from 'npm:@base44/sdk@0.8.23';

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);

    // Fetch CSV
    const csvText = await fetch("https://media.base44.com/files/public/69c4c32065e536b51efb03db/417dcda9d_cleaned_facilities_rooms.csv").then(r => r.text());
    
    // Parse CSV
    const lines = csvText.trim().split("\n");
    const headers = lines[0].split(",");
    const csvRows = lines.slice(1).map(line => {
      const values = [];
      let cur = "", inQuote = false;
      for (const ch of line) {
        if (ch === '"') { inQuote = !inQuote; }
        else if (ch === ',' && !inQuote) { values.push(cur); cur = ""; }
        else { cur += ch; }
      }
      values.push(cur);
      const obj = {};
      headers.forEach((h, i) => { obj[h.trim()] = values[i]?.trim() ?? ""; });
      return obj;
    });

    // Fetch all rooms and facilities
    const rooms = await base44.entities.Room.list();
    const facilities = await base44.entities.Facility.list();

    // Build facility map by name
    const facilityMap = {};
    for (const f of facilities) {
      facilityMap[f.name.trim().toLowerCase()] = f;
    }

    // Update rooms with room_type from CSV
    let updated = 0;
    const errors = [];

    for (const csvRow of csvRows) {
      const facName = csvRow.facility_name?.trim().toLowerCase();
      const roomNum = csvRow.room_number?.trim();
      const roomType = csvRow.room_type?.trim() || "shared_male"; // default if missing

      if (!facName || !roomNum) continue;

      const fac = facilityMap[facName];
      if (!fac) {
        errors.push(`Facility not found: ${csvRow.facility_name}`);
        continue;
      }

      const room = rooms.find(r => r.facility_id === fac.id && r.room_number === roomNum);
      if (!room) {
        errors.push(`Room not found: ${csvRow.facility_name} room ${roomNum}`);
        continue;
      }

      if (room.room_type !== roomType) {
        await base44.entities.Room.update(room.id, { room_type: roomType });
        updated++;
      }
    }

    return Response.json({ updated, errors });
  } catch (error) {
    return Response.json({ error: error.message }, { status: 500 });
  }
});