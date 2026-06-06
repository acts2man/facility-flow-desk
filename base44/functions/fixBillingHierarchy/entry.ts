import { createClientFromRequest } from 'npm:@base44/sdk@0.8.23';

Deno.serve(async (req) => {
  const base44 = createClientFromRequest(req);
  const user = await base44.auth.me();
  if (user?.role !== 'admin') {
    return Response.json({ error: 'Admin only' }, { status: 403 });
  }

  const report = {
    llcs: { total: 0, missing_llc_id: [] },
    facility_directory: { total: 0, fixed: [], mismatch_fixed: [], unfixable: [] },
    facilities: { total: 0, fixed: [], unfixable: [] },
    residents: { total: 0, fixed: [], mismatch_fixed: [], unfixable: [] },
    billing: { total: 0, fixed: [], mismatch_fixed: [], unfixable: [] },
    summary: {},
  };

  // ─── LOAD ALL DATA ────────────────────────────────────────────────────────
  const [llcs, facilityDirs, facilities, residents, billingProfiles] = await Promise.all([
    base44.asServiceRole.entities.LLC.list('', 2000),
    base44.asServiceRole.entities.FacilityDirectory.list('', 2000),
    base44.asServiceRole.entities.Facility.list('', 2000),
    base44.asServiceRole.entities.Resident.list('', 5000),
    base44.asServiceRole.entities.ResidentBillingProfile.list('', 5000),
  ]);

  // ─── BUILD LOOKUP MAPS ────────────────────────────────────────────────────
  // LLC maps
  const llcById = Object.fromEntries(llcs.map(l => [l.id, l]));
  const llcByLlcId = Object.fromEntries(llcs.filter(l => l.llc_id).map(l => [l.llc_id, l]));

  // Facility (entity) map
  const facilityById = Object.fromEntries(facilities.map(f => [f.id, f]));

  // Resident map
  const residentById = Object.fromEntries(residents.map(r => [r.id, r]));

  // ─── STEP 1: LLCs ─────────────────────────────────────────────────────────
  report.llcs.total = llcs.length;
  for (const llc of llcs) {
    if (!llc.llc_id) {
      report.llcs.missing_llc_id.push({ id: llc.id, name: llc.name });
    }
  }

  // ─── STEP 2: FacilityDirectory — fix parent_llc_id / llc_id ──────────────
  report.facility_directory.total = facilityDirs.length;
  for (const fd of facilityDirs) {
    const parentLLC = fd.parent_llc_id ? llcById[fd.parent_llc_id] : null;
    const correctLlcId = parentLLC?.llc_id;

    if (!fd.parent_llc_id || !fd.llc_id) {
      if (!correctLlcId) {
        report.facility_directory.unfixable.push({ id: fd.id, name: fd.facility_name, reason: 'No parent LLC found' });
        continue;
      }
      await base44.asServiceRole.entities.FacilityDirectory.update(fd.id, { llc_id: correctLlcId });
      report.facility_directory.fixed.push({ id: fd.id, name: fd.facility_name, llc_id: correctLlcId });
      fd.llc_id = correctLlcId; // update local copy
    } else if (correctLlcId && fd.llc_id !== correctLlcId) {
      await base44.asServiceRole.entities.FacilityDirectory.update(fd.id, { llc_id: correctLlcId });
      report.facility_directory.mismatch_fixed.push({ id: fd.id, name: fd.facility_name, old: fd.llc_id, new: correctLlcId });
      fd.llc_id = correctLlcId;
    }
  }

  // ─── STEP 3: Facility (entity) — propagate llc_id from FacilityDirectory ──
  // Build a name-based or address-based match from FacilityDirectory to Facility
  report.facilities.total = facilities.length;

  // Build a map from llc_id by facility entity id using facilityDirectory match
  // Strategy: match by name similarity or direct llc_id already on Facility
  // We'll use the facility's own llc_id first; if missing, try matching FacilityDirectory by facility name
  const fdByName = {};
  for (const fd of facilityDirs) {
    if (fd.facility_name && fd.llc_id) {
      fdByName[fd.facility_name.trim().toLowerCase()] = fd;
    }
  }

  for (const fac of facilities) {
    if (!fac.llc_id) {
      // Try to find a matching FacilityDirectory entry by name
      const key = fac.name?.trim().toLowerCase();
      const matched = key ? fdByName[key] : null;
      if (matched?.llc_id) {
        await base44.asServiceRole.entities.Facility.update(fac.id, { llc_id: matched.llc_id });
        report.facilities.fixed.push({ id: fac.id, name: fac.name, llc_id: matched.llc_id });
        fac.llc_id = matched.llc_id; // update local copy
      } else {
        report.facilities.unfixable.push({ id: fac.id, name: fac.name, reason: 'No matching FacilityDirectory entry' });
      }
    }
  }

  // Rebuild facilityById after fixes
  const facilityLLCMap = Object.fromEntries(facilities.map(f => [f.id, f.llc_id]));

  // ─── STEP 4: Residents — fix llc_id to cascade from Facility ─────────────
  report.residents.total = residents.length;
  for (const r of residents) {
    const facilityLlcId = r.assigned_facility_id ? facilityLLCMap[r.assigned_facility_id] : null;

    if (!r.assigned_facility_id) {
      // Cannot fix — no facility assigned
      if (!r.llc_id) {
        report.residents.unfixable.push({ id: r.id, name: `${r.first_name} ${r.last_name}`, reason: 'No facility_id, no llc_id' });
      }
      continue;
    }

    if (!facilityLlcId) {
      report.residents.unfixable.push({ id: r.id, name: `${r.first_name} ${r.last_name}`, reason: `Facility ${r.assigned_facility_id} has no llc_id` });
      continue;
    }

    if (!r.llc_id) {
      await base44.asServiceRole.entities.Resident.update(r.id, { llc_id: facilityLlcId });
      report.residents.fixed.push({ id: r.id, name: `${r.first_name} ${r.last_name}`, llc_id: facilityLlcId });
      r.llc_id = facilityLlcId;
    } else if (r.llc_id !== facilityLlcId) {
      await base44.asServiceRole.entities.Resident.update(r.id, { llc_id: facilityLlcId });
      report.residents.mismatch_fixed.push({ id: r.id, name: `${r.first_name} ${r.last_name}`, old: r.llc_id, new: facilityLlcId });
      r.llc_id = facilityLlcId;
    }
  }

  // Rebuild resident map after fixes
  const residentLLCMap = Object.fromEntries(residents.map(r => [r.id, r.llc_id]));
  const residentFacilityMap = Object.fromEntries(residents.map(r => [r.id, r.assigned_facility_id]));

  // ─── STEP 5: Billing Profiles — fix llc_id from Resident / Facility ───────
  report.billing.total = billingProfiles.length;
  for (const b of billingProfiles) {
    if (!b.resident_id) {
      report.billing.unfixable.push({ id: b.id, reason: 'No resident_id' });
      continue;
    }

    const resLlcId = residentLLCMap[b.resident_id];
    const resFacilityId = residentFacilityMap[b.resident_id];
    const correctLlcId = resLlcId || (resFacilityId ? facilityLLCMap[resFacilityId] : null);

    if (!correctLlcId) {
      report.billing.unfixable.push({ id: b.id, resident_id: b.resident_id, reason: 'Cannot determine LLC_ID from resident or facility' });
      continue;
    }

    if (!b.llc_id) {
      await base44.asServiceRole.entities.ResidentBillingProfile.update(b.id, { llc_id: correctLlcId });
      report.billing.fixed.push({ id: b.id, resident_id: b.resident_id, llc_id: correctLlcId });
    } else if (b.llc_id !== correctLlcId) {
      await base44.asServiceRole.entities.ResidentBillingProfile.update(b.id, { llc_id: correctLlcId });
      report.billing.mismatch_fixed.push({ id: b.id, resident_id: b.resident_id, old: b.llc_id, new: correctLlcId });
    }
  }

  // ─── SUMMARY ──────────────────────────────────────────────────────────────
  report.summary = {
    llcs_total: report.llcs.total,
    llcs_missing_llc_id: report.llcs.missing_llc_id.length,
    facility_directory_fixed: report.facility_directory.fixed.length + report.facility_directory.mismatch_fixed.length,
    facility_directory_unfixable: report.facility_directory.unfixable.length,
    facilities_fixed: report.facilities.fixed.length,
    facilities_unfixable: report.facilities.unfixable.length,
    residents_fixed: report.residents.fixed.length + report.residents.mismatch_fixed.length,
    residents_unfixable: report.residents.unfixable.length,
    billing_fixed: report.billing.fixed.length + report.billing.mismatch_fixed.length,
    billing_unfixable: report.billing.unfixable.length,
    total_records_corrected:
      report.facility_directory.fixed.length +
      report.facility_directory.mismatch_fixed.length +
      report.facilities.fixed.length +
      report.residents.fixed.length +
      report.residents.mismatch_fixed.length +
      report.billing.fixed.length +
      report.billing.mismatch_fixed.length,
  };

  return Response.json({ success: true, report });
});