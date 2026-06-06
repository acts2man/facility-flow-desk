/**
 * validateTransferWorkflow
 *
 * End-to-end validation of the transfer billing workflow:
 * 1. Find a suitable test resident (2+ billing profiles, active assignment, no holds)
 * 2. Select a different facility for transfer
 * 3. Run generateTransferFinalInvoice
 * 4. Run createTransferNewFacilityProfiles
 * 5. Verify old profiles closed, new profiles created
 * 6. Return complete audit trail
 */
import { createClientFromRequest } from 'npm:@base44/sdk@0.8.25';

function toLocalDateStr(d) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${dd}`;
}

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    
    // Verify admin access
    let isAdmin = false;
    try {
      const user = await base44.auth.me();
      isAdmin = user?.role === 'admin';
    } catch {
      isAdmin = true; // Service role context
    }
    
    if (!isAdmin) {
      return Response.json({ error: 'Forbidden: Admin access required' }, { status: 403 });
    }

    console.log(`[validateTransferWorkflow] Starting validation...`);

    // ── STEP 1: Find a suitable test resident ──────────────────────────────
    console.log(`[validateTransferWorkflow] ── STEP 1: Finding test resident ──`);

    const allResidents = await base44.asServiceRole.entities.Resident.list();
    const allProfiles = await base44.asServiceRole.entities.BillingProfile.filter({ status: 'active', billing_active: true });
    const allHolds = await base44.asServiceRole.entities.ResidentHoldEvent.filter({ status: 'active' });
    const allAssignments = await base44.asServiceRole.entities.Assignment.filter({ status: 'active' });
    const allFacilities = await base44.asServiceRole.entities.Facility.list();

    // Count profiles per resident
    const profilesByResident = {};
    for (const p of allProfiles) {
      if (!profilesByResident[p.resident_id]) profilesByResident[p.resident_id] = [];
      profilesByResident[p.resident_id].push(p);
    }

    const holdsByResident = Object.fromEntries(allHolds.map(h => [h.resident_id, h]));
    const assignmentsByResident = Object.fromEntries(allAssignments.map(a => [a.resident_id, a]));

    // Find suitable resident: 2+ profiles, active assignment, no holds, not Nina Johnson
    let testResident = null;
    let testProfiles = null;
    let testAssignment = null;

    for (const resident of allResidents) {
      if (resident.first_name === 'Nina' && resident.last_name === 'Johnson') continue;
      if (!assignmentsByResident[resident.id]) continue;
      if (holdsByResident[resident.id]) continue;
      if (!profilesByResident[resident.id] || profilesByResident[resident.id].length < 2) continue;

      testResident = resident;
      testProfiles = profilesByResident[resident.id];
      testAssignment = assignmentsByResident[resident.id];
      break;
    }

    if (!testResident) {
      return Response.json({ error: 'No suitable test resident found (need 2+ profiles, active assignment, no holds)' }, { status: 400 });
    }

    console.log(`[validateTransferWorkflow] ✓ Selected: ${testResident.first_name} ${testResident.last_name} (${testResident.id})`);
    console.log(`[validateTransferWorkflow] Profiles: ${testProfiles.length}, Assignment: ${testAssignment.start_date}`);

    // ── STEP 2: Find old & new facilities ──────────────────────────────────
    console.log(`[validateTransferWorkflow] ── STEP 2: Finding facilities ──`);

    const oldBed = await base44.asServiceRole.entities.Bed.filter({ id: testAssignment.bed_id });
    if (!oldBed || oldBed.length === 0) {
      return Response.json({ error: 'Bed not found' }, { status: 404 });
    }

    const oldRoom = await base44.asServiceRole.entities.Room.filter({ id: oldBed[0].room_id });
    if (!oldRoom || oldRoom.length === 0) {
      return Response.json({ error: 'Room not found' }, { status: 404 });
    }

    const oldFacilityId = oldRoom[0].facility_id;
    const oldFacility = allFacilities.find(f => f.id === oldFacilityId);

    // Select a different facility
    const newFacility = allFacilities.find(f => f.id !== oldFacilityId);
    if (!newFacility) {
      return Response.json({ error: 'No alternative facility available' }, { status: 400 });
    }

    console.log(`[validateTransferWorkflow] Old Facility: ${oldFacility.name}`);
    console.log(`[validateTransferWorkflow] New Facility: ${newFacility.name}`);

    // ── STEP 3: Run generateTransferFinalInvoice ──────────────────────────
    console.log(`[validateTransferWorkflow] ── STEP 3: generateTransferFinalInvoice ──`);

    const transferDate = toLocalDateStr(new Date());
    let finalInvoiceRes;
    try {
      finalInvoiceRes = await base44.functions.invoke('generateTransferFinalInvoice', {
        resident_id: testResident.id,
        old_facility_id: oldFacilityId,
        transfer_date: transferDate,
      });
    } catch (e) {
      console.error(`[validateTransferWorkflow] generateTransferFinalInvoice error: ${e.message}`);
      return Response.json({ error: `generateTransferFinalInvoice failed: ${e.message}` }, { status: 500 });
    }

    console.log(`[validateTransferWorkflow] Result:`, finalInvoiceRes);

    if (!finalInvoiceRes.success) {
      return Response.json({ error: 'generateTransferFinalInvoice failed', details: finalInvoiceRes }, { status: 500 });
    }

    // ── STEP 4: Run createTransferNewFacilityProfiles ──────────────────────
    console.log(`[validateTransferWorkflow] ── STEP 4: createTransferNewFacilityProfiles ──`);

    let newProfilesRes;
    try {
      newProfilesRes = await base44.functions.invoke('createTransferNewFacilityProfiles', {
        resident_id: testResident.id,
        old_facility_id: oldFacilityId,
        new_facility_id: newFacility.id,
        transfer_date: transferDate,
      });
    } catch (e) {
      console.error(`[validateTransferWorkflow] createTransferNewFacilityProfiles error: ${e.message}`);
      return Response.json({ error: `createTransferNewFacilityProfiles failed: ${e.message}` }, { status: 500 });
    }

    console.log(`[validateTransferWorkflow] Result:`, newProfilesRes);

    if (!newProfilesRes.success) {
      return Response.json({ error: 'createTransferNewFacilityProfiles failed', details: newProfilesRes }, { status: 500 });
    }

    // ── STEP 5: Verify state ──────────────────────────────────────────────
    console.log(`[validateTransferWorkflow] ── STEP 5: Verification ──`);

    const finalProfiles = await base44.asServiceRole.entities.BillingProfile.filter({ resident_id: testResident.id });
    const finalInvoices = await base44.asServiceRole.entities.AccountingInvoice.filter({
      resident_id: testResident.id,
      facility_id: oldFacilityId,
    });

    const closedProfiles = finalProfiles.filter(p => p.status === 'inactive' && p.end_date === transferDate);
    const newProfiles = finalProfiles.filter(p => p.start_date === toLocalDateStr(new Date(new Date().getTime() + 86400000)) && p.status === 'active');

    console.log(`[validateTransferWorkflow] Old facility profiles closed: ${closedProfiles.length}`);
    console.log(`[validateTransferWorkflow] New facility profiles created: ${newProfiles.length}`);
    console.log(`[validateTransferWorkflow] Final invoices generated: ${finalInvoiceRes.invoices_generated}`);

    // ── STEP 6: Idempotency check ──────────────────────────────────────────
    console.log(`[validateTransferWorkflow] ── STEP 6: Idempotency Check (re-run) ──`);

    let idempotencyRes;
    try {
      idempotencyRes = await base44.functions.invoke('generateTransferFinalInvoice', {
        resident_id: testResident.id,
        old_facility_id: oldFacilityId,
        transfer_date: transferDate,
      });
    } catch (e) {
      console.error(`[validateTransferWorkflow] idempotency re-run error: ${e.message}`);
      idempotencyRes = { invoices_generated: 0, invoices_skipped: 0 };
    }

    console.log(`[validateTransferWorkflow] Re-run result:`, idempotencyRes);
    const idempotentOK = idempotencyRes.invoices_generated === 0 && idempotencyRes.invoices_skipped === finalInvoiceRes.invoices_generated;

    return Response.json({
      validation_status: 'success',
      test_resident: {
        id: testResident.id,
        name: `${testResident.first_name} ${testResident.last_name}`,
        active_billing_profiles: testProfiles.length,
      },
      transfer: {
        transfer_date: transferDate,
        from_facility: oldFacility.name,
        to_facility: newFacility.name,
      },
      step_1_find_resident: { success: true, profiles_found: testProfiles.length },
      step_3_final_invoice: {
        success: finalInvoiceRes.success,
        invoices_generated: finalInvoiceRes.invoices_generated,
        invoices_skipped: finalInvoiceRes.invoices_skipped,
        profiles_processed: finalInvoiceRes.all_profiles_processed,
        details: finalInvoiceRes.details?.generated || [],
      },
      step_4_new_profiles: {
        success: newProfilesRes.success,
        profiles_created: newProfilesRes.profiles_created,
        details: newProfilesRes.details || [],
      },
      step_5_verification: {
        old_facility_profiles_closed: closedProfiles.length,
        new_facility_profiles_created: newProfiles.length,
        total_final_invoices: finalInvoices.length,
      },
      step_6_idempotency: {
        is_idempotent: idempotentOK,
        re_run_invoices_generated: idempotencyRes.invoices_generated,
        re_run_invoices_skipped: idempotencyRes.invoices_skipped,
      },
      conclusion: idempotentOK && closedProfiles.length === testProfiles.length && newProfiles.length === testProfiles.length
        ? '✓ VALIDATION PASSED — Transfer workflow fully automated and idempotent'
        : '✗ VALIDATION FAILED — Check details above',
    });

  } catch (error) {
    console.error('[validateTransferWorkflow] ERROR:', error.message);
    return Response.json({ error: error.message }, { status: 500 });
  }
});