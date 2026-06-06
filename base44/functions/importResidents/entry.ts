import { createClientFromRequest } from 'npm:@base44/sdk@0.8.23';

function parseCSV(text) {
  const lines = text.trim().split("\n");
  const headers = lines[0].split(",").map(h => h.trim());
  return lines.slice(1).map(line => {
    const values = [];
    let cur = "", inQuote = false;
    for (const ch of line) {
      if (ch === '"') { inQuote = !inQuote; }
      else if (ch === ',' && !inQuote) { values.push(cur.trim()); cur = ""; }
      else { cur += ch; }
    }
    values.push(cur.trim());
    const obj = {};
    headers.forEach((h, i) => { obj[h] = values[i] ?? ""; });
    return obj;
  });
}

async function fetchAll(entity, pageSize = 100) {
  const results = [];
  let skip = 0;
  while (true) {
    const page = await entity.list(undefined, pageSize, skip);
    results.push(...page);
    if (page.length < pageSize) break;
    skip += pageSize;
    await new Promise(r => setTimeout(r, 100));
  }
  return results;
}

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me();
    if (!user) {
      return Response.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const { csv_text } = await req.json();
    if (!csv_text) {
      return Response.json({ error: 'Missing csv_text' }, { status: 400 });
    }

    const rows = parseCSV(csv_text);
    
    // Fetch all infrastructure
    const [facilities, rooms, beds, existingResidents] = await Promise.all([
      fetchAll(base44.entities.Facility),
      fetchAll(base44.entities.Room),
      fetchAll(base44.entities.Bed),
      fetchAll(base44.entities.Resident),
    ]);

    // Build lookup maps
    const facilityMap = {};
    facilities.forEach(f => {
      facilityMap[f.name.trim().toLowerCase()] = f;
    });

    const roomMap = {};
    rooms.forEach(r => {
      const key = `${r.facility_id}__${r.room_number}__${r.room_type}`;
      roomMap[key] = r;
    });

    const bedsByRoom = {};
    beds.forEach(b => {
      if (!bedsByRoom[b.room_id]) bedsByRoom[b.room_id] = [];
      bedsByRoom[b.room_id].push(b);
    });

    // Build resident lookup by match key
    function generateMatchKey(firstName, lastName, dob) {
      return `${firstName.trim().toLowerCase()}|${lastName.trim().toLowerCase()}|${dob}`;
    }

    const residentsByMatchKey = {};
    existingResidents.forEach(r => {
      if (r.resident_match_key) {
        residentsByMatchKey[r.resident_match_key] = r;
      }
    });

    const created = [];
    const matched = [];
    const errors = [];

    for (let i = 0; i < rows.length; i++) {
      const row = rows[i];
      try {
        // Validate required fields
        if (!row.first_name || !row.last_name || !row.date_of_birth) {
          errors.push({ row: i + 2, error: "Missing first_name, last_name, or date_of_birth" });
          continue;
        }

        if (!row.facility_name || !row.room_number || !row.room_type || !row.bed_slot) {
          errors.push({ row: i + 2, error: "Missing facility_name, room_number, room_type, or bed_slot" });
          continue;
        }

        // Find facility
        const facKey = row.facility_name.trim().toLowerCase();
        const facility = facilityMap[facKey];
        if (!facility) {
          errors.push({ row: i + 2, error: `Facility "${row.facility_name}" not found` });
          continue;
        }

        // Find room
        const roomKey = `${facility.id}__${row.room_number.trim()}__${row.room_type.trim()}`;
        const room = roomMap[roomKey];
        if (!room) {
          errors.push({ row: i + 2, error: `Room "${row.room_number}" (${row.room_type}) not found in ${row.facility_name}` });
          continue;
        }

        // Find matching bed by slot
        const roomBeds = bedsByRoom[room.id] || [];
        const bed = roomBeds.find(b => b.bed_label.trim() === row.bed_slot.trim());
        if (!bed) {
          errors.push({ row: i + 2, error: `Bed slot "${row.bed_slot}" not found in room ${row.room_number}` });
          continue;
        }

        // Generate match key and check for existing resident
        const matchKey = generateMatchKey(row.first_name, row.last_name, row.date_of_birth.trim());
        let resident = residentsByMatchKey[matchKey];

        if (!resident) {
          // Create new resident with match key
          const residentData = {
            first_name: row.first_name.trim(),
            last_name: row.last_name.trim(),
            date_of_birth: row.date_of_birth.trim(),
            resident_match_key: matchKey,
            gender: row.gender ? row.gender.trim() : undefined,
            move_in_date: row.move_in_date ? row.move_in_date.trim() : undefined,
            status: row.status ? row.status.trim() : "placed",
          };

          resident = await base44.entities.Resident.create(residentData);
          residentsByMatchKey[matchKey] = resident;
        } else {
          matched.push({
            resident_id: resident.id,
            name: `${row.first_name} ${row.last_name}`,
            facility: row.facility_name,
            room: row.room_number,
            bed: row.bed_slot,
          });
        }

        // Create assignment
        const moveInDate = row.move_in_date ? row.move_in_date.trim() : new Date().toISOString().split('T')[0];
        const assignment = await base44.entities.Assignment.create({
          resident_id: resident.id,
          bed_id: bed.id,
          start_date: moveInDate,
          status: "active",
        });

        created.push({
          resident_id: resident.id,
          name: `${row.first_name} ${row.last_name}`,
          facility: row.facility_name,
          room: row.room_number,
          bed: row.bed_slot,
        });
      } catch (err) {
        errors.push({ row: i + 2, error: err.message });
      }
    }

    return Response.json({
      success: true,
      created: created.length,
      matched: matched.length,
      errors: errors.length,
      details: { created, matched, errors },
    });
  } catch (error) {
    return Response.json({ error: error.message }, { status: 500 });
  }
});