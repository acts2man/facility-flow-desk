import { createClientFromRequest } from 'npm:@base44/sdk@0.8.23';

Deno.serve(async (req) => {
  const base44 = createClientFromRequest(req);
  const user = await base44.auth.me();
  if (user?.role !== 'admin') {
    return Response.json({ error: 'Admin only' }, { status: 403 });
  }

  // Load everything we need
  const [assignments, beds, rooms, facilities, residents] = await Promise.all([
    base44.asServiceRole.entities.Assignment.filter({ status: 'active' }),
    base44.asServiceRole.entities.Bed.list('', 10000),
    base44.asServiceRole.entities.Room.list('', 10000),
    base44.asServiceRole.entities.Facility.list('', 10000),
    base44.asServiceRole.entities.Resident.list('', 10000),
  ]);

  // Build lookup maps
  const bedMap = Object.fromEntries(beds.map(b => [b.id, b]));
  const roomMap = Object.fromEntries(rooms.map(r => [r.id, r]));
  const facilityMap = Object.fromEntries(facilities.map(f => [f.id, f]));

  // Build resident → correct facility lookup via active assignment
  const residentToFacility = {};
  for (const a of assignments) {
    const bed = bedMap[a.bed_id];
    if (!bed) continue;
    const room = roomMap[bed.room_id];
    if (!room) continue;
    const facility = facilityMap[room.facility_id];
    if (!facility) continue;
    residentToFacility[a.resident_id] = facility;
  }

  const activeResidentIds = new Set(assignments.map(a => a.resident_id));

  const fixed = [];
  const noBedAssignment = [];

  for (const resident of residents) {
    const placedStatuses = ['placed', 'PLACED', 'active', 'hospitalized', 'er', 'pending_vacancy'];
    const isPlaced = placedStatuses.includes(resident.status);

    const correctFacility = residentToFacility[resident.id];

    if (correctFacility) {
      // Has active bed assignment — use it as source of truth
      const correctFacilityId = correctFacility.id;
      const correctLlcId = correctFacility.llc_id;

      if (resident.assigned_facility_id !== correctFacilityId || resident.llc_id !== correctLlcId) {
        await base44.asServiceRole.entities.Resident.update(resident.id, {
          assigned_facility_id: correctFacilityId,
          llc_id: correctLlcId,
        });
        fixed.push({
          resident: `${resident.first_name} ${resident.last_name}`,
          old_facility: resident.assigned_facility_id,
          new_facility: correctFacilityId,
          old_llc: resident.llc_id,
          new_llc: correctLlcId,
          facility_name: correctFacility.name,
          source: 'bed_assignment',
        });
      }
    } else if (isPlaced && resident.assigned_facility_id) {
      // Placed but no active bed assignment — derive LLC from facility
      const facility = facilityMap[resident.assigned_facility_id];
      if (facility && resident.llc_id !== facility.llc_id) {
        await base44.asServiceRole.entities.Resident.update(resident.id, {
          llc_id: facility.llc_id,
        });
        fixed.push({
          resident: `${resident.first_name} ${resident.last_name}`,
          old_facility: resident.assigned_facility_id,
          new_facility: resident.assigned_facility_id,
          old_llc: resident.llc_id,
          new_llc: facility.llc_id,
          facility_name: facility.name,
          source: 'facility_fallback',
        });
      }

      // Flag as no bed assignment
      noBedAssignment.push({
        id: resident.id,
        name: `${resident.first_name} ${resident.last_name}`,
        status: resident.status,
        facility: facility?.name || resident.assigned_facility_id,
        llc_id: facility?.llc_id || resident.llc_id,
      });
    }
  }

  return Response.json({
    success: true,
    fixed: fixed.length,
    details: fixed,
    no_bed_assignment: noBedAssignment,
    no_bed_assignment_count: noBedAssignment.length,
  });
});