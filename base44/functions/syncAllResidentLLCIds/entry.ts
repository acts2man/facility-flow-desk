import { createClientFromRequest } from 'npm:@base44/sdk@0.8.23';

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me();

    if (user?.role !== 'admin') {
      return Response.json({ error: 'Forbidden: Admin access required' }, { status: 403 });
    }

    // Get all entities
    const facilities = await base44.asServiceRole.entities.Facility.list();
    const facilityDirs = await base44.asServiceRole.entities.FacilityDirectory.list();
    const residents = await base44.asServiceRole.entities.Resident.list();
    const assignments = await base44.asServiceRole.entities.Assignment.list();

    // Build address lookup for FacilityDirectory
    const addressToLlcId = {};
    facilityDirs.forEach(fd => {
      addressToLlcId[fd.full_site_address] = fd.llc_id;
    });

    // Update all facilities with matching LLC IDs
    let facilitiesUpdated = 0;
    for (const facility of facilities) {
      if (addressToLlcId[facility.address]) {
        const llcId = addressToLlcId[facility.address];
        if (facility.llc_id !== llcId) {
          await base44.asServiceRole.entities.Facility.update(facility.id, { llc_id: llcId });
          facilitiesUpdated++;
        }
      }
    }

    // Build assignment map
    const residentToAssignment = {};
    assignments.forEach(a => {
      if (a.status === 'active' || a.status === 'reserved') {
        residentToAssignment[a.resident_id] = a;
      }
    });

    // Update all residents with active assignments
    let residentsUpdated = 0;
    for (const resident of residents) {
      const assignment = residentToAssignment[resident.id];
      if (assignment) {
        // Get the bed to find the facility
        const beds = await base44.asServiceRole.entities.Bed.list();
        const bed = beds.find(b => b.id === assignment.bed_id);
        
        if (bed) {
          const rooms = await base44.asServiceRole.entities.Room.list();
          const room = rooms.find(r => r.id === bed.room_id);
          
          if (room) {
            const facility = facilities.find(f => f.id === room.facility_id);
            if (facility && facility.llc_id) {
              if (resident.llc_id !== facility.llc_id || resident.assigned_facility_id !== facility.id) {
                await base44.asServiceRole.entities.Resident.update(resident.id, {
                  assigned_facility_id: facility.id,
                  llc_id: facility.llc_id
                });
                residentsUpdated++;
              }
            }
          }
        }
      }
    }

    return Response.json({
      success: true,
      facilities_updated: facilitiesUpdated,
      residents_updated: residentsUpdated,
      total_residents: residents.length,
      total_facilities: facilities.length
    });
  } catch (err) {
    return Response.json({ error: err.message }, { status: 500 });
  }
});