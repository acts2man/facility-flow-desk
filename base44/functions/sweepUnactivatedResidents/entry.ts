/**
 * sweepUnactivatedResidents
 *
 * Runs every 6 hours. Checks all placed residents with incomplete activation
 * (activation_score < 100) and escalates SystemAlerts based on hours since move-in.
 *
 * TIER 1 — >6h, score < 100: ensure SystemAlert exists (severity=warning, role=rsc)
 * TIER 2 — >24h, score < 80: update alert description with SLA breach notice
 * TIER 3 — >48h, score < 80: escalate to severity=critical, role=admin
 * AUTO-RESOLVE — score = 100: resolve any open pending_activation alert
 */
import { createClientFromRequest } from 'npm:@base44/sdk@0.8.25';

const LOG = '[sweepUnactivatedResidents]';

// ─── SYNCED FROM base44/_shared/computeActivationScore.ts ─────────────────
// Canonical scoring formula. Deno cannot cross-import; this is an inlined
// copy. Synced consumers: backfillActivationScores/entry.ts (backend),
// src/lib/computeActivationScore.js (frontend). Update all together.
// ──────────────────────────────────────────────────────────────────────────
function computeActivationScore({ profiles, requiresWrapPacket, wrapPacketSubmitted, nowStr }) {
  let score = 0;
  const breakdown: Record<string, number> = {};

  const activeProfile = profiles.find((p: any) => p.billing_active && p.recurring_enabled);

  if (activeProfile) { score += 35; breakdown.billing = 35; } else { breakdown.billing = 0; }

  if (activeProfile?.authorization_required) {
    const authExp = activeProfile.authorization_exp_date;
    const authStart = activeProfile.authorization_start_date;
    if (authStart && authExp && authExp >= nowStr) { score += 25; breakdown.auth = 25; }
    else if (authStart && !authExp) { score += 25; breakdown.auth = 25; }
    else { breakdown.auth = 0; }
  } else { score += 25; breakdown.auth = 25; }

  // Wrap packet: non-applicable payers get full credit (mirrors auth).
  // Applicable payers (MC Recup, MC Long-Term — caller resolves) score 25
  // iff resident.wrap_packet_submitted === true. The 5 doc checkboxes are
  // a progress tracker only.
  if (!requiresWrapPacket) { score += 25; breakdown.wrap_packet = 25; }
  else if (wrapPacketSubmitted === true) { score += 25; breakdown.wrap_packet = 25; }
  else { breakdown.wrap_packet = 0; }

  const hasContact = profiles.some((p: any) => p.billing_contact_id || p.billing_contact_name);
  if (hasContact) { score += 15; breakdown.billing_contact = 15; } else { breakdown.billing_contact = 0; }

  return { score: Math.min(100, score), breakdown };
}

// Canonical "does this resident require a wrap packet?" rule. Mirrors
// src/lib/wrapPacket.js:isMCWrapPacketResident — MC Recup OR MC Long-Term.
function requiresWrapPacketForAlias(alias: any): boolean {
  const c = (alias?.canonical || '').toLowerCase();
  return c === 'mastercare_recuperative' || c === 'mastercare_long_term';
}

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const now = new Date();

    console.log(`${LOG} Starting sweep at ${now.toISOString()}`);

    // Load all placed/active residents with a move_in_date
    const allResidents = await base44.asServiceRole.entities.Resident.filter({
      status: { $in: ['placed', 'active'] },
    });

    const candidates = allResidents.filter(r => r.move_in_date);
    console.log(`${LOG} ${candidates.length} residents with move_in_date to evaluate`);

    // Load all open pending_activation alerts in one shot for deduplication
    const openAlerts = await base44.asServiceRole.entities.SystemAlert.filter({
      alert_type: 'pending_activation',
      resolved_at: null,
    });
    // Index by resident_id for fast lookup
    const alertByResident = {};
    for (const alert of openAlerts) {
      if (alert.resident_id) alertByResident[alert.resident_id] = alert;
    }

    // Load active billing profiles + payer aliases. PayerAlias is needed to
    // resolve "does this resident require a wrap packet?" via canonical match.
    // WrapPacket entity is no longer fetched — submission is read off
    // resident.wrap_packet_submitted directly.
    const [activeProfiles, allAliases] = await Promise.all([
      base44.asServiceRole.entities.BillingProfile.filter({ status: 'active' }),
      base44.asServiceRole.entities.PayerAlias.list(),
    ]);
    const activeProfilesByResident = {};
    for (const p of activeProfiles) {
      if (!activeProfilesByResident[p.resident_id]) activeProfilesByResident[p.resident_id] = [];
      activeProfilesByResident[p.resident_id].push(p);
    }
    const aliasById = {};
    for (const a of allAliases) aliasById[a.id] = a;
    const nowStr = now.toISOString().split('T')[0];

    const results = {
      total_candidates: candidates.length,
      score_incomplete: 0,
      score_complete: 0,
      alerts_created: 0,
      alerts_updated: 0,
      alerts_resolved: 0,
      score_calculated: 0,
      tier1: [],
      tier2: [],
      tier3: [],
      resolved: [],
    };

    for (const resident of candidates) {
      const residentProfiles = activeProfilesByResident[resident.id] || [];
      const primaryProfile = residentProfiles.find(p => p.is_primary) || residentProfiles[0] || null;
      const primaryAlias = primaryProfile?.payer_alias_id ? aliasById[primaryProfile.payer_alias_id] : null;
      const requiresWrapPacket = requiresWrapPacketForAlias(primaryAlias);

      // ALWAYS recompute the 4-component score from current data, then persist
      // it. Replaces the legacy null-only guard that locked in toy 30/45
      // values forever and never refreshed as the RSC completed setup.
      const { score: computedScore } = computeActivationScore({
        profiles: residentProfiles,
        requiresWrapPacket,
        wrapPacketSubmitted: resident.wrap_packet_submitted === true,
        nowStr,
      });
      let score = computedScore;
      if (score !== resident.activation_score) {
        await base44.asServiceRole.entities.Resident.update(resident.id, { activation_score: score });
        results.score_calculated++;
        console.log(`${LOG} Recomputed score=${score} for ${resident.first_name} ${resident.last_name} (was ${resident.activation_score})`);
      }

      const residentName = `${resident.first_name} ${resident.last_name}`;
      const moveInDate = new Date(resident.move_in_date + 'T00:00:00');
      const hoursSinceMoveIn = (now - moveInDate) / (1000 * 60 * 60);

      // AUTO-RESOLVE: score is 100, close any open alert
      if (score >= 100) {
        results.score_complete++;
        const existing = alertByResident[resident.id];
        if (existing) {
          await base44.asServiceRole.entities.SystemAlert.update(existing.id, {
            resolved_at: now.toISOString(),
            resolved_by: 'system',
          });
          results.alerts_resolved++;
          results.resolved.push({ resident: residentName, alert_id: existing.id });
          console.log(`${LOG} ✓ Resolved alert for ${residentName} (score=100)`);
        }
        continue;
      }

      results.score_incomplete++;
      const existing = alertByResident[resident.id];
      const moveInStr = resident.move_in_date;

      // TIER 3 — 48+ hours, score < 80
      if (hoursSinceMoveIn > 48 && score < 80) {
        const tier3Title = `CRITICAL — Activation overdue ${residentName}`;
        const tier3Desc = `48+ hours since move-in. Activation score: ${score}%. Immediate admin review required.`;
        if (existing) {
          await base44.asServiceRole.entities.SystemAlert.update(existing.id, {
            severity: 'critical',
            title: tier3Title,
            description: tier3Desc,
            last_escalated_at: now.toISOString(),
            triggered_by_action: 'sweepUnactivatedResidents',
          });
          results.alerts_updated++;
          results.tier3.push({ resident: residentName, hours: Math.round(hoursSinceMoveIn), score, action: 'updated' });
          console.log(`${LOG} ⚠ TIER3 updated: ${residentName} — ${Math.round(hoursSinceMoveIn)}h, score=${score}`);
        } else {
          await base44.asServiceRole.entities.SystemAlert.create({
            alert_domain: 'compliance',
            alert_type: 'pending_activation',
            severity: 'critical',
            resident_id: resident.id,
            facility_id: resident.assigned_facility_id || null,
            triggered_at: now.toISOString(),
            triggered_by_action: 'sweepUnactivatedResidents',
            title: tier3Title,
            description: tier3Desc,
            action_url: `/activation/${resident.id}`,
            context_key: `pending_activation_${resident.id}`,
            last_escalated_at: now.toISOString(),
          });
          results.alerts_created++;
          results.tier3.push({ resident: residentName, hours: Math.round(hoursSinceMoveIn), score, action: 'created' });
          console.log(`${LOG} ⚠ TIER3 created: ${residentName} — ${Math.round(hoursSinceMoveIn)}h, score=${score}`);
        }
        continue;
      }

      // TIER 2 — 24+ hours, score < 80
      if (hoursSinceMoveIn > 24 && score < 80) {
        const tier2Desc = `Resident has been placed but activation is incomplete. Score: ${score}%. Move-in: ${moveInStr}. SLA BREACH — 24 hours since move-in. Supervisor review required.`;
        if (existing) {
          await base44.asServiceRole.entities.SystemAlert.update(existing.id, {
            description: tier2Desc,
            last_escalated_at: now.toISOString(),
            triggered_by_action: 'sweepUnactivatedResidents',
          });
          results.alerts_updated++;
          results.tier2.push({ resident: residentName, hours: Math.round(hoursSinceMoveIn), score, action: 'updated' });
          console.log(`${LOG} ! TIER2 updated: ${residentName} — ${Math.round(hoursSinceMoveIn)}h, score=${score}`);
        } else {
          await base44.asServiceRole.entities.SystemAlert.create({
            alert_domain: 'compliance',
            alert_type: 'pending_activation',
            severity: 'warning',
            resident_id: resident.id,
            facility_id: resident.assigned_facility_id || null,
            triggered_at: now.toISOString(),
            triggered_by_action: 'sweepUnactivatedResidents',
            title: `Pending activation — ${residentName}`,
            description: tier2Desc,
            action_url: `/activation/${resident.id}`,
            context_key: `pending_activation_${resident.id}`,
            last_escalated_at: now.toISOString(),
          });
          results.alerts_created++;
          results.tier2.push({ resident: residentName, hours: Math.round(hoursSinceMoveIn), score, action: 'created' });
          console.log(`${LOG} ! TIER2 created: ${residentName} — ${Math.round(hoursSinceMoveIn)}h, score=${score}`);
        }
        continue;
      }

      // TIER 1 — 6+ hours, score < 100 (ensure alert exists)
      if (hoursSinceMoveIn > 6) {
        if (!existing) {
          await base44.asServiceRole.entities.SystemAlert.create({
            alert_domain: 'compliance',
            alert_type: 'pending_activation',
            severity: 'warning',
            resident_id: resident.id,
            facility_id: resident.assigned_facility_id || null,
            triggered_at: now.toISOString(),
            triggered_by_action: 'sweepUnactivatedResidents',
            title: `Pending activation — ${residentName}`,
            description: `Resident has been placed but activation is incomplete. Score: ${score}%. Move-in: ${moveInStr}.`,
            action_url: `/activation/${resident.id}`,
            context_key: `pending_activation_${resident.id}`,
          });
          results.alerts_created++;
          results.tier1.push({ resident: residentName, hours: Math.round(hoursSinceMoveIn), score, action: 'created' });
          console.log(`${LOG} + TIER1 created: ${residentName} — ${Math.round(hoursSinceMoveIn)}h, score=${score}`);
        } else {
          results.tier1.push({ resident: residentName, hours: Math.round(hoursSinceMoveIn), score, action: 'exists' });
        }
      }
    }

    console.log(`${LOG} DONE — incomplete: ${results.score_incomplete}, alerts_created: ${results.alerts_created}, updated: ${results.alerts_updated}, resolved: ${results.alerts_resolved}`);

    return Response.json({
      success: true,
      run_at: now.toISOString(),
      ...results,
    });

  } catch (error) {
    console.error(`${LOG} FATAL:`, error.message);
    return Response.json({ error: error.message }, { status: 500 });
  }
});