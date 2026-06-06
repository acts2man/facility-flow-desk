import { createClientFromRequest } from 'npm:@base44/sdk@0.8.23';

/**
 * Consistency Audit Function
 * Scans the database for architectural drift, duplicate logic,
 * stale statuses, and broken sync between modules.
 *
 * Source of truth: lib/sourceOfTruth.js (frontend reference)
 * Called by: DataAudit page (manual) and scheduled automation
 *
 * CHECKS:
 *  1.  Duplicate residents
 *  2.  Multiple active assignments per resident
 *  3.  Multiple active assignments per bed
 *  4.  Assignments referencing missing residents / beds
 *  5.  Bed.status mismatch with active assignments (Assignment is authoritative)
 *  6.  Orphan beds (missing room) / orphan rooms (missing facility)
 *  7.  Active placed residents with no billing profile
 *  8.  Assessment workflow gaps (in-person without pre-assessment)
 *  9.  Resident.status="placed" but no active assignment
 * 10.  Active assignment for terminal (discharged/deceased/evicted) resident
 * 11.  Resident.assigned_facility_id stale / out-of-sync with Assignment chain
 * 12.  Resident.llc_id stale / not matching Facility.llc_id
 * 13.  BillingProfile referencing non-existent resident
 * 14.  BankAccount with llc_id that doesn't exist in LLC table
 * 15.  BankTransaction with llc_id that doesn't exist in LLC table
 * 16.  CollectionCase with no corresponding active/overdue invoice
 * 17.  AccountingInvoice with llc_id but no matching LLC
 * 18.  Resident.assigned_facility_id set but status is discharged/deceased
 */
Deno.serve(async (req) => {
  const base44 = createClientFromRequest(req);
  const user = await base44.auth.me();
  if (!user) return Response.json({ error: "Unauthorized" }, { status: 401 });
  if (user.role !== "admin") return Response.json({ error: "Admin only" }, { status: 403 });

  const issues = [];
  const now = new Date().toISOString();

  function addIssue(type, severity, description, affectedIds = [], recommendedFix = "") {
    issues.push({ type, severity, description, affectedIds, recommendedFix, detected_at: now });
  }

  // ── Fetch all required data in parallel ───────────────────────────────────
  const [
    residents, assignments, beds, rooms, facilities, billingProfiles,
    preAssessments, inPersonAssessments, llcs, bankAccounts, bankTransactions,
    collectionCases, invoices, payerAliases, holdEvents,
  ] = await Promise.all([
    base44.asServiceRole.entities.Resident.list(),
    base44.asServiceRole.entities.Assignment.list(),
    base44.asServiceRole.entities.Bed.list(),
    base44.asServiceRole.entities.Room.list(),
    base44.asServiceRole.entities.Facility.list(),
    base44.asServiceRole.entities.BillingProfile.list(),
    base44.asServiceRole.entities.PreAssessment.list(),
    base44.asServiceRole.entities.InPersonAssessment.list(),
    base44.asServiceRole.entities.LLC.list(),
    base44.asServiceRole.entities.BankAccount.list(),
    base44.asServiceRole.entities.BankTransaction.list("-transaction_date", 2000),
    base44.asServiceRole.entities.CollectionCase.list(),
    base44.asServiceRole.entities.AccountingInvoice.list("-date", 2000),
    base44.asServiceRole.entities.PayerAlias.list(),
    base44.asServiceRole.entities.ResidentHoldEvent.list(),
  ]);

  // Build lookup maps
  const residentIds     = new Set(residents.map(r => r.id));
  const bedIds          = new Set(beds.map(b => b.id));
  const roomIds         = new Set(rooms.map(r => r.id));
  const facilityIds     = new Set(facilities.map(f => f.id));
  const llcIds          = new Set([
    ...llcs.map(l => l.id),
    ...llcs.filter(l => l.llc_id).map(l => l.llc_id),
  ]);
  const bedMap          = Object.fromEntries(beds.map(b => [b.id, b]));
  const roomMap         = Object.fromEntries(rooms.map(r => [r.id, r]));
  const facilityMap     = Object.fromEntries(facilities.map(f => [f.id, f]));
  const activeAssignments = assignments.filter(a => a.status === "active");

  // ──────────────────────────────────────────────────────────────────────────
  // CHECK 1: DUPLICATE RESIDENTS
  // ──────────────────────────────────────────────────────────────────────────
  const residentKeys = new Map();
  for (const r of residents) {
    const key = [
      (r.first_name || "").toLowerCase().trim(),
      (r.last_name  || "").toLowerCase().trim(),
      r.date_of_birth || "",
    ].join("|");
    if (!residentKeys.has(key)) residentKeys.set(key, []);
    residentKeys.get(key).push(r.id);
  }
  for (const [key, ids] of residentKeys.entries()) {
    if (ids.length > 1) {
      addIssue(
        "DUPLICATE_RESIDENTS", "critical",
        `Duplicate residents: ${key.replace(/\|/g, " / ")}`,
        ids,
        "Use Duplicate Manager to merge these records."
      );
    }
  }

  // ──────────────────────────────────────────────────────────────────────────
  // CHECK 2: MULTIPLE ACTIVE ASSIGNMENTS PER RESIDENT
  // ──────────────────────────────────────────────────────────────────────────
  const activeByResident = new Map();
  for (const a of activeAssignments) {
    if (!activeByResident.has(a.resident_id)) activeByResident.set(a.resident_id, []);
    activeByResident.get(a.resident_id).push(a.id);
  }
  for (const [residentId, aIds] of activeByResident.entries()) {
    if (aIds.length > 1) {
      addIssue(
        "MULTIPLE_ACTIVE_ASSIGNMENTS_RESIDENT", "critical",
        `Resident ${residentId} has ${aIds.length} simultaneous active assignments.`,
        aIds,
        "End all but the correct active assignment."
      );
    }
  }

  // ──────────────────────────────────────────────────────────────────────────
  // CHECK 3: MULTIPLE ACTIVE ASSIGNMENTS PER BED
  // ──────────────────────────────────────────────────────────────────────────
  const activeByBed = new Map();
  for (const a of activeAssignments) {
    if (!activeByBed.has(a.bed_id)) activeByBed.set(a.bed_id, []);
    activeByBed.get(a.bed_id).push(a.id);
  }
  for (const [bedId, aIds] of activeByBed.entries()) {
    if (aIds.length > 1) {
      addIssue(
        "MULTIPLE_ACTIVE_ASSIGNMENTS_BED", "critical",
        `Bed ${bedId} has ${aIds.length} active assignments (overbooking).`,
        aIds,
        "End all but the correct active assignment for this bed."
      );
    }
  }

  // ──────────────────────────────────────────────────────────────────────────
  // CHECK 4: ASSIGNMENTS REFERENCING MISSING RECORDS
  // ──────────────────────────────────────────────────────────────────────────
  for (const a of assignments) {
    if (!residentIds.has(a.resident_id)) {
      addIssue(
        "ORPHAN_ASSIGNMENT_RESIDENT", "critical",
        `Assignment ${a.id} references non-existent resident ${a.resident_id}.`,
        [a.id],
        "Delete or correct this assignment."
      );
    }
    if (!bedIds.has(a.bed_id)) {
      addIssue(
        "ORPHAN_ASSIGNMENT_BED", "critical",
        `Assignment ${a.id} references non-existent bed ${a.bed_id}.`,
        [a.id],
        "Delete or correct this assignment."
      );
    }
  }

  // ──────────────────────────────────────────────────────────────────────────
  // CHECK 5: BED.STATUS MISMATCH WITH ASSIGNMENTS (Assignment is authoritative)
  // ──────────────────────────────────────────────────────────────────────────
  const occupiedBedIds = new Set(activeAssignments.map(a => a.bed_id));
  for (const bed of beds) {
    if (occupiedBedIds.has(bed.id) && bed.status === "vacant") {
      addIssue(
        "BED_STATUS_MISMATCH", "warning",
        `Bed ${bed.bed_label} (${bed.id}) has an active assignment but bed.status="vacant".`,
        [bed.id],
        "Run fixBedStatuses function, or update bed.status to 'occupied'."
      );
    }
    if (!occupiedBedIds.has(bed.id) && bed.status === "occupied") {
      addIssue(
        "BED_STATUS_MISMATCH", "warning",
        `Bed ${bed.bed_label} (${bed.id}) has status="occupied" but no active assignment.`,
        [bed.id],
        "Run fixBedStatuses function, or update bed.status to 'vacant'."
      );
    }
  }

  // ──────────────────────────────────────────────────────────────────────────
  // CHECK 6: ORPHAN BEDS / ROOMS
  // ──────────────────────────────────────────────────────────────────────────
  for (const bed of beds) {
    if (!roomIds.has(bed.room_id)) {
      addIssue("ORPHAN_BED", "warning",
        `Bed ${bed.bed_label} (${bed.id}) references non-existent room ${bed.room_id}.`,
        [bed.id], "Reassign or delete this bed."
      );
    }
  }
  for (const room of rooms) {
    if (!facilityIds.has(room.facility_id)) {
      addIssue("ORPHAN_ROOM", "warning",
        `Room ${room.room_number} (${room.id}) references non-existent facility ${room.facility_id}.`,
        [room.id], "Reassign or delete this room."
      );
    }
  }

  // ──────────────────────────────────────────────────────────────────────────
  // CHECK 7: PLACED RESIDENTS WITH NO ACTIVE BILLING PROFILE
  // ──────────────────────────────────────────────────────────────────────────
  const billedResidentIds = new Set(
    billingProfiles.filter(p => p.status === "active").map(p => p.resident_id)
  );
  const placedResidentIds = new Set(activeAssignments.map(a => a.resident_id));
  for (const residentId of placedResidentIds) {
    if (!billedResidentIds.has(residentId)) {
      const r = residents.find(res => res.id === residentId);
      addIssue(
        "MISSING_BILLING_PROFILE", "warning",
        `Resident ${r ? `${r.first_name} ${r.last_name}` : residentId} is placed but has no active billing profile.`,
        [residentId],
        "Create a billing profile for this resident."
      );
    }
  }

  // ──────────────────────────────────────────────────────────────────────────
  // CHECK 8: ASSESSMENT WORKFLOW GAPS
  // ──────────────────────────────────────────────────────────────────────────
  const preAssessedIds = new Set(
    preAssessments.filter(a => a.status === "complete").map(a => a.resident_id)
  );
  for (const ipa of inPersonAssessments.filter(a => a.status === "complete")) {
    if (!preAssessedIds.has(ipa.resident_id)) {
      addIssue(
        "ASSESSMENT_WORKFLOW_GAP", "warning",
        `Lead/Resident ${ipa.resident_id} has a completed in-person assessment but no completed pre-assessment.`,
        [ipa.id],
        "Verify pre-assessment was completed. Backfill if needed."
      );
    }
  }

  // ──────────────────────────────────────────────────────────────────────────
  // CHECK 9: RESIDENT.STATUS="placed" BUT NO ACTIVE ASSIGNMENT
  // ──────────────────────────────────────────────────────────────────────────
  for (const r of residents) {
    if (r.status === "placed" && !placedResidentIds.has(r.id)) {
      addIssue(
        "STATUS_MISMATCH_PLACED_NO_ASSIGNMENT", "warning",
        `Resident ${r.first_name} ${r.last_name} has status="placed" but no active assignment.`,
        [r.id],
        "Create the missing assignment, or correct resident status."
      );
    }
  }

  // ──────────────────────────────────────────────────────────────────────────
  // CHECK 10: ACTIVE ASSIGNMENT FOR TERMINAL RESIDENT
  // ──────────────────────────────────────────────────────────────────────────
  const terminalStatuses = ["discharged", "deceased", "archived", "voluntary_left", "evicted"];
  const residentMap = Object.fromEntries(residents.map(r => [r.id, r]));
  for (const a of activeAssignments) {
    const r = residentMap[a.resident_id];
    if (r && terminalStatuses.includes(r.status)) {
      addIssue(
        "ACTIVE_ASSIGNMENT_TERMINAL_RESIDENT", "critical",
        `Resident ${r.first_name} ${r.last_name} (status="${r.status}") still has an active bed assignment.`,
        [a.id],
        "End this assignment. Terminal residents must not remain assigned to beds."
      );
    }
  }

  // ──────────────────────────────────────────────────────────────────────────
  // CHECK 11: RESIDENT.assigned_facility_id OUT-OF-SYNC WITH ASSIGNMENT CHAIN
  // Assignment → Bed → Room → Facility is authoritative.
  // Resident.assigned_facility_id is a denormalized convenience field.
  // ──────────────────────────────────────────────────────────────────────────
  for (const a of activeAssignments) {
    const r = residentMap[a.resident_id];
    if (!r) continue;
    const bed    = bedMap[a.bed_id];
    const room   = bed ? roomMap[bed.room_id] : null;
    const facility = room ? facilityMap[room.facility_id] : null;
    if (facility && r.assigned_facility_id && r.assigned_facility_id !== facility.id) {
      addIssue(
        "RESIDENT_FACILITY_SYNC_MISMATCH", "warning",
        `Resident ${r.first_name} ${r.last_name}: assigned_facility_id="${r.assigned_facility_id}" but active assignment places them in facility "${facility.name}" (${facility.id}).`,
        [r.id],
        "Run fixResidentFacilityLinks function to re-sync denormalized fields."
      );
    }
  }

  // ──────────────────────────────────────────────────────────────────────────
  // CHECK 12: RESIDENT.llc_id OUT-OF-SYNC WITH ASSIGNED FACILITY
  // ──────────────────────────────────────────────────────────────────────────
  for (const a of activeAssignments) {
    const r = residentMap[a.resident_id];
    if (!r) continue;
    const bed    = bedMap[a.bed_id];
    const room   = bed ? roomMap[bed.room_id] : null;
    const facility = room ? facilityMap[room.facility_id] : null;
    if (facility && facility.llc_id && r.llc_id && r.llc_id !== facility.llc_id) {
      addIssue(
        "RESIDENT_LLC_SYNC_MISMATCH", "warning",
        `Resident ${r.first_name} ${r.last_name}: llc_id="${r.llc_id}" but facility "${facility.name}" belongs to llc_id="${facility.llc_id}".`,
        [r.id],
        "Run syncAllResidentLLCIds to re-sync LLC cascades."
      );
    }
  }

  // ──────────────────────────────────────────────────────────────────────────
  // CHECK 13: BILLING PROFILES REFERENCING NON-EXISTENT RESIDENTS
  // ──────────────────────────────────────────────────────────────────────────
  for (const bp of billingProfiles) {
    if (!residentIds.has(bp.resident_id)) {
      addIssue(
        "ORPHAN_BILLING_PROFILE", "warning",
        `BillingProfile ${bp.id} references non-existent resident ${bp.resident_id}.`,
        [bp.id],
        "Delete this orphaned billing profile."
      );
    }
  }

  // ──────────────────────────────────────────────────────────────────────────
  // CHECK 14: BANK ACCOUNTS WITH INVALID LLC REFERENCE
  // ──────────────────────────────────────────────────────────────────────────
  for (const acct of bankAccounts) {
    if (acct.llc_id && !llcIds.has(acct.llc_id)) {
      addIssue(
        "BANK_ACCOUNT_INVALID_LLC", "warning",
        `BankAccount "${acct.account_name}" (${acct.id}) references non-existent LLC "${acct.llc_id}".`,
        [acct.id],
        "Update BankAccount.llc_id to a valid LLC, or create the missing LLC record."
      );
    }
  }

  // ──────────────────────────────────────────────────────────────────────────
  // CHECK 15: BANK TRANSACTIONS WITH INVALID LLC REFERENCE (sample recent 2000)
  // ──────────────────────────────────────────────────────────────────────────
  const txBadLLC = bankTransactions.filter(t => t.llc_id && !llcIds.has(t.llc_id));
  if (txBadLLC.length > 0) {
    addIssue(
      "BANK_TRANSACTIONS_INVALID_LLC", "warning",
      `${txBadLLC.length} bank transaction(s) reference LLC IDs that don't exist in the LLC table.`,
      txBadLLC.slice(0, 10).map(t => t.id),
      "Re-assign transactions to valid LLCs. Check bank account → LLC mapping."
    );
  }

  // ──────────────────────────────────────────────────────────────────────────
  // CHECK 16: INVOICES WITH INVALID LLC REFERENCE
  // ──────────────────────────────────────────────────────────────────────────
  const invBadLLC = invoices.filter(inv => inv.llc_id && !llcIds.has(inv.llc_id));
  if (invBadLLC.length > 0) {
    addIssue(
      "INVOICES_INVALID_LLC", "warning",
      `${invBadLLC.length} invoice(s) reference LLC IDs not found in the LLC table.`,
      invBadLLC.slice(0, 10).map(i => i.id),
      "Correct the llc_id on these invoices, or add the missing LLC record."
    );
  }

  // ──────────────────────────────────────────────────────────────────────────
  // CHECK 17: COLLECTION CASES WITH INVALID RESIDENT REFERENCE
  // ──────────────────────────────────────────────────────────────────────────
  for (const cc of collectionCases) {
    if (cc.resident_id && !residentIds.has(cc.resident_id)) {
      addIssue(
        "ORPHAN_COLLECTION_CASE", "warning",
        `CollectionCase ${cc.id} references non-existent resident ${cc.resident_id}.`,
        [cc.id],
        "Delete or re-assign this collection case."
      );
    }
  }

  // ──────────────────────────────────────────────────────────────────────────
  // CHECK 18: TERMINAL RESIDENTS WITH assigned_facility_id STILL SET
  // (stale derived field — should be cleared on discharge)
  // ──────────────────────────────────────────────────────────────────────────
  for (const r of residents) {
    if (terminalStatuses.includes(r.status) && r.assigned_facility_id) {
      addIssue(
        "STALE_FACILITY_ON_DISCHARGED_RESIDENT", "info",
        `Resident ${r.first_name} ${r.last_name} (status="${r.status}") still has assigned_facility_id set.`,
        [r.id],
        "Clear assigned_facility_id when resident is discharged/deceased."
      );
    }
  }

  // ── Build billing lookup maps ────────────────────────────────────────────
  const aliasById       = Object.fromEntries(payerAliases.map(a => [a.id, a]));
  const aliasByCanonical = Object.fromEntries(payerAliases.map(a => [a.canonical?.toLowerCase(), a]));

  // ──────────────────────────────────────────────────────────────────────────
  // CHECK 19: BILLING PROFILE payer_alias_id MISMATCH WITH payer_type
  // payer_type is source of truth. payer_alias_id must point to the alias
  // whose canonical === payer_type.toLowerCase()
  // ──────────────────────────────────────────────────────────────────────────
  for (const bp of billingProfiles) {
    if (!bp.payer_type) continue;
    const expectedAlias = aliasByCanonical[bp.payer_type.toLowerCase()];
    if (!expectedAlias) continue; // no alias for this type — caught by check 20
    if (bp.payer_alias_id && bp.payer_alias_id !== expectedAlias.id) {
      const staleAlias = aliasById[bp.payer_alias_id];
      const r = residentMap[bp.resident_id];
      addIssue(
        "BILLING_PROFILE_ALIAS_MISMATCH", "critical",
        `BillingProfile for ${r ? `${r.first_name} ${r.last_name}` : bp.resident_id}: payer_type="${bp.payer_type}" but payer_alias_id points to "${staleAlias?.alias || bp.payer_alias_id}" (should be "${expectedAlias.alias}").`,
        [bp.id],
        "Run backfillBillingProfileAliases to fix all mismatched payer_alias_id fields."
      );
    }
  }

  // ──────────────────────────────────────────────────────────────────────────
  // CHECK 20: BILLING PROFILE MISSING payer_alias_id (blocks invoice creation)
  // ──────────────────────────────────────────────────────────────────────────
  for (const bp of billingProfiles.filter(p => p.status === "active")) {
    if (!bp.payer_alias_id) {
      const r = residentMap[bp.resident_id];
      addIssue(
        "BILLING_PROFILE_MISSING_ALIAS", "critical",
        `Active BillingProfile for ${r ? `${r.first_name} ${r.last_name}` : bp.resident_id} has no payer_alias_id. Invoice creation is blocked.`,
        [bp.id],
        "Edit this billing profile and select a Payer to link it to a PayerAlias."
      );
    }
  }

  // ──────────────────────────────────────────────────────────────────────────
  // CHECK 21: BILLING PROFILE payer_name OUT-OF-SYNC WITH LINKED ALIAS
  // ──────────────────────────────────────────────────────────────────────────
  for (const bp of billingProfiles) {
    if (!bp.payer_alias_id) continue;
    const alias = aliasById[bp.payer_alias_id];
    if (alias && bp.payer_name && bp.payer_name.trim() !== alias.alias.trim()) {
      const r = residentMap[bp.resident_id];
      addIssue(
        "BILLING_PROFILE_NAME_DRIFT", "warning",
        `BillingProfile for ${r ? `${r.first_name} ${r.last_name}` : bp.resident_id}: payer_name="${bp.payer_name}" but linked alias is "${alias.alias}".`,
        [bp.id],
        "Run backfillBillingProfileAliases to sync payer_name from the canonical alias."
      );
    }
  }

  // ──────────────────────────────────────────────────────────────────────────
  // CHECK 22: HOLD EVENT payer_alias_canonical MISMATCH WITH BILLING PROFILE
  // Billing profile payer_type is source of truth. Hold events must match.
  // ──────────────────────────────────────────────────────────────────────────
  const billingProfileByResident = {};
  for (const bp of billingProfiles) {
    if (!billingProfileByResident[bp.resident_id]) billingProfileByResident[bp.resident_id] = [];
    billingProfileByResident[bp.resident_id].push(bp);
  }
  for (const hold of holdEvents) {
    if (hold.status === "cancelled") continue;
    const profiles = billingProfileByResident[hold.resident_id] || [];
    const profile = profiles.find(p => p.id === hold.billing_profile_id) ||
                    profiles.find(p => p.status === "active" && p.is_primary) ||
                    profiles.find(p => p.status === "active");
    if (!profile?.payer_type) continue;
    const expectedAlias = aliasByCanonical[profile.payer_type.toLowerCase()];
    if (!expectedAlias) continue;
    const expectedCanonical = expectedAlias.canonical?.toLowerCase();
    const holdCanonical = hold.payer_alias_canonical?.toLowerCase();
    if (holdCanonical && holdCanonical !== expectedCanonical) {
      const r = residentMap[hold.resident_id];
      addIssue(
        "HOLD_EVENT_CANONICAL_MISMATCH", "critical",
        `HoldEvent for ${r ? `${r.first_name} ${r.last_name}` : hold.resident_id}: stored canonical="${hold.payer_alias_canonical}" but billing profile payer_type resolves to "${expectedCanonical}". Billing impact will be calculated incorrectly.`,
        [hold.id],
        "Run backfillHoldEventCanonicals to fix all mismatched hold event canonicals."
      );
    }
    if (!holdCanonical) {
      const r = residentMap[hold.resident_id];
      addIssue(
        "HOLD_EVENT_MISSING_CANONICAL", "warning",
        `HoldEvent for ${r ? `${r.first_name} ${r.last_name}` : hold.resident_id} has no payer_alias_canonical. Billing rules cannot be applied.`,
        [hold.id],
        "Run backfillHoldEventCanonicals to populate missing canonical fields."
      );
    }
  }

  // ──────────────────────────────────────────────────────────────────────────
  // CHECK 23: INVOICE MISSING payer_alias_id
  // Every invoice should be linked to a PayerAlias for reporting/collections.
  // ──────────────────────────────────────────────────────────────────────────
  const invoicesMissingAlias = invoices.filter(inv =>
    inv.status !== "void" && inv.status !== "draft" && !inv.payer_alias_id
  );
  if (invoicesMissingAlias.length > 0) {
    addIssue(
      "INVOICES_MISSING_PAYER_ALIAS", "warning",
      `${invoicesMissingAlias.length} posted invoice(s) are missing payer_alias_id. Payer-level reporting and collections will be inaccurate.`,
      invoicesMissingAlias.slice(0, 10).map(i => i.id),
      "Backfill payer_alias_id on invoices from their linked billing profile."
    );
  }

  // ──────────────────────────────────────────────────────────────────────────
  // CHECK 24: BILLING PROFILE payer_type HAS NO MATCHING PAYER ALIAS
  // The payer_type value must resolve to an existing PayerAlias canonical.
  // ──────────────────────────────────────────────────────────────────────────
  for (const bp of billingProfiles.filter(p => p.status === "active")) {
    if (!bp.payer_type) continue;
    const alias = aliasByCanonical[bp.payer_type.toLowerCase()];
    if (!alias) {
      const r = residentMap[bp.resident_id];
      addIssue(
        "BILLING_PROFILE_PAYER_TYPE_NO_ALIAS", "warning",
        `Active BillingProfile for ${r ? `${r.first_name} ${r.last_name}` : bp.resident_id} has payer_type="${bp.payer_type}" but no PayerAlias with matching canonical exists.`,
        [bp.id],
        "Create a PayerAlias with canonical matching this payer_type, or update the billing profile to a valid payer."
      );
    }
  }

  // ──────────────────────────────────────────────────────────────────────────
  // CHECK 25: ACTIVE BILLING PROFILE WITH billing_active=true BUT NO payer_alias_id
  // These will silently fail during automated invoice runs.
  // ──────────────────────────────────────────────────────────────────────────
  for (const bp of billingProfiles.filter(p => p.status === "active" && p.billing_active && p.recurring_enabled)) {
    if (!bp.payer_alias_id) {
      const r = residentMap[bp.resident_id];
      addIssue(
        "RECURRING_BILLING_MISSING_ALIAS", "critical",
        `Recurring billing is enabled for ${r ? `${r.first_name} ${r.last_name}` : bp.resident_id} but payer_alias_id is missing. Automated invoice run will fail silently.`,
        [bp.id],
        "Edit billing profile and assign a Payer before the next invoice run."
      );
    }
  }

  // ── Summarize ─────────────────────────────────────────────────────────────
  const summary = {
    total:    issues.length,
    critical: issues.filter(i => i.severity === "critical").length,
    warning:  issues.filter(i => i.severity === "warning").length,
    info:     issues.filter(i => i.severity === "info").length,
    clean:    issues.length === 0,
    ran_at:   now,
    ran_by:   user.email,
    checks_run: 25,
  };

  return Response.json({ summary, issues });
});