import { createClientFromRequest } from 'npm:@base44/sdk@0.8.23';

/**
 * Fixes bed status mismatches:
 * - Beds with active assignments that are marked "vacant" → set to "occupied"
 * - Beds marked "occupied" with no active assignment → set to "vacant"
 */
Deno.serve(async (req) => {
  const base44 = createClientFromRequest(req);
  const user = await base44.auth.me();
  if (!user) return Response.json({ error: 'Unauthorized' }, { status: 401 });
  if (user.role !== 'admin') return Response.json({ error: 'Admin only' }, { status: 403 });

  const [assignments, beds] = await Promise.all([
    base44.asServiceRole.entities.Assignment.filter({ status: 'active' }),
    base44.asServiceRole.entities.Bed.list('', 10000),
  ]);

  const occupiedBedIds = new Set(assignments.map(a => a.bed_id));

  const toMarkOccupied = beds.filter(b => occupiedBedIds.has(b.id) && b.status === 'vacant');
  const toMarkVacant   = beds.filter(b => !occupiedBedIds.has(b.id) && b.status === 'occupied');

  await Promise.all([
    ...toMarkOccupied.map(b => base44.asServiceRole.entities.Bed.update(b.id, { status: 'occupied' })),
    ...toMarkVacant.map(b   => base44.asServiceRole.entities.Bed.update(b.id, { status: 'vacant' })),
  ]);

  return Response.json({
    success: true,
    marked_occupied: toMarkOccupied.length,
    marked_vacant: toMarkVacant.length,
    occupied_beds: toMarkOccupied.map(b => b.id),
    vacated_beds: toMarkVacant.map(b => b.id),
  });
});