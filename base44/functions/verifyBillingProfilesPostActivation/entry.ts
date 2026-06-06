/**
 * verifyBillingProfilesPostActivation
 *
 * Scheduled daily function that sweeps for residents who:
 *   1. Are marked "placed" (active assignment exists)
 *   2. Have NO active billing profiles
 *   3. Were activated >1 day ago
 *
 * These are "orphaned" residents that slipped through the activation wizard
 * without billing setup. Each generates a critical alert + audit log.
 *
 * Also verifies profiles that exist DO have recurring_enabled and next_invoice_date.
 */
import { createClientFromRequest } from 'npm:@base44/sdk@0.8.25';

// ─── SYNCED FROM src/pages/ActivationWizard.jsx (isBillableAlias) ────────
// Single source of truth for "should this profile be enforced by activation
// checks?". A charity / manual-only / automation-disabled+$0 profile is
// non-billable BY DESIGN and must NOT trip the missing-recurring sweep.
// Keep these three rules byte-for-byte in sync with ActivationWizard.jsx:31.
function isBillableAlias(alias, profile) {
  if (!alias) return true;
  const canonical = (alias.canonical || '').toLowerCase();
  if (canonical === 'charity_subsidy') return false;
  if (alias.manual_only === true) return false;
  if (alias.automation_enabled === false && Number(profile?.rate_amount ?? alias.default_rate ?? 0) === 0) return false;
  return true;
}
// ─── END SYNCED HELPER ──────────────────────────────────────────────────


// Keep in sync with the canonical source. Base44 Deno cannot cross-import.
function nameFromUser(user) {
  if (!user) return null;
  if (user.full_name && String(user.full_name).trim()) return String(user.full_name).trim();
  const composed = `${user.first_name || ''} ${user.last_name || ''}`.trim();
  if (composed) return composed;
  if (user.display_name && String(user.display_name).trim()) return String(user.display_name).trim();
  if (user.name && String(user.name).trim()) return String(user.name).trim();
  if (user.id) return `Unknown User (${String(user.id).slice(0, 8)})`;
  return null;
}
async function resolveActor(base44, eventOrUser, functionName, body) {
  const directName = nameFromUser(eventOrUser);
  if (directName) return directName;
  const userId = eventOrUser?.user_id || eventOrUser?.actor_id || eventOrUser?.triggered_by_user_id;
  if (userId) {
    try {
      const users = await base44.asServiceRole.entities.User.filter({ id: userId });
      if (users && users.length > 0) {
        const name = nameFromUser(users[0]);
        if (name) return name;
      }
    } catch { /* fall through */ }
  }
  const actorEmail = body?.data?.updated_by || body?.data?.last_modified_by || body?.data?.modified_by || body?.data?.created_by || body?.data?.last_edited_by;
  if (actorEmail && typeof actorEmail === 'string' && actorEmail.includes('@')) {
    try {
      const users = await base44.asServiceRole.entities.User.filter({ email: actorEmail });
      if (users && users.length > 0) {
        const name = nameFromUser(users[0]);
        if (name) return name;
      }
    } catch { /* fall through */ }
  }
  return `Automation: ${functionName}`;
}
// ─── END SYNCED HELPER ──────────────────────────────────────────────────

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);

    // Verify admin/system-role call
    const user = await base44.auth.me();
    if (user && user.role !== 'admin') {
      return Response.json(
        { error: 'Admin access required' },
        { status: 403 }
      );
    }

    const now = new Date();
    const oneDayAgo = new Date(now.getTime() - 24 * 60 * 60 * 1000);

    // Find all placed/active residents
    const allResidents = await base44.asServiceRole.entities.Resident.filter({
      status: 'placed',
    });

    const allAssignments = await base44.asServiceRole.entities.Assignment.filter({
      status: 'active',
    });

    const placedResidentIds = new Set(
      allAssignments.map(a => a.resident_id).filter(Boolean)
    );

    const placedResidents = allResidents.filter(r => placedResidentIds.has(r.id));

    const allProfiles = await base44.asServiceRole.entities.BillingProfile.list();
    const profilesByResident = new Map();
    for (const p of allProfiles) {
      if (!profilesByResident.has(p.resident_id)) {
        profilesByResident.set(p.resident_id, []);
      }
      profilesByResident.get(p.resident_id).push(p);
    }

    // Load all PayerAlias rows for the non-billable exclusion in Sweep 2.
    // Single batch read — same shape sweepUnactivatedResidents and
    // syncSystemHealthAlerts use, no extra per-resident reads.
    const allAliases = await base44.asServiceRole.entities.PayerAlias.list();
    const aliasById = Object.fromEntries(allAliases.map(a => [a.id, a]));

    // Load existing open alerts of both creation types ONCE so dedup checks
    // (Fix 3) are cheap. Without this each sweep would have to query per
    // context_key — multiplying read cost on every daily run.
    const [existingOrphanAlerts, existingIncompleteAlerts] = await Promise.all([
      base44.asServiceRole.entities.SystemAlert.filter({
        alert_type: 'resident_no_billing_profile',
        resolved_at: null,
      }).catch(() => []),
      base44.asServiceRole.entities.SystemAlert.filter({
        alert_type: 'billing_profile_incomplete',
        resolved_at: null,
      }).catch(() => []),
    ]);
    const openOrphanByCtx = Object.fromEntries(
      (existingOrphanAlerts || []).map(a => [a.context_key || `orphaned_${a.resident_id}`, a])
    );
    const openIncompleteByCtx = Object.fromEntries(
      (existingIncompleteAlerts || []).map(a => [a.context_key, a])
    );

    const now_iso = now.toISOString();
    const findings = [];
    const alertsCreated = [];
    const alertsSkippedDuplicate = [];
    const alertsSkippedNonBillable = [];

    // Sweep 1: Orphaned residents (placed but no billing profiles)
    for (const resident of placedResidents) {
      const profiles = profilesByResident.get(resident.id) || [];
      const activeProfiles = profiles.filter(p => p.status === 'active' && p.billing_active);

      if (activeProfiles.length === 0) {
        // Created > 1 day ago?
        const createdDate = new Date(resident.created_date);
        const isOld = createdDate < oneDayAgo;

        if (isOld) {
          // Fix 3: dedup by context_key. Without this, every daily run
          // multiplies the same orphan alert.
          const ctxKey = `orphaned_${resident.id}`;
          if (openOrphanByCtx[ctxKey]) {
            alertsSkippedDuplicate.push({ type: 'orphaned_resident', resident_id: resident.id });
            console.log(`[verifyBillingProfilesPostActivation] SKIP (dup): orphaned_${resident.id}`);
            continue;
          }

          findings.push({
            type: 'orphaned_resident',
            resident_id: resident.id,
            resident_name: `${resident.first_name} ${resident.last_name}`,
            created_date: resident.created_date,
          });

          // Create alert
           const alertTitle = `🚨 ORPHANED: ${resident.first_name} ${resident.last_name} - No Billing Profile`;
           const alert = await base44.asServiceRole.entities.SystemAlert.create({
             alert_domain: 'billing',
            alert_type: 'resident_no_billing_profile',
            severity: 'critical',
            resident_id: resident.id,
            triggered_at: now_iso,
            triggered_by_action: 'verifyBillingProfilesPostActivation',
            grace_period_minutes: 0,
            title: alertTitle,
            description: `This resident was activated (placed) but has no active billing profiles. No invoices will generate. Manual intervention required.`,
            context_key: `orphaned_${resident.id}`,
            action_url: `/residents/${resident.id}?tab=billing`,
          });

          alertsCreated.push({
            resident_id: resident.id,
            alert_id: alert.id,
          });

          // Log audit
          await base44.asServiceRole.entities.BillingAuditLog.create({
            resident_id: resident.id,
            entity_type: 'BillingProfile',
            entity_id: 'none',
            action: 'activation_orphaned_detected',
            performed_by: await resolveActor(base44, user, 'verifyBillingProfilesPostActivation'),
            performed_at: now_iso,
            notes: `Detected placed resident with no active billing profiles (created ${resident.created_date})`,
          });

          console.log(
            `[verifyBillingProfilesPostActivation] ORPHANED: ${resident.first_name} ${resident.last_name} (ID: ${resident.id})`
          );
        }
      }
    }

    // Sweep 2: Incomplete profiles (missing recurring or next_invoice_date).
    // Fix 1: skip non-billable profiles (charity / manual_only / $0 +
    // automation_disabled) — these intentionally have no recurring config
    // and are skipped by recurringBillingRun. They must not trip this check.
    // Fix 3: skip profiles that already have an open alert with the same
    // context_key so we don't multiply duplicates on every daily run.
    for (const resident of placedResidents) {
      const profiles = profilesByResident.get(resident.id) || [];
      for (const profile of profiles) {
        if (profile.status === 'active' && profile.billing_active) {
          // Fix 1: non-billable exclusion
          const alias = profile.payer_alias_id ? aliasById[profile.payer_alias_id] : null;
          if (!isBillableAlias(alias, profile)) {
            alertsSkippedNonBillable.push({
              type: 'billing_profile_incomplete',
              resident_id: resident.id,
              profile_id: profile.id,
              canonical: alias?.canonical || 'unknown',
            });
            continue;
          }

          const missing = [];
          if (!profile.recurring_enabled) missing.push('recurring_enabled');
          if (!profile.next_invoice_date) missing.push('next_invoice_date');

          if (missing.length > 0) {
            // Fix 3: dedup
            const ctxKey = `incomplete_${profile.id}`;
            if (openIncompleteByCtx[ctxKey]) {
              alertsSkippedDuplicate.push({
                type: 'billing_profile_incomplete',
                resident_id: resident.id,
                profile_id: profile.id,
              });
              console.log(`[verifyBillingProfilesPostActivation] SKIP (dup): incomplete_${profile.id}`);
              continue;
            }

            findings.push({
              type: 'incomplete_profile',
              resident_id: resident.id,
              resident_name: `${resident.first_name} ${resident.last_name}`,
              profile_id: profile.id,
              missing_fields: missing,
            });

            // Create alert
            const alertTitle = `⚠️ INCOMPLETE: ${resident.first_name} ${resident.last_name} - Billing Profile Missing Fields`;
            const alert = await base44.asServiceRole.entities.SystemAlert.create({
              alert_domain: 'billing',
              alert_type: 'billing_profile_incomplete',
              severity: 'critical',
              resident_id: resident.id,
              triggered_at: now_iso,
              triggered_by_action: 'verifyBillingProfilesPostActivation',
              grace_period_minutes: 0,
              title: alertTitle,
              description: `Billing profile ${profile.id} is missing: ${missing.join(', ')}. Invoices will not auto-generate.`,
              context_key: `incomplete_${profile.id}`,
              action_url: `/residents/${resident.id}?tab=billing`,
            });

            alertsCreated.push({
              resident_id: resident.id,
              profile_id: profile.id,
              alert_id: alert.id,
            });

            // Log audit
            await base44.asServiceRole.entities.BillingAuditLog.create({
              resident_id: resident.id,
              entity_type: 'BillingProfile',
              entity_id: profile.id,
              action: 'incomplete_profile_detected',
              performed_by: await resolveActor(base44, user, 'verifyBillingProfilesPostActivation'),
              performed_at: now_iso,
              notes: `Profile is missing fields: ${missing.join(', ')}`,
            });

            console.log(
              `[verifyBillingProfilesPostActivation] INCOMPLETE: ${resident.first_name} ${resident.last_name} / Profile ${profile.id} - missing ${missing.join(', ')}`
            );
          }
        }
      }
    }

    const summary = {
      total_placed_residents: placedResidents.length,
      orphaned_residents: findings.filter(f => f.type === 'orphaned_resident').length,
      incomplete_profiles: findings.filter(f => f.type === 'incomplete_profile').length,
      alerts_created: alertsCreated.length,
      alerts_skipped_duplicate: alertsSkippedDuplicate.length,
      alerts_skipped_non_billable: alertsSkippedNonBillable.length,
      findings,
      skipped_duplicate: alertsSkippedDuplicate,
      skipped_non_billable: alertsSkippedNonBillable,
    };

    console.log(
      `[verifyBillingProfilesPostActivation] SUMMARY: ${summary.orphaned_residents} orphaned, ${summary.incomplete_profiles} incomplete profiles, ${summary.alerts_created} alerts created`
    );

    return Response.json({
      success: true,
      summary,
      findings,
      alerts_created: alertsCreated,
    });
  } catch (error) {
    console.error('[verifyBillingProfilesPostActivation] ERROR:', error.message);
    return Response.json({ error: error.message }, { status: 500 });
  }
});