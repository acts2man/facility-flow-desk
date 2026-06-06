import { createClientFromRequest } from 'npm:@base44/sdk@0.8.25';

/**
 * One-time backfill: copies PreAssessment.cin_number → Resident.medi_cal_cin
 * for all residents where medi_cal_cin is null or empty.
 *
 * Run once from Code → Functions → backfillMediCalCIN (Test tab).
 */
Deno.serve(async (req) => {
  const base44 = createClientFromRequest(req);

  const user = await base44.auth.me();
  if (user?.role !== 'admin') {
    return Response.json({ error: 'Forbidden: admin only' }, { status: 403 });
  }

  // Load all residents missing medi_cal_cin
  const allResidents = await base44.asServiceRole.entities.Resident.list('', 5000);
  const needsCIN = allResidents.filter(r => !r.medi_cal_cin || r.medi_cal_cin.trim() === '');

  console.log(`[backfillMediCalCIN] Total residents: ${allResidents.length}, missing CIN: ${needsCIN.length}`);

  if (needsCIN.length === 0) {
    return Response.json({ success: true, updated: 0, message: 'All residents already have medi_cal_cin populated.' });
  }

  // Load all pre-assessments and leads in parallel
  const [preAssessments, leads] = await Promise.all([
    base44.asServiceRole.entities.PreAssessment.list('', 5000),
    base44.asServiceRole.entities.Lead.list('', 5000),
  ]);

  // Build lookup maps
  // PreAssessment can be linked by resident_id directly
  const preAssessmentByResidentId = {};
  for (const pa of preAssessments) {
    if (pa.resident_id && pa.cin_number?.trim()) {
      preAssessmentByResidentId[pa.resident_id] = pa.cin_number.trim();
    }
  }

  // Lead → converted_resident_id → look up pre-assessment by lead.id (resident_id on PreAssessment stores lead id sometimes)
  const preAssessmentByLeadId = {};
  for (const pa of preAssessments) {
    if (pa.resident_id && pa.cin_number?.trim()) {
      preAssessmentByLeadId[pa.resident_id] = pa.cin_number.trim();
    }
  }

  // Lead lookup: lead.converted_resident_id → lead.id
  const leadIdByResidentId = {};
  for (const lead of leads) {
    if (lead.converted_resident_id) {
      leadIdByResidentId[lead.converted_resident_id] = lead.id;
    }
  }

  let updated = 0;
  let skipped = 0;
  const results = [];

  for (const resident of needsCIN) {
    const residentName = `${resident.first_name} ${resident.last_name}`;

    // Strategy 1: direct resident_id match on PreAssessment
    let cin = preAssessmentByResidentId[resident.id];

    // Strategy 2: via Lead (converted_from_lead_id on Resident, or lead.converted_resident_id)
    if (!cin) {
      const leadId = resident.converted_from_lead_id || leadIdByResidentId[resident.id];
      if (leadId) {
        cin = preAssessmentByLeadId[leadId];
      }
    }

    if (cin) {
      await base44.asServiceRole.entities.Resident.update(resident.id, { medi_cal_cin: cin });
      console.log(`[backfillMediCalCIN] ✓ Updated ${residentName} (${resident.id}) → ${cin}`);
      results.push({ resident_id: resident.id, name: residentName, cin, status: 'updated' });
      updated++;
    } else {
      console.log(`[backfillMediCalCIN] — Skipped ${residentName} (${resident.id}): no CIN found in pre-assessments`);
      results.push({ resident_id: resident.id, name: residentName, status: 'no_cin_found' });
      skipped++;
    }
  }

  return Response.json({
    success: true,
    total_missing: needsCIN.length,
    updated,
    skipped,
    results,
  });
});