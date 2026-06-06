/**
 * syncResidentFromAssignment
 * ─────────────────────────────────────────────────────────────────────────────
 * SOURCE OF TRUTH ENFORCER — call this any time an Assignment is created,
 * updated, or ended. It re-derives assigned_facility_id and llc_id on the
 * Resident from the canonical chain: Assignment → Bed → Room → Facility.
 *
 * This eliminates drift between the denormalized convenience fields and the
 * authoritative assignment chain — no repair jobs needed later.
 *
 * Payload: { resident_id: string, bed_id: string | null }
 *   - If bed_id is provided (assignment active): derives and writes facility + llc_id
 *   - If bed_id is null (assignment ended): clears assigned_facility_id if no other active assignment exists
 */
import { createClientFromRequest } from 'npm:@base44/sdk@0.8.23';

Deno.serve(async (req) => {
  try {
  const base44 = createClientFromRequest(req);
  const user = await base44.auth.me();
  if (!user) return Response.json({ error: 'Unauthorized' }, { status: 401 });

  const body = await req.json().catch(() => ({}));
  const { resident_id, bed_id } = body;
  if (!resident_id) return Response.json({ error: 'resident_id required' }, { status: 400 });

  // Confirm resident exists
  let residentCheck;
  try {
    residentCheck = await base44.asServiceRole.entities.Resident.filter({ id: resident_id }).then(r => r[0]);
  } catch (_) { /* invalid id format */ }
  if (!residentCheck) return Response.json({ error: 'Resident not found' }, { status: 404 });

  // If bed_id given, walk the chain to get facility + llc_id
  if (bed_id) {
    const beds = await base44.asServiceRole.entities.Bed.list();
    const bed = beds.find(b => b.id === bed_id);
    if (!bed) return Response.json({ error: `Bed ${bed_id} not found` }, { status: 404 });

    const rooms = await base44.asServiceRole.entities.Room.list();
    const room = rooms.find(r => r.id === bed.room_id);
    if (!room) return Response.json({ error: `Room ${bed.room_id} not found` }, { status: 404 });

    const facilities = await base44.asServiceRole.entities.Facility.list();
    const facility = facilities.find(f => f.id === room.facility_id);
    if (!facility) return Response.json({ error: `Facility ${room.facility_id} not found` }, { status: 404 });

    // Use facility.llc_id directly — it is the authoritative source
    const llcId = facility.llc_id || null;

    await base44.asServiceRole.entities.Resident.update(resident_id, {
      assigned_facility_id: facility.id,
      llc_id: llcId,
    });

    return Response.json({
      success: true,
      resident_id,
      assigned_facility_id: facility.id,
      llc_id: llcId,
      facility_name: facility.name,
    });
  }

  // bed_id is null — assignment ended. Check if any OTHER active assignment still exists.
  const allAssignments = await base44.asServiceRole.entities.Assignment.filter({ resident_id });
  const otherActive = allAssignments.filter(a => a.status === 'active' || a.status === 'reserved');

  if (otherActive.length > 0) {
    // There's still an active assignment — re-sync from it instead of clearing
    const activeBed = otherActive[0].bed_id;
    const beds = await base44.asServiceRole.entities.Bed.list();
    const bed = beds.find(b => b.id === activeBed);
    
    if (bed) {
      const rooms = await base44.asServiceRole.entities.Room.list();
      const room = rooms.find(r => r.id === bed.room_id);
      
      if (room) {
        const facilities = await base44.asServiceRole.entities.Facility.list();
        const facility = facilities.find(f => f.id === room.facility_id);
        
        if (facility) {
          // Use facility.llc_id directly — it is the authoritative source
          const llcId = facility.llc_id || null;

          await base44.asServiceRole.entities.Resident.update(resident_id, {
            assigned_facility_id: facility.id,
            llc_id: llcId,
          });
          return Response.json({ success: true, resident_id, action: 're-synced from remaining assignment', facility_name: facility.name });
        }
      }
    }
  }

  // No active assignments remain — clear the convenience fields
  await base44.asServiceRole.entities.Resident.update(resident_id, {
    assigned_facility_id: null,
    llc_id: null,
  });

  return Response.json({ success: true, resident_id, action: 'cleared — no active assignments remain' });
  } catch (err) {
    return Response.json({ error: err.message }, { status: 500 });
  }
});