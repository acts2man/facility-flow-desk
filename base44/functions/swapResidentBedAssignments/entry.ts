/**
 * swapResidentBedAssignments
 * ─────────────────────────────────────────────────────────────────────────────
 * DATA-ENTRY CORRECTION TOOL — swaps the bed/room of two residents WITHIN THE
 * SAME FACILITY by exchanging the bed_id on their two ACTIVE assignment records.
 *
 * This is a pure assignment-record correction, NOT a transfer:
 *   - Does NOT touch the transfer flow or generateTransferFinalInvoice.
 *   - Does NOT set end_date on any assignment.
 *   - Does NOT create new assignment records.
 *   - Does NOT touch billing (no invoices, no BillingProfile, no payer/LLC changes).
 *
 * Source-of-truth model (verified against the live entities):
 *   Assignment.status === 'active' (+ no end_date) = the current placement.
 *   Assignment carries bed_id; room is derived Assignment → Bed → Bed.room_id → Room.
 *   Bed.status ('occupied'/'vacant') is the persisted occupancy flag.
 *   Room has capacity + room_type (private/shared_male/shared_female/caregiver).
 *
 * Payload:
 *   {
 *     pairs: [{ resident_a_id: string, resident_b_id: string }, ...],
 *     dry_run?: boolean   // defaults to TRUE — must pass false to actually write
 *   }
 *
 * Returns a before/after report per pair. Pairs are independent: one pair failing
 * never aborts the others.
 */
import { createClientFromRequest } from 'npm:@base44/sdk@0.8.23';

// ── Gender / room-type compatibility helpers ────────────────────────────────
// Unambiguous mismatch = a male resident in a shared_female room, or a female
// resident in a shared_male room. Gender 'other' is NEVER an unambiguous
// mismatch (it is warned about, never blocked). private/caregiver have no
// gender constraint.
function isUnambiguousMismatch(gender, roomType) {
  if (roomType === 'shared_male') return gender === 'female';
  if (roomType === 'shared_female') return gender === 'male';
  return false;
}

function isOtherGenderInGenderedRoom(gender, roomType) {
  return gender === 'other' && (roomType === 'shared_male' || roomType === 'shared_female');
}

// Count of unambiguous mismatches among a room's occupant list — used as the
// "severity" so we can tell whether a swap CREATES or WORSENS a violation
// versus leaving a pre-existing one unchanged.
function mismatchSeverity(occupants, roomType) {
  return occupants.filter((o) => isUnambiguousMismatch(o.gender, roomType)).length;
}

const residentName = (r) =>
  (r?.full_name || `${r?.first_name || ''} ${r?.last_name || ''}`.trim() || r?.name || r?.id || 'unknown');

// ── canSwapBeds — keep the allowed-role set byte-for-byte in sync with
//    canSwapBeds in src/lib/permissions.js. Checks the primary assigned_role
//    only (no additional_roles), with a legacy platform-admin fallback. ───────
async function getFunctionalRole(base44, email) {
  try {
    const a = await base44.asServiceRole.entities.FunctionalAssignment.filter({ user_email: email });
    return a?.[0]?.assigned_role || null;
  } catch { return null; }
}
function canSwapBeds(functionalRole, platformRole) {
  if (functionalRole === "app_manager" ||
      functionalRole === "it_department" ||
      functionalRole === "executive_director" ||
      functionalRole === "office_manager" ||
      functionalRole === "accounting_manager" ||
      functionalRole === "resident_services_coordinator") return true;
  if (!functionalRole && platformRole === "admin") return true;
  return false;
}

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me();
    if (!user) return Response.json({ error: 'Unauthorized' }, { status: 401 });
    const functionalRole = await getFunctionalRole(base44, user.email);
    if (!canSwapBeds(functionalRole, user.role)) return Response.json({ error: 'Forbidden' }, { status: 403 });

    const body = await req.json().catch(() => ({}));
    const pairs = Array.isArray(body.pairs) ? body.pairs : [];
    // dry_run defaults to TRUE — only an explicit false performs writes.
    const dryRun = body.dry_run !== false;
    if (pairs.length === 0) {
      return Response.json({ error: 'pairs (non-empty array) required' }, { status: 400 });
    }

    // Load reference data once for the whole batch.
    const [beds, rooms, facilities] = await Promise.all([
      base44.asServiceRole.entities.Bed.list('', 10000),
      base44.asServiceRole.entities.Room.list('', 10000),
      base44.asServiceRole.entities.Facility.list('', 10000),
    ]);
    const bedMap = Object.fromEntries(beds.map((b) => [b.id, b]));
    const roomMap = Object.fromEntries(rooms.map((r) => [r.id, r]));
    const facilityMap = Object.fromEntries(facilities.map((f) => [f.id, f]));

    // All active assignments — used both for loading the two residents' placements
    // and for recomputing room occupancy after a swap.
    const allActiveAssignments = (
      await base44.asServiceRole.entities.Assignment.filter({ status: 'active' })
    ).filter((a) => !a.end_date);

    const activeByResident = {};
    for (const a of allActiveAssignments) {
      (activeByResident[a.resident_id] ||= []).push(a);
    }

    // Resolve an active assignment → its bed/room/facility chain. Returns null
    // (with reason) if any link is missing.
    const resolveChain = (assignment) => {
      const bed = bedMap[assignment.bed_id];
      if (!bed) return { error: `Bed ${assignment.bed_id} not found` };
      const room = roomMap[bed.room_id];
      if (!room) return { error: `Room ${bed.room_id} not found` };
      const facility = facilityMap[room.facility_id];
      if (!facility) return { error: `Facility ${room.facility_id} not found` };
      return { bed, room, facility };
    };

    // Snapshot of a resident's placement for the before/after report.
    const placementSnapshot = (chain) => ({
      bed_id: chain.bed.id,
      bed_label: chain.bed.bed_label || chain.bed.name || chain.bed.id,
      room_id: chain.room.id,
      room: chain.room.room_number || chain.room.name || chain.room.id,
      room_type: chain.room.room_type || null,
    });

    const results = [];

    for (const pair of pairs) {
      const pairResult = {
        resident_a_id: pair?.resident_a_id,
        resident_b_id: pair?.resident_b_id,
        status: 'skipped',
        warnings: [],
        error: null,
      };

      try {
        const aId = pair?.resident_a_id;
        const bId = pair?.resident_b_id;
        if (!aId || !bId) {
          pairResult.error = 'Both resident_a_id and resident_b_id are required';
          results.push(pairResult);
          continue;
        }
        if (aId === bId) {
          pairResult.error = 'resident_a_id and resident_b_id must be different';
          results.push(pairResult);
          continue;
        }

        // Load both residents.
        const [resA, resB] = await Promise.all([
          base44.asServiceRole.entities.Resident.filter({ id: aId }).then((r) => r[0]),
          base44.asServiceRole.entities.Resident.filter({ id: bId }).then((r) => r[0]),
        ]);
        if (!resA) { pairResult.error = `Resident ${aId} not found`; results.push(pairResult); continue; }
        if (!resB) { pairResult.error = `Resident ${bId} not found`; results.push(pairResult); continue; }

        // Exactly one active assignment each.
        const aAssignments = activeByResident[aId] || [];
        const bAssignments = activeByResident[bId] || [];
        if (aAssignments.length === 0) {
          pairResult.error = `${residentName(resA)} has no active assignment`; results.push(pairResult); continue;
        }
        if (aAssignments.length > 1) {
          pairResult.error = `${residentName(resA)} has multiple active assignments (ambiguous)`; results.push(pairResult); continue;
        }
        if (bAssignments.length === 0) {
          pairResult.error = `${residentName(resB)} has no active assignment`; results.push(pairResult); continue;
        }
        if (bAssignments.length > 1) {
          pairResult.error = `${residentName(resB)} has multiple active assignments (ambiguous)`; results.push(pairResult); continue;
        }
        const assignA = aAssignments[0];
        const assignB = bAssignments[0];

        // Resolve both chains.
        const chainA = resolveChain(assignA);
        if (chainA.error) { pairResult.error = `Resident A: ${chainA.error}`; results.push(pairResult); continue; }
        const chainB = resolveChain(assignB);
        if (chainB.error) { pairResult.error = `Resident B: ${chainB.error}`; results.push(pairResult); continue; }

        // Same facility — otherwise this would be a transfer, not a correction.
        if (chainA.facility.id !== chainB.facility.id) {
          pairResult.error =
            `Cross-facility move (${chainA.facility.name} → ${chainB.facility.name}) is a transfer, not a correction — rejected`;
          results.push(pairResult);
          continue;
        }

        // ── Before-state ──────────────────────────────────────────────────
        const beforeA = placementSnapshot(chainA);
        const beforeB = placementSnapshot(chainB);
        pairResult.resident_a = { name: residentName(resA), gender: resA.gender || null, before: beforeA };
        pairResult.resident_b = { name: residentName(resB), gender: resB.gender || null, before: beforeB };

        // After the swap, A lives in B's room and vice versa.
        const afterA = placementSnapshot(chainB);
        const afterB = placementSnapshot(chainA);
        pairResult.resident_a.after = afterA;
        pairResult.resident_b.after = afterB;

        // ── Final-state validation (delta-aware, affected rooms only) ─────
        // Affected rooms = the (one or two) distinct rooms involved in the swap.
        const affectedRoomIds = [...new Set([chainA.room.id, chainB.room.id])];

        // Build BEFORE and AFTER occupant lists for each affected room from the
        // live active-assignment set, applying the swap to the projected (AFTER)
        // view. A bed swap is occupant-count-neutral per room, so capacity can
        // only be violated if it was already violated (→ warning, never block).
        let blockingError = null;
        for (const roomId of affectedRoomIds) {
          const room = roomMap[roomId];
          const roomType = room.room_type || null;
          const roomLabel = room.room_number || room.name || room.id;
          const capacity = typeof room.capacity === 'number' ? room.capacity : null;

          // Occupants BEFORE: residents whose active assignment's bed is in this room.
          const beforeOccupants = allActiveAssignments
            .filter((a) => {
              const bed = bedMap[a.bed_id];
              return bed && bed.room_id === roomId;
            })
            .map((a) => {
              if (a.resident_id === aId) return { id: aId, gender: resA.gender };
              if (a.resident_id === bId) return { id: bId, gender: resB.gender };
              return { id: a.resident_id, gender: null }; // gender unknown for third parties
            });

          // Occupants AFTER: apply the swap. A leaves chainA.room / enters chainB.room; B vice versa.
          const afterOccupants = beforeOccupants
            .filter((o) => {
              if (o.id === aId && roomId === chainA.room.id) return false; // A leaves its old room
              if (o.id === bId && roomId === chainB.room.id) return false; // B leaves its old room
              return true;
            })
            .slice();
          if (roomId === chainB.room.id) afterOccupants.push({ id: aId, gender: resA.gender }); // A enters B's room
          if (roomId === chainA.room.id) afterOccupants.push({ id: bId, gender: resB.gender }); // B enters A's room

          // Capacity: warn on pre-existing/projected over-capacity, never block (count-neutral).
          if (capacity !== null && afterOccupants.length > capacity) {
            pairResult.warnings.push(
              `Room ${roomLabel} is over capacity (${afterOccupants.length}/${capacity}) — pre-existing, not caused by this swap`
            );
          }

          // Unambiguous male/female mismatch: block only if the swap CREATES or WORSENS it.
          const sevBefore = mismatchSeverity(beforeOccupants, roomType);
          const sevAfter = mismatchSeverity(afterOccupants, roomType);
          if (sevAfter > sevBefore) {
            blockingError =
              `Swap would create a gender violation in room ${roomLabel} (${roomType}): ` +
              `${sevAfter} mismatched occupant(s) after vs ${sevBefore} before`;
            break;
          } else if (sevAfter > 0) {
            pairResult.warnings.push(
              `Room ${roomLabel} (${roomType}) has a pre-existing gender mismatch (${sevAfter} occupant(s)) ` +
              `that this swap leaves unchanged — flag for separate cleanup`
            );
          }

          // Gender 'other' in a gendered shared room: warn prominently, never block.
          for (const o of afterOccupants) {
            if (o.id === aId || o.id === bId) {
              if (isOtherGenderInGenderedRoom(o.gender, roomType)) {
                const who = o.id === aId ? residentName(resA) : residentName(resB);
                pairResult.warnings.push(
                  `REVIEW: ${who} has gender 'other' and would occupy gendered room ${roomLabel} (${roomType}) — allowed but needs human review`
                );
              }
            }
          }
        }

        if (blockingError) {
          pairResult.error = blockingError;
          results.push(pairResult);
          continue;
        }

        // ── Dry run: report what WOULD happen, mutate nothing ─────────────
        if (dryRun) {
          pairResult.status = 'would_swap';
          // Recompute room occupancy as it would stand after the swap (count-neutral).
          pairResult.occupancy = {};
          for (const roomId of affectedRoomIds) {
            const room = roomMap[roomId];
            const label = room.room_number || room.name || room.id;
            const count = allActiveAssignments.filter((a) => {
              const bed = bedMap[a.bed_id];
              return bed && bed.room_id === roomId;
            }).length;
            pairResult.occupancy[label] =
              `${count}/${typeof room.capacity === 'number' ? room.capacity : '?'}`;
          }
          results.push(pairResult);
          continue;
        }

        // ── Perform the swap (atomic mutual exchange of bed_id) ───────────
        // No bedConflictGuard exists, so a direct two-write exchange is safe.
        // Wrapped in try/rollback: if the second write fails, restore the first.
        const origBedA = assignA.bed_id;
        const origBedB = assignB.bed_id;
        try {
          await base44.asServiceRole.entities.Assignment.update(assignA.id, { bed_id: origBedB });
          try {
            await base44.asServiceRole.entities.Assignment.update(assignB.id, { bed_id: origBedA });
          } catch (innerErr) {
            // Roll back A so we never leave a half-applied swap.
            await base44.asServiceRole.entities.Assignment.update(assignA.id, { bed_id: origBedA });
            throw new Error(`second assignment update failed (rolled back): ${innerErr.message}`);
          }
        } catch (swapErr) {
          pairResult.error = `Swap failed: ${swapErr.message}`;
          results.push(pairResult);
          continue;
        }

        // From here the bed swap has SUCCEEDED. Any further failure must be
        // surfaced (warning + error), never swallowed — a stale snapshot or
        // occupancy must never be silent.
        pairResult.status = 'swapped';

        // ── Occupancy reconciliation (recompute defensively) ─────────────
        // Net change is zero (both beds stay occupied), but recompute the two
        // beds' status from the active-assignment set to be safe.
        //   reconErrors → escalate to pairResult.error (stale state must never be
        //                 silent): snapshot updates + occupancy.
        //   softWarnings → warning only (e.g. the sync invoke, a no-op within the
        //                  same facility).
        const reconErrors = [];
        const softWarnings = [];
        try {
          const occupiedBedIds = new Set(
            allActiveAssignments.map((a) => {
              if (a.id === assignA.id) return origBedB; // A now holds B's old bed
              if (a.id === assignB.id) return origBedA; // B now holds A's old bed
              return a.bed_id;
            })
          );
          for (const bedId of [origBedA, origBedB]) {
            const bed = bedMap[bedId];
            const shouldBe = occupiedBedIds.has(bedId) ? 'occupied' : 'vacant';
            if (bed && bed.status !== shouldBe) {
              await base44.asServiceRole.entities.Bed.update(bedId, { status: shouldBe });
            }
          }
        } catch (occErr) {
          reconErrors.push(`occupancy reconciliation failed: ${occErr.message}`);
        }

        // ── Sync denormalized fields for BOTH residents ──────────────────
        // syncResidentFromAssignment re-derives assigned_facility_id + llc_id
        // (no-op within the same facility, but satisfies the contract + guards
        // drift). It does NOT update bed/room snapshots, so we set those directly.
        const syncOne = async (residentId, newBedId, newRoomId, label) => {
          try {
            await base44.asServiceRole.functions.invoke('syncResidentFromAssignment', {
              resident_id: residentId,
              bed_id: newBedId,
            });
          } catch (syncErr) {
            // No-op within the same facility, so a failure here is non-critical → warning only.
            softWarnings.push(`${label}: syncResidentFromAssignment failed (non-critical, same-facility no-op): ${syncErr.message}`);
          }
          // Snapshot update — per requirement, a failure here is surfaced, not swallowed.
          try {
            await base44.asServiceRole.entities.Resident.update(residentId, {
              assigned_bed_id: newBedId,
              assigned_room_id: newRoomId,
            });
          } catch (snapErr) {
            reconErrors.push(`${label}: resident snapshot update (assigned_bed_id/assigned_room_id) failed — STALE SNAPSHOT: ${snapErr.message}`);
          }
        };
        await syncOne(aId, origBedB, chainB.room.id, residentName(resA));
        await syncOne(bId, origBedA, chainA.room.id, residentName(resB));

        if (softWarnings.length > 0) {
          pairResult.warnings.push(...softWarnings);
        }
        if (reconErrors.length > 0) {
          // The bed swap stands, but a snapshot/occupancy write failed — surface
          // it as both a warning and an error so a stale snapshot is never silent.
          pairResult.warnings.push(...reconErrors);
          pairResult.error = `Swap applied but post-swap reconciliation had issues (stale state possible): ${reconErrors.join('; ')}`;
        }

        // Recompute affected-room occupancy for the report.
        pairResult.occupancy = {};
        const occupiedAfter = allActiveAssignments.map((a) => {
          if (a.id === assignA.id) return { ...a, bed_id: origBedB };
          if (a.id === assignB.id) return { ...a, bed_id: origBedA };
          return a;
        });
        for (const roomId of affectedRoomIds) {
          const room = roomMap[roomId];
          const label = room.room_number || room.name || room.id;
          const count = occupiedAfter.filter((a) => {
            const bed = bedMap[a.bed_id];
            return bed && bed.room_id === roomId;
          }).length;
          pairResult.occupancy[label] =
            `${count}/${typeof room.capacity === 'number' ? room.capacity : '?'}`;
        }

        results.push(pairResult);
      } catch (pairErr) {
        pairResult.error = `Unexpected error: ${pairErr.message}`;
        results.push(pairResult);
      }
    }

    const swapped = results.filter((r) => r.status === 'swapped').length;
    const wouldSwap = results.filter((r) => r.status === 'would_swap').length;
    const failed = results.filter((r) => r.error && r.status !== 'swapped').length;

    return Response.json({
      success: true,
      dry_run: dryRun,
      pairs_total: pairs.length,
      pairs_swapped: swapped,
      pairs_would_swap: wouldSwap,
      pairs_failed: failed,
      results,
    });
  } catch (err) {
    return Response.json({ error: err.message }, { status: 500 });
  }
});
