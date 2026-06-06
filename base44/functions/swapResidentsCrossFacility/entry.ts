/**
 * swapResidentsCrossFacility — CROSS-FACILITY resident swap (data correction +
 * like-for-like trade). Two residents in DIFFERENT facilities (often different
 * LLCs) trade beds. Unlike swapResidentBedAssignments (same-facility, no
 * billing), this REUSES the existing transfer billing logic.
 *
 * REUSE, DON'T REIMPLEMENT
 *   - Billing: invokes generateTransferFinalInvoice (idempotent, derives the
 *     OLD facility's LLC from old_facility_id + historical assignments). We
 *     never touch invoice logic, and its known invoice-number bug is out of
 *     scope here (invoke only).
 *   - Denormalized sync: invokes syncResidentFromAssignment.
 *   - The close/open assignment mutations mirror the live TransferDialog
 *     (close old → open new). There is no backend transfer orchestrator to call,
 *     so those plain entity ops are replicated here. BillingProfiles are
 *     resident-level and persist — never cloned, closed, or modified.
 *
 * PHASE ORDERING (approved): validate → close BOTH → open BOTH (cross-pointed)
 *   → fire BOTH final invoices → sync BOTH → audit + compliance follow-ups.
 *   Invoices fire ONLY after both placements succeed, so a structural failure
 *   rolls back with ZERO invoices cut.
 *
 * INVOKE FLAVOR
 *   Sub-functions are invoked via the request-authed `base44.functions.invoke`
 *   (NOT asServiceRole.functions.invoke, which 422s since the April platform
 *   issue). Entity CRUD uses asServiceRole.
 *
 * PAYLOAD
 *   {
 *     pairs: [{ resident_a_id, resident_b_id }, ...],
 *     transfer_date?: "YYYY-MM-DD",   // effective swap date; default = today (local)
 *     dry_run?: boolean               // default TRUE — must pass false to write
 *   }
 *
 * Returns a before/after report per pair. Pairs are independent.
 */
import { createClientFromRequest } from 'npm:@base44/sdk@0.8.25';

// ── canSwapCrossFacility — OWN predicate, independently tunable (separate from
//    canSwapBeds). Defaults to the same six roles for now; will likely tighten
//    when the UI ships. When a UI is added, mirror this in src/lib/permissions.js. ─
async function getFunctionalRole(base44, email) {
  try {
    const a = await base44.asServiceRole.entities.FunctionalAssignment.filter({ user_email: email });
    return a?.[0]?.assigned_role || null;
  } catch { return null; }
}
function canSwapCrossFacility(functionalRole, platformRole) {
  if (functionalRole === "app_manager" ||
      functionalRole === "it_department" ||
      functionalRole === "executive_director" ||
      functionalRole === "office_manager" ||
      functionalRole === "accounting_manager" ||
      functionalRole === "resident_services_coordinator") return true;
  if (!functionalRole && platformRole === "admin") return true;
  return false;
}

// ── Date helpers (local-date strings, matching generateTransferFinalInvoice) ──
function toLocalDateStr(d) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${dd}`;
}
function parseLocalDate(s) {
  const [y, m, d] = s.split('-').map(Number);
  return new Date(y, m - 1, d);
}
function subtractDays(s, n) {
  const d = parseLocalDate(s);
  d.setDate(d.getDate() - n);
  return toLocalDateStr(d);
}

// ── Gender / room-type compatibility (mirrors swapResidentBedAssignments) ─────
function isUnambiguousMismatch(gender, roomType) {
  if (roomType === 'shared_male') return gender === 'female';
  if (roomType === 'shared_female') return gender === 'male';
  return false;
}
function isOtherGenderInGenderedRoom(gender, roomType) {
  return gender === 'other' && (roomType === 'shared_male' || roomType === 'shared_female');
}
function mismatchSeverity(occupants, roomType) {
  return occupants.filter((o) => isUnambiguousMismatch(o.gender, roomType)).length;
}

const residentName = (r) =>
  (r?.full_name || `${r?.first_name || ''} ${r?.last_name || ''}`.trim() || r?.name || r?.id || 'unknown');

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me();
    if (!user) return Response.json({ error: 'Unauthorized' }, { status: 401 });
    const functionalRole = await getFunctionalRole(base44, user.email);
    if (!canSwapCrossFacility(functionalRole, user.role)) {
      return Response.json({ error: 'Forbidden' }, { status: 403 });
    }

    const body = await req.json().catch(() => ({}));
    const pairs = Array.isArray(body.pairs) ? body.pairs : [];
    const dryRun = body.dry_run !== false; // default true
    const transferDate = body.transfer_date || toLocalDateStr(new Date());
    const yesterday = subtractDays(transferDate, 1); // last day at old facility
    if (pairs.length === 0) {
      return Response.json({ error: 'pairs (non-empty array) required' }, { status: 400 });
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(transferDate)) {
      return Response.json({ error: 'transfer_date must be YYYY-MM-DD' }, { status: 400 });
    }

    // Reference data (whole batch).
    const [beds, rooms, facilities, payerAliases] = await Promise.all([
      base44.asServiceRole.entities.Bed.list('', 10000),
      base44.asServiceRole.entities.Room.list('', 10000),
      base44.asServiceRole.entities.Facility.list('', 10000),
      base44.asServiceRole.entities.PayerAlias.list('', 10000),
    ]);
    const bedMap = Object.fromEntries(beds.map((b) => [b.id, b]));
    const roomMap = Object.fromEntries(rooms.map((r) => [r.id, r]));
    const facilityMap = Object.fromEntries(facilities.map((f) => [f.id, f]));
    const aliasMap = Object.fromEntries(payerAliases.map((a) => [a.id, a]));

    const allActiveAssignments = (
      await base44.asServiceRole.entities.Assignment.filter({ status: 'active' })
    ).filter((a) => !a.end_date);
    const activeByResident = {};
    for (const a of allActiveAssignments) (activeByResident[a.resident_id] ||= []).push(a);

    const resolveChain = (assignment) => {
      const bed = bedMap[assignment.bed_id];
      if (!bed) return { error: `Bed ${assignment.bed_id} not found` };
      const room = roomMap[bed.room_id];
      if (!room) return { error: `Room ${bed.room_id} not found` };
      const facility = facilityMap[room.facility_id];
      if (!facility) return { error: `Facility ${room.facility_id} not found` };
      return { bed, room, facility };
    };
    const snapshot = (chain) => ({
      bed_id: chain.bed.id,
      bed_label: chain.bed.bed_label || chain.bed.name || chain.bed.id,
      room_id: chain.room.id,
      room: chain.room.room_number || chain.room.name || chain.room.id,
      room_type: chain.room.room_type || null,
      facility_id: chain.facility.id,
      facility: chain.facility.name,
    });

    // Read-only prediction of which final invoices WOULD fire — mirrors the
    // top-level decision in generateTransferFinalInvoice (prepaid/calendar skip,
    // usage_based fires) WITHOUT computing amounts. Labeled predicted-only.
    const predictInvoices = async (residentId) => {
      const profiles = await base44.asServiceRole.entities.BillingProfile.filter({
        resident_id: residentId, status: 'active',
      });
      const out = [];
      for (const p of profiles) {
        const alias = p.payer_alias_id ? aliasMap[p.payer_alias_id] : null;
        const payer = alias?.alias || p.payer_name || '(unknown payer)';
        if (alias?.prepaid === true) {
          out.push({ payer, would_fire: false, reason: 'prepaid — already billed in advance' });
        } else if (alias?.billing_type === 'calendar_based') {
          out.push({ payer, would_fire: false, reason: 'calendar_based without prepaid — skipped for manual review' });
        } else if (alias?.billing_type === 'usage_based') {
          out.push({ payer, would_fire: true, reason: 'usage_based arrears — final invoice would generate' });
        } else {
          out.push({ payer, would_fire: false, reason: `unresolved/unknown billing_type for alias "${payer}"` });
        }
      }
      return out;
    };

    const results = [];

    for (const pair of pairs) {
      const pr = {
        resident_a_id: pair?.resident_a_id,
        resident_b_id: pair?.resident_b_id,
        transfer_date: transferDate,
        status: 'skipped',
        warnings: [],
        error: null,
      };

      try {
        const aId = pair?.resident_a_id;
        const bId = pair?.resident_b_id;
        if (!aId || !bId) { pr.error = 'Both resident_a_id and resident_b_id are required'; results.push(pr); continue; }
        if (aId === bId) { pr.error = 'resident_a_id and resident_b_id must be different'; results.push(pr); continue; }

        const [resA, resB] = await Promise.all([
          base44.asServiceRole.entities.Resident.filter({ id: aId }).then((r) => r[0]),
          base44.asServiceRole.entities.Resident.filter({ id: bId }).then((r) => r[0]),
        ]);
        if (!resA) { pr.error = `Resident ${aId} not found`; results.push(pr); continue; }
        if (!resB) { pr.error = `Resident ${bId} not found`; results.push(pr); continue; }

        const aAssigns = activeByResident[aId] || [];
        const bAssigns = activeByResident[bId] || [];
        if (aAssigns.length === 0) { pr.error = `${residentName(resA)} has no active assignment`; results.push(pr); continue; }
        if (aAssigns.length > 1) { pr.error = `${residentName(resA)} has multiple active assignments (ambiguous)`; results.push(pr); continue; }
        if (bAssigns.length === 0) { pr.error = `${residentName(resB)} has no active assignment`; results.push(pr); continue; }
        if (bAssigns.length > 1) { pr.error = `${residentName(resB)} has multiple active assignments (ambiguous)`; results.push(pr); continue; }
        const assignA = aAssigns[0];
        const assignB = bAssigns[0];

        const chainA = resolveChain(assignA);
        if (chainA.error) { pr.error = `Resident A: ${chainA.error}`; results.push(pr); continue; }
        const chainB = resolveChain(assignB);
        if (chainB.error) { pr.error = `Resident B: ${chainB.error}`; results.push(pr); continue; }

        // MUST be different facilities — same-facility is a correction, not a swap.
        if (chainA.facility.id === chainB.facility.id) {
          pr.error = `Both residents are in the same facility (${chainA.facility.name}) — use swapResidentBedAssignments for a same-facility correction`;
          results.push(pr);
          continue;
        }

        const beforeA = snapshot(chainA);
        const beforeB = snapshot(chainB);
        const afterA = snapshot(chainB); // A lands in B's bed/room/facility
        const afterB = snapshot(chainA);
        pr.resident_a = { name: residentName(resA), gender: resA.gender || null, before: beforeA, after: afterA };
        pr.resident_b = { name: residentName(resB), gender: resB.gender || null, before: beforeB, after: afterB };

        // ── Final-state gender/room_type/capacity validation (delta-aware) ──
        // Affected rooms = the two old rooms; each receives the other resident.
        const affectedRoomIds = [...new Set([chainA.room.id, chainB.room.id])];
        let blockingError = null;
        for (const roomId of affectedRoomIds) {
          const room = roomMap[roomId];
          const roomType = room.room_type || null;
          const roomLabel = room.room_number || room.name || room.id;
          const capacity = typeof room.capacity === 'number' ? room.capacity : null;

          const beforeOccupants = allActiveAssignments
            .filter((a) => { const bed = bedMap[a.bed_id]; return bed && bed.room_id === roomId; })
            .map((a) => {
              if (a.resident_id === aId) return { id: aId, gender: resA.gender };
              if (a.resident_id === bId) return { id: bId, gender: resB.gender };
              return { id: a.resident_id, gender: null };
            });
          const afterOccupants = beforeOccupants
            .filter((o) => {
              if (o.id === aId && roomId === chainA.room.id) return false;
              if (o.id === bId && roomId === chainB.room.id) return false;
              return true;
            })
            .slice();
          if (roomId === chainB.room.id) afterOccupants.push({ id: aId, gender: resA.gender });
          if (roomId === chainA.room.id) afterOccupants.push({ id: bId, gender: resB.gender });

          if (capacity !== null && afterOccupants.length > capacity) {
            pr.warnings.push(`Room ${roomLabel} (${chainA.room.id === roomId ? beforeA.facility : beforeB.facility}) is over capacity (${afterOccupants.length}/${capacity}) — pre-existing, not caused by this swap`);
          }
          const sevBefore = mismatchSeverity(beforeOccupants, roomType);
          const sevAfter = mismatchSeverity(afterOccupants, roomType);
          if (sevAfter > sevBefore) {
            blockingError = `Swap would create a gender violation in room ${roomLabel} (${roomType}): ${sevAfter} mismatched occupant(s) after vs ${sevBefore} before`;
            break;
          } else if (sevAfter > 0) {
            pr.warnings.push(`Room ${roomLabel} (${roomType}) has a pre-existing gender mismatch (${sevAfter} occupant(s)) that this swap leaves unchanged — flag for separate cleanup`);
          }
          for (const o of afterOccupants) {
            if ((o.id === aId || o.id === bId) && isOtherGenderInGenderedRoom(o.gender, roomType)) {
              const who = o.id === aId ? residentName(resA) : residentName(resB);
              pr.warnings.push(`REVIEW: ${who} has gender 'other' and would occupy gendered room ${roomLabel} (${roomType}) — allowed but needs human review`);
            }
          }
        }
        if (blockingError) { pr.error = blockingError; results.push(pr); continue; }

        // Occupancy snapshot (count-neutral per room).
        pr.occupancy = {};
        for (const roomId of affectedRoomIds) {
          const room = roomMap[roomId];
          const label = `${facilityMap[room.facility_id]?.name || '?'} / Room ${room.room_number || room.name || room.id}`;
          const count = allActiveAssignments.filter((a) => { const bed = bedMap[a.bed_id]; return bed && bed.room_id === roomId; }).length;
          pr.occupancy[label] = `${count}/${typeof room.capacity === 'number' ? room.capacity : '?'}`;
        }

        // Predicted final invoices (read-only, both residents).
        pr.predicted_invoices = {
          note: 'PREDICTED ONLY — exact invoice numbers/amounts are computed at execution by generateTransferFinalInvoice.',
          [`${residentName(resA)} @ ${beforeA.facility}`]: await predictInvoices(aId),
          [`${residentName(resB)} @ ${beforeB.facility}`]: await predictInvoices(bId),
        };

        // ── DRY RUN: report only, no mutations ─────────────────────────────
        if (dryRun) {
          pr.status = 'would_swap';
          results.push(pr);
          continue;
        }

        // ════════════════════ LIVE EXECUTION ════════════════════
        // undo[] holds reversers for structural mutations (phases 1-2). They run
        // in REVERSE on a structural failure, before any invoice has fired.
        const undo = [];
        const rollback = async () => {
          const rbErrors = [];
          for (let i = undo.length - 1; i >= 0; i--) {
            try { await undo[i](); } catch (e) { rbErrors.push(e?.message || String(e)); }
          }
          return rbErrors;
        };

        const origA = { end_date: assignA.end_date ?? null, status: assignA.status };
        const origB = { end_date: assignB.end_date ?? null, status: assignB.status };
        const aBedId = chainA.bed.id;
        const bBedId = chainB.bed.id;
        const aBedStatus = chainA.bed.status ?? 'occupied';
        const bBedStatus = chainB.bed.status ?? 'occupied';

        try {
          // ── PHASE 1: close BOTH old assignments + free BOTH old beds ──────
          await base44.asServiceRole.entities.Assignment.update(assignA.id, { end_date: yesterday, status: 'completed' });
          undo.push(() => base44.asServiceRole.entities.Assignment.update(assignA.id, { end_date: origA.end_date, status: origA.status }));
          await base44.asServiceRole.entities.Bed.update(aBedId, { status: 'vacant' });
          undo.push(() => base44.asServiceRole.entities.Bed.update(aBedId, { status: aBedStatus }));

          await base44.asServiceRole.entities.Assignment.update(assignB.id, { end_date: yesterday, status: 'completed' });
          undo.push(() => base44.asServiceRole.entities.Assignment.update(assignB.id, { end_date: origB.end_date, status: origB.status }));
          await base44.asServiceRole.entities.Bed.update(bBedId, { status: 'vacant' });
          undo.push(() => base44.asServiceRole.entities.Bed.update(bBedId, { status: bBedStatus }));

          // ── PHASE 2: open BOTH new assignments cross-pointed + occupy ─────
          const newA = await base44.asServiceRole.entities.Assignment.create({
            resident_id: aId, bed_id: bBedId, start_date: transferDate, status: 'active',
          });
          undo.push(() => base44.asServiceRole.entities.Assignment.delete(newA.id));
          await base44.asServiceRole.entities.Bed.update(bBedId, { status: 'occupied' });
          undo.push(() => base44.asServiceRole.entities.Bed.update(bBedId, { status: 'vacant' }));

          const newB = await base44.asServiceRole.entities.Assignment.create({
            resident_id: bId, bed_id: aBedId, start_date: transferDate, status: 'active',
          });
          undo.push(() => base44.asServiceRole.entities.Assignment.delete(newB.id));
          await base44.asServiceRole.entities.Bed.update(aBedId, { status: 'occupied' });
          undo.push(() => base44.asServiceRole.entities.Bed.update(aBedId, { status: 'vacant' }));

          pr.new_assignment_ids = { [aId]: newA.id, [bId]: newB.id };
        } catch (structErr) {
          // Structural failure BEFORE any invoice — roll back cleanly.
          const rbErrors = await rollback();
          if (rbErrors.length > 0) {
            pr.status = 'inconsistent';
            pr.error = `CRITICAL: structural step failed (${structErr.message}) AND rollback failed (${rbErrors.join('; ')}). Manual recovery required.`;
            pr.rollback_errors = rbErrors;
            // Surface in-app so it is not buried in the response.
            try {
              await base44.asServiceRole.entities.ResidentAlert.create({
                resident_id: aId, alert_type: 'compliance',
                label: `⚠ Cross-facility swap left data INCONSISTENT — manual recovery needed`,
                start_date: transferDate, is_active: true,
                notes: pr.error,
              });
            } catch (_) { /* best effort */ }
          } else {
            pr.status = 'reverted';
            pr.error = `Structural step failed; fully rolled back, zero invoices cut: ${structErr.message}`;
          }
          results.push(pr);
          continue;
        }

        // From here both placements SUCCEEDED. We do NOT roll back the swap for
        // invoice/sync/audit failures — they are surfaced loudly with retry payloads.
        pr.status = 'swapped';
        const followUpErrors = [];

        // ── PHASE 3: fire BOTH final invoices (reused, idempotent, LOUD) ────
        pr.invoice_results = {};
        for (const [rid, oldFacId, who] of [[aId, beforeA.facility_id, residentName(resA)], [bId, beforeB.facility_id, residentName(resB)]]) {
          const retryPayload = { resident_id: rid, old_facility_id: oldFacId, transfer_date: transferDate };
          try {
            const res = await base44.functions.invoke('generateTransferFinalInvoice', retryPayload);
            const payload = res?.data || res;
            if (payload?.error) throw new Error(payload.error);
            pr.invoice_results[who] = payload;
          } catch (e) {
            const msg = e?.response?.data?.error || e?.message || String(e);
            pr.invoice_results[who] = { error: msg, retry_payload: retryPayload };
            followUpErrors.push(`final invoice for ${who} FAILED (idempotent retry: generateTransferFinalInvoice ${JSON.stringify(retryPayload)}): ${msg}`);
          }
        }

        // ── PHASE 4: sync denormalized fields for BOTH ─────────────────────
        for (const [rid, newBedId, newRoomId, who] of [
          [aId, bBedId, chainB.room.id, residentName(resA)],
          [bId, aBedId, chainA.room.id, residentName(resB)],
        ]) {
          const retryPayload = { resident_id: rid, bed_id: newBedId };
          try {
            const res = await base44.functions.invoke('syncResidentFromAssignment', retryPayload);
            const payload = res?.data || res;
            if (payload?.error) throw new Error(payload.error);
          } catch (e) {
            const msg = e?.response?.data?.error || e?.message || String(e);
            followUpErrors.push(`syncResidentFromAssignment for ${who} FAILED (retry: ${JSON.stringify(retryPayload)}): ${msg}`);
          }
          // Snapshot fields (sync does not set these) — surface failure, never swallow.
          try {
            await base44.asServiceRole.entities.Resident.update(rid, { assigned_bed_id: newBedId, assigned_room_id: newRoomId });
          } catch (e) {
            followUpErrors.push(`${who}: resident snapshot update (assigned_bed_id/assigned_room_id) FAILED — STALE SNAPSHOT: ${e?.message || e}`);
          }
        }

        // ── PHASE 5: audit (MoveHistory) + compliance follow-ups (ResidentAlert) ─
        pr.follow_ups_created = [];
        const auditAndFollowUps = async (rid, fromFacId, toFac, who) => {
          try {
            await base44.asServiceRole.entities.MoveHistory.create({
              resident_id: rid, from_facility_id: fromFacId || null, to_facility_id: toFac.facility_id,
              move_in_date: transferDate, transfer_type: 'cross_facility_swap',
            });
          } catch (e) { followUpErrors.push(`${who}: MoveHistory create failed: ${e?.message || e}`); }

          // Three plain, human-resolved compliance reminders (NOT sba_conversion_overdue/SystemAlert;
          // sba_received_at and wrap-packet/MC-conversion state are intentionally untouched).
          const alerts = [
            {
              label: `Revised SBA required — resident moved to ${toFac.facility}`,
              notes: `Cross-facility swap on ${transferDate}: resident now resides at ${toFac.facility}. Obtain a revised SBA reflecting the new facility/address, then upload it and resolve this reminder. (Address change is not a first-class document type — human-resolved reminder.)`,
            },
            {
              label: `Program-funding POC update required — new facility ${toFac.facility}`,
              notes: `Cross-facility swap on ${transferDate}: update the program-funding Plan of Care for the new facility. (POC is not a first-class document type in this system — human-resolved reminder.)`,
            },
            {
              label: `New-facility documentation review — ${toFac.facility}`,
              notes: `Cross-facility swap on ${transferDate}: review/obtain any documentation required for placement at ${toFac.facility} (new address). (Address-change documentation is not a first-class type — human-resolved reminder.)`,
            },
          ];
          for (const al of alerts) {
            try {
              await base44.asServiceRole.entities.ResidentAlert.create({
                resident_id: rid, alert_type: 'compliance', label: al.label,
                start_date: transferDate, is_active: true, notes: al.notes,
              });
              pr.follow_ups_created.push(`${who}: ${al.label}`);
            } catch (e) {
              followUpErrors.push(`${who}: compliance alert "${al.label}" failed: ${e?.message || e}`);
            }
          }
        };
        await auditAndFollowUps(aId, beforeA.facility_id, afterA, residentName(resA));
        await auditAndFollowUps(bId, beforeB.facility_id, afterB, residentName(resB));

        if (followUpErrors.length > 0) {
          pr.warnings.push(...followUpErrors);
          pr.status = 'swapped_with_followup_errors';
          pr.error = `Swap APPLIED, but post-swap steps had issues (invoices/sync/audit may need attention — see warnings for idempotent retry payloads): ${followUpErrors.length} issue(s)`;
        }

        results.push(pr);
      } catch (pairErr) {
        pr.error = `Unexpected error: ${pairErr?.message || pairErr}`;
        results.push(pr);
      }
    }

    const count = (s) => results.filter((r) => r.status === s).length;
    return Response.json({
      success: true,
      dry_run: dryRun,
      transfer_date: transferDate,
      pairs_total: pairs.length,
      pairs_would_swap: count('would_swap'),
      pairs_swapped: count('swapped'),
      pairs_swapped_with_followup_errors: count('swapped_with_followup_errors'),
      pairs_reverted: count('reverted'),
      pairs_inconsistent: count('inconsistent'),
      pairs_skipped: count('skipped'),
      results,
    });
  } catch (err) {
    return Response.json({ error: err?.message || String(err) }, { status: 500 });
  }
});
