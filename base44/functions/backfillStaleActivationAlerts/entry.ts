/**
 * backfillStaleActivationAlerts
 *
 * One-shot resolution sweep. Mirrors the same condition checks added to
 * syncSystemHealthAlerts AUTO-RESOLUTIONS 5/6/7/8 + duplicate collapse —
 * but runs immediately rather than waiting for the 15-minute timer.
 *
 * Targets these alert types (all the ones a legacy bug accumulated stale
 * rows on):
 *   - activation_billing_profile_missing
 *   - billing_profile_incomplete
 *   - activation_incomplete
 *   - resident_no_billing_profile
 *   - rsc_verify_new_resident_setup       (duplicate collapse only — no flag)
 *   - accountant_verify_new_resident_billing  (duplicate collapse only)
 *   - pending_activation                  (re-runs the existing score>=100 check)
 *
 * Idempotent — running it twice is a no-op the second time. Safe to call
 * from the admin console after the syncSystemHealthAlerts change deploys.
 *
 * Returns counts per alert type (resolved, kept, breakdown by reason).
 */
import { createClientFromRequest } from 'npm:@base44/sdk@0.8.25';

const LOG = '[backfillStaleActivationAlerts]';

// ─── SYNCED FROM src/pages/ActivationWizard.jsx (isBillableAlias) ────────
// Keep byte-for-byte in sync with the same helper in
// auditActivationFailure / verifyBillingProfilesPostActivation /
// syncSystemHealthAlerts AUTO-RESOLUTION 5/6 inline copy.
function isBillableAlias(alias, profile) {
  if (!alias) return true;
  const canonical = (alias.canonical || '').toLowerCase();
  if (canonical === 'charity_subsidy') return false;
  if (alias.manual_only === true) return false;
  if (alias.automation_enabled === false && Number(profile?.rate_amount ?? alias.default_rate ?? 0) === 0) return false;
  return true;
}
// ─── END SYNCED HELPER ──────────────────────────────────────────────────

const TARGET_TYPES = [
  'activation_billing_profile_missing',
  'billing_profile_incomplete',
  'activation_incomplete',
  'resident_no_billing_profile',
  'rsc_verify_new_resident_setup',
  'accountant_verify_new_resident_billing',
  'pending_activation',
];

const DEDUP_TYPES = new Set(TARGET_TYPES);

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);

    // Admin-only — same gate verifyBillingProfilesPostActivation uses.
    const user = await base44.auth.me();
    if (user && user.role !== 'admin') {
      return Response.json({ error: 'Admin access required' }, { status: 403 });
    }

    const now = new Date().toISOString();
    const dryRun = (() => {
      // Allow ?dry_run=1 to compute counts without writing — handy for
      // pre-merge verification.
      try {
        const url = new URL(req.url);
        return url.searchParams.get('dry_run') === '1';
      } catch { return false; }
    })();

    console.log(`${LOG} starting${dryRun ? ' (DRY RUN)' : ''}`);

    // Single batch load — same shape as syncSystemHealthAlerts.
    const [
      openAlerts,
      residents,
      billingProfiles,
      payerAliases,
    ] = await Promise.all([
      base44.asServiceRole.entities.SystemAlert.filter({ resolved_at: null }),
      base44.asServiceRole.entities.Resident.list(),
      base44.asServiceRole.entities.BillingProfile.list(),
      base44.asServiceRole.entities.PayerAlias.list(),
    ]);

    const targetAlerts = openAlerts.filter(a => TARGET_TYPES.includes(a.alert_type));
    console.log(`${LOG} ${targetAlerts.length} open target alerts to evaluate`);

    const residentById = Object.fromEntries(residents.map(r => [r.id, r]));
    const profileById = Object.fromEntries(billingProfiles.map(p => [p.id, p]));
    const aliasById = Object.fromEntries(payerAliases.map(a => [a.id, a]));
    const profilesByResident = {};
    for (const p of billingProfiles) {
      if (!profilesByResident[p.resident_id]) profilesByResident[p.resident_id] = [];
      profilesByResident[p.resident_id].push(p);
    }

    function residentHasWorkingBillableProfile(residentId) {
      const profs = (profilesByResident[residentId] || []).filter(
        p => p.status === 'active' && p.billing_active
          && p.recurring_enabled === true
          && !!p.next_invoice_date
      );
      return profs.some(p => isBillableAlias(aliasById[p.payer_alias_id], p));
    }

    // Track resolutions for the response. Per-alert detail so the caller
    // can verify which row resolved for which reason.
    const resolved = [];
    const kept = [];

    // ── Pass 1: condition-based clears ─────────────────────────────────
    for (const alert of targetAlerts) {
      let reason = null;
      const resident = alert.resident_id ? residentById[alert.resident_id] : null;

      if (alert.alert_type === 'billing_profile_incomplete') {
        const profileId = (alert.context_key || '').replace(/^incomplete_/, '');
        const profile = profileId ? profileById[profileId] : null;
        if (!profileId) {
          // No parseable id — defer to dedup pass / leave open.
        } else if (!profile) {
          reason = 'profile_deleted';
        } else {
          const alias = aliasById[profile.payer_alias_id];
          if (!isBillableAlias(alias, profile)) reason = 'profile_now_non_billable';
          else if (
            profile.status === 'active' && profile.billing_active
            && profile.recurring_enabled === true && !!profile.next_invoice_date
          ) reason = 'profile_now_complete';
        }
      } else if (alert.alert_type === 'activation_billing_profile_missing') {
        if (alert.resident_id && residentHasWorkingBillableProfile(alert.resident_id)) {
          reason = 'resident_has_working_billable_profile';
        }
      } else if (alert.alert_type === 'activation_incomplete') {
        if (resident && (resident.activation_score || 0) >= 100) {
          reason = 'activation_score_complete';
        }
      } else if (alert.alert_type === 'pending_activation') {
        if (resident && (resident.activation_score || 0) >= 100) {
          reason = 'activation_score_complete';
        }
      } else if (alert.alert_type === 'resident_no_billing_profile') {
        // If the resident now has any active billing profile, the orphan
        // condition is no longer true.
        const profs = profilesByResident[alert.resident_id] || [];
        if (profs.some(p => p.status === 'active' && p.billing_active)) {
          reason = 'resident_now_has_active_profile';
        }
      }
      // rsc_verify_new_resident_setup + accountant_verify_new_resident_billing
      // do NOT condition-resolve here — RSC verification is a separate
      // sign-off (manual button) and the accountant alert already auto-
      // resolves on first invoice in runBillingAlertSweep B.2. They are
      // handled by the dedup pass below.

      if (reason) {
        if (!dryRun) {
          await base44.asServiceRole.entities.SystemAlert.update(alert.id, {
            resolved_at: now,
            resolved_by: 'system_backfill',
            resolution_reason: reason,
          });
        }
        resolved.push({
          alert_id: alert.id,
          alert_type: alert.alert_type,
          resident_id: alert.resident_id,
          context_key: alert.context_key,
          reason,
        });
        console.log(`${LOG} ${dryRun ? 'WOULD RESOLVE' : 'RESOLVED'}: ${alert.alert_type} ${alert.id} (${reason})`);
      }
    }

    // ── Pass 2: duplicate collapse ─────────────────────────────────────
    // Among remaining open alerts (those not resolved by pass 1), group
    // by context_key + alert_type and keep the most recent.
    const resolvedIds = new Set(resolved.map(r => r.alert_id));
    const stillOpen = targetAlerts.filter(a => !resolvedIds.has(a.id));
    const dupByCtx = new Map();
    for (const a of stillOpen) {
      if (!DEDUP_TYPES.has(a.alert_type)) continue;
      const ck = `${a.alert_type}::${a.context_key || a.resident_id || 'system'}`;
      if (!dupByCtx.has(ck)) dupByCtx.set(ck, []);
      dupByCtx.get(ck).push(a);
    }
    for (const [, alerts] of dupByCtx.entries()) {
      if (alerts.length < 2) continue;
      alerts.sort((a, b) => {
        const ta = new Date(a.triggered_at || a.created_date || 0).getTime();
        const tb = new Date(b.triggered_at || b.created_date || 0).getTime();
        return tb - ta;
      });
      const survivor = alerts[0];
      for (let i = 1; i < alerts.length; i++) {
        const dup = alerts[i];
        if (!dryRun) {
          await base44.asServiceRole.entities.SystemAlert.update(dup.id, {
            resolved_at: now,
            resolved_by: 'system_backfill',
            resolution_reason: `duplicate_of_${survivor.id}`,
          });
        }
        resolved.push({
          alert_id: dup.id,
          alert_type: dup.alert_type,
          resident_id: dup.resident_id,
          context_key: dup.context_key,
          reason: 'duplicate',
          survivor_id: survivor.id,
        });
        console.log(`${LOG} ${dryRun ? 'WOULD RESOLVE' : 'RESOLVED'}: dup ${dup.alert_type} ${dup.id} (survivor=${survivor.id})`);
      }
    }

    // What remained
    const finalResolvedIds = new Set(resolved.map(r => r.alert_id));
    for (const a of targetAlerts) {
      if (!finalResolvedIds.has(a.id)) {
        kept.push({
          alert_id: a.id,
          alert_type: a.alert_type,
          resident_id: a.resident_id,
          context_key: a.context_key,
        });
      }
    }

    // Per-type breakdown for the response
    const breakdown = {};
    for (const t of TARGET_TYPES) {
      breakdown[t] = {
        before: targetAlerts.filter(a => a.alert_type === t).length,
        resolved: resolved.filter(r => r.alert_type === t).length,
        kept: kept.filter(k => k.alert_type === t).length,
      };
    }

    console.log(`${LOG} done: resolved=${resolved.length} kept=${kept.length} dry_run=${dryRun}`);

    return Response.json({
      success: true,
      dry_run: dryRun,
      resolved_count: resolved.length,
      kept_count: kept.length,
      breakdown,
      resolved,
      kept,
    });
  } catch (error) {
    console.error(`${LOG} FATAL:`, error.message);
    return Response.json({ error: error.message }, { status: 500 });
  }
});
