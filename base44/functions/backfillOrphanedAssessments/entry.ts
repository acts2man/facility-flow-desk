import { createClientFromRequest } from 'npm:@base44/sdk@0.8.25';

/**
 * backfillOrphanedAssessments
 *
 * One-time remediation: InPersonAssessment records were historically created
 * during the LEAD phase via InPersonAssessmentForm.jsx with
 *   { resident_id: leadId, status: 'complete' }
 * — i.e., the foreign key contains the Lead.id rather than a Resident.id.
 * After Lead→Resident conversion (ConvertToResidentDialog), no code re-pointed
 * the assessment, so the activation_score's care_baseline component
 * (assessmentByResident[Resident.id]) never matched. PR #158 fixed this going
 * forward; this function repairs historical records.
 *
 * Modeled on backfillMediCalCIN (same shape: a value that should be on the
 * Resident is currently filed under the Lead).
 *
 * INVOCATION
 *   POST with body: { "dry_run": true|false, "data_env": null }
 *
 *   - dry_run defaults to TRUE. Always run dry-run first.
 *   - data_env must be null/undefined. Any other value → 400 (Production-only).
 *   - admin role required.
 *
 * GUARANTEES
 *   - Writes nothing in dry-run mode.
 *   - In execute mode, writes ONLY InPersonAssessment.resident_id (no other
 *     fields, no other entities).
 *   - Never creates, deletes, seeds, or imports any record.
 *   - Never touches Resident, Lead, BillingProfile, WrapPacket, SystemAlert,
 *     or invoice records.
 *   - Skips silently (not in plan, not in ambiguities) any assessment whose
 *     resident_id already matches a real Resident.id.
 *   - Flags ambiguous rows but does NOT auto-update them.
 *
 * AMBIGUITY FLAGS surfaced (not acted on):
 *   - both_lead_and_resident — resident_id matches BOTH a Lead.id and a
 *     Resident.id (collision; needs human judgement).
 *   - lead_not_converted — resident_id matches a Lead but that Lead has no
 *     converted_resident_id (no remap target).
 *   - unknown_foreign_key — resident_id matches neither a Lead nor a Resident.
 *   - multiple_assessments_for_lead — the same Lead has >1 orphaned
 *     assessment; all instances are flagged and NOT remapped.
 */
Deno.serve(async (req) => {
  const LOG = '[backfillOrphanedAssessments]';
  const base44 = createClientFromRequest(req);

  const user = await base44.auth.me();
  if (user?.role !== 'admin') {
    return Response.json({ error: 'Forbidden: admin only' }, { status: 403 });
  }

  // Parse body
  let body: any = {};
  try { body = await req.json(); } catch { /* empty body OK — defaults apply */ }
  const dryRun = body.dry_run === false ? false : true;  // default TRUE
  const dataEnv = body.data_env;

  // Hard refuse if a non-null data_env was passed. Production only.
  if (dataEnv !== null && dataEnv !== undefined) {
    return Response.json({
      error: `Refusing to run: data_env must be null/undefined (Production only). Got: ${JSON.stringify(dataEnv)}`,
    }, { status: 400 });
  }

  // ── Environment guard: read 1 Resident and confirm environment === null ──
  const probeResidents = await base44.asServiceRole.entities.Resident.list('', 1);
  if (!probeResidents.length) {
    return Response.json({ error: 'Environment probe failed: no Resident records found.' }, { status: 500 });
  }
  const probe = probeResidents[0];
  if (probe.environment !== null && probe.environment !== undefined) {
    return Response.json({
      error: `Refusing to run: environment is ${JSON.stringify(probe.environment)}, expected null (Production). Probe resident: ${probe.id}`,
    }, { status: 400 });
  }
  console.log(`${LOG} Environment OK (probe Resident ${probe.id}, environment=${JSON.stringify(probe.environment)}). dry_run=${dryRun}`);

  // ── Load all data ──
  const [allResidents, allLeads, allAssessments] = await Promise.all([
    base44.asServiceRole.entities.Resident.list('', 10000),
    base44.asServiceRole.entities.Lead.list('', 10000),
    base44.asServiceRole.entities.InPersonAssessment.list('', 10000),
  ]);
  console.log(`${LOG} Loaded: residents=${allResidents.length}, leads=${allLeads.length}, assessments=${allAssessments.length}`);

  // Index residents by id (Set for membership check)
  const residentIds = new Set<string>();
  const residentNameById: Record<string, string> = {};
  for (const r of allResidents) {
    residentIds.add(r.id);
    residentNameById[r.id] = `${r.first_name || ''} ${r.last_name || ''}`.trim();
  }

  // Index leads by id; track convertedResidentId target
  const leadById: Record<string, any> = {};
  for (const lead of allLeads) {
    leadById[lead.id] = lead;
  }

  // First pass: classify every assessment
  type Plan = {
    assessment_id: string;
    current_resident_id: string;
    target_resident_id: string;
    status: string | null;
    name: string;
  };
  type Flag = {
    assessment_id: string;
    current_resident_id: string;
    reason: string;
    detail?: any;
  };

  const eligibleByLeadId: Record<string, Plan[]> = {};
  const flagged: Flag[] = [];
  let skippedAlreadyCorrect = 0;

  for (const a of allAssessments) {
    const key = a.resident_id;
    if (!key) {
      flagged.push({
        assessment_id: a.id,
        current_resident_id: key,
        reason: 'unknown_foreign_key',
        detail: 'resident_id is empty/null',
      });
      continue;
    }

    const matchesResident = residentIds.has(key);
    const matchesLead = !!leadById[key];

    if (matchesResident && matchesLead) {
      flagged.push({
        assessment_id: a.id,
        current_resident_id: key,
        reason: 'both_lead_and_resident',
        detail: 'resident_id matches BOTH a Resident.id and a Lead.id — collision. Needs human review.',
      });
      continue;
    }

    if (matchesResident) {
      // Already correctly pointing at a Resident — skip silently.
      skippedAlreadyCorrect++;
      continue;
    }

    if (matchesLead) {
      const lead = leadById[key];
      if (!lead.converted_resident_id) {
        flagged.push({
          assessment_id: a.id,
          current_resident_id: key,
          reason: 'lead_not_converted',
          detail: `Lead ${lead.id} (${lead.first_name || ''} ${lead.last_name || ''}) has no converted_resident_id — no remap target.`,
        });
        continue;
      }
      // Eligible — group by lead id so we can flag multiples below.
      const plan: Plan = {
        assessment_id: a.id,
        current_resident_id: key,
        target_resident_id: lead.converted_resident_id,
        status: a.status ?? null,
        name: residentNameById[lead.converted_resident_id]
          || `${lead.first_name || ''} ${lead.last_name || ''}`.trim()
          || '(unknown)',
      };
      if (!eligibleByLeadId[lead.id]) eligibleByLeadId[lead.id] = [];
      eligibleByLeadId[lead.id].push(plan);
      continue;
    }

    // Neither — orphan with no recognizable foreign key
    flagged.push({
      assessment_id: a.id,
      current_resident_id: key,
      reason: 'unknown_foreign_key',
      detail: 'resident_id matches neither a Resident nor a Lead.',
    });
  }

  // Second pass: leads with multiple eligible assessments → flag every instance, do NOT plan
  const plan: Plan[] = [];
  for (const [leadId, items] of Object.entries(eligibleByLeadId)) {
    if (items.length > 1) {
      for (const item of items) {
        flagged.push({
          assessment_id: item.assessment_id,
          current_resident_id: item.current_resident_id,
          reason: 'multiple_assessments_for_lead',
          detail: `Lead ${leadId} has ${items.length} orphaned assessments. Flagged — not auto-remapped. Manual review.`,
        });
      }
    } else {
      plan.push(items[0]);
    }
  }

  console.log(`${LOG} Plan: ${plan.length} remappable, ${flagged.length} flagged, ${skippedAlreadyCorrect} already correct (skipped silently).`);

  // ── DRY RUN: return plan + flags, write nothing ──
  if (dryRun) {
    return Response.json({
      success: true,
      mode: 'dry_run',
      environment: 'production',
      total_assessments: allAssessments.length,
      already_correct_skipped: skippedAlreadyCorrect,
      remap_plan_count: plan.length,
      ambiguity_flag_count: flagged.length,
      remap_plan: plan,
      ambiguity_flags: flagged,
      next_step: plan.length > 0
        ? 'Review the remap_plan. To execute, re-invoke with { "dry_run": false }.'
        : 'Nothing to remap.',
    });
  }

  // ── EXECUTE: update only InPersonAssessment.resident_id, one row at a time ──
  let updated = 0;
  const updateResults: any[] = [];
  for (const item of plan) {
    try {
      await base44.asServiceRole.entities.InPersonAssessment.update(item.assessment_id, {
        resident_id: item.target_resident_id,
      });
      console.log(`${LOG} ✓ Remapped assessment ${item.assessment_id}: ${item.current_resident_id} → ${item.target_resident_id} (${item.name})`);
      updateResults.push({ ...item, result: 'updated' });
      updated++;
    } catch (err) {
      console.error(`${LOG} ✗ Failed to remap assessment ${item.assessment_id}:`, (err as Error).message);
      updateResults.push({ ...item, result: 'error', error: (err as Error).message });
    }
  }

  return Response.json({
    success: true,
    mode: 'execute',
    environment: 'production',
    total_assessments: allAssessments.length,
    already_correct_skipped: skippedAlreadyCorrect,
    remap_planned: plan.length,
    remap_updated: updated,
    remap_errors: updateResults.filter(r => r.result === 'error').length,
    ambiguity_flag_count: flagged.length,
    updates: updateResults,
    ambiguity_flags: flagged,
  });
});
