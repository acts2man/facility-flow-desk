/**
 * backfillActivationScores
 *
 * Recalculates activation_score for ALL placed/active residents using updated weights.
 * Run this any time the scoring formula changes.
 *
 * Scoring (max 100pts, post-placement components only):
 *   35pts — billing_active=true AND recurring_enabled=true (active billing profile)
 *   25pts — authorization_required=true AND auth dates valid (not expired)
 *   25pts — WrapPacket with all 5 doc completion fields true (see canonical helper)
 *   15pts — billing_contact_id or billing_contact_name exists on any profile
 *
 * The prior 15-pt care_baseline (InPersonAssessment) component was removed
 * pending placement go-live — see base44/_shared/computeActivationScore.ts.
 */
import { createClientFromRequest } from 'npm:@base44/sdk@0.8.25';

const LOG = '[backfillActivationScores]';

// ─── SYNCED FROM base44/_shared/computeActivationScore.ts ─────────────────
// Canonical scoring formula. Deno cannot cross-import; this is an inlined
// copy. Synced consumers: sweepUnactivatedResidents/entry.ts (backend),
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
// Canonical constants from src/lib/payerCanonical.js. Deno cannot import,
// so the strings are inlined.
function requiresWrapPacketForAlias(alias: any): boolean {
  const c = (alias?.canonical || '').toLowerCase();
  return c === 'mastercare_recuperative' || c === 'mastercare_long_term';
}

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const now = new Date();

    // Load ALL placed/active residents (full recalc, not just nulls)
    const allResidents = await base44.asServiceRole.entities.Resident.filter({
      status: { $in: ['placed', 'active'] },
    });
    console.log(`${LOG} ${allResidents.length} residents to recalculate`);

    if (allResidents.length === 0) {
      return Response.json({ success: true, message: 'No residents to process', residents_updated: 0 });
    }

    // Load active billing profiles + payer aliases. PayerAlias is needed to
    // resolve "does this resident require a wrap packet?" via canonical match.
    // WrapPacket entity is no longer fetched — submission is read off the
    // Resident.wrap_packet_submitted flag directly.
    const [allProfiles, allAliases] = await Promise.all([
      base44.asServiceRole.entities.BillingProfile.filter({ status: 'active' }),
      base44.asServiceRole.entities.PayerAlias.list(),
    ]);

    const profilesByResident = {};
    for (const p of allProfiles) {
      if (!profilesByResident[p.resident_id]) profilesByResident[p.resident_id] = [];
      profilesByResident[p.resident_id].push(p);
    }
    const aliasById = {};
    for (const a of allAliases) aliasById[a.id] = a;

    const distribution = { 0: 0, '1-29': 0, '30-49': 0, '50-74': 0, '75-99': 0, 100: 0 };
    const results = [];
    const nowStr = now.toISOString().split('T')[0];

    for (const resident of allResidents) {
      const profiles = profilesByResident[resident.id] || [];
      // Resolve "requires a wrap packet?" off the primary active profile's
      // alias. Primary first, else any active profile, else nothing.
      const primaryProfile = profiles.find(p => p.is_primary) || profiles[0] || null;
      const primaryAlias = primaryProfile?.payer_alias_id ? aliasById[primaryProfile.payer_alias_id] : null;
      const requiresWrapPacket = requiresWrapPacketForAlias(primaryAlias);

      const { score, breakdown } = computeActivationScore({
        profiles,
        requiresWrapPacket,
        wrapPacketSubmitted: resident.wrap_packet_submitted === true,
        nowStr,
      });

      // Write to resident
      await base44.asServiceRole.entities.Resident.update(resident.id, {
        activation_score: score,
      });

      const name = `${resident.first_name} ${resident.last_name}`;
      results.push({ resident: name, id: resident.id, score, breakdown });
      console.log(`${LOG} ${name}: score=${score} ${JSON.stringify(breakdown)}`);

      // Track distribution
      if (score === 0) distribution['0']++;
      else if (score <= 29) distribution['1-29']++;
      else if (score <= 49) distribution['30-49']++;
      else if (score <= 74) distribution['50-74']++;
      else if (score <= 99) distribution['75-99']++;
      else distribution['100']++;
    }

    console.log(`${LOG} DONE — ${results.length} residents updated`);
    console.log(`${LOG} Distribution: ${JSON.stringify(distribution)}`);

    return Response.json({
      success: true,
      residents_updated: results.length,
      distribution,
      details: results,
    });

  } catch (error) {
    console.error(`${LOG} FATAL:`, error.message);
    return Response.json({ error: error.message }, { status: 500 });
  }
});