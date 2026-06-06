/**
 * syncSystemHealthAlerts
 *
 * Bridges System Health findings to SystemAlert records.
 *
 * Runs every 15 minutes to:
 * 1. Scan for issues that System Health detects
 * 2. Create/update SystemAlert records for each issue
 * 3. Auto-resolve alerts when issues are fixed
 *
 * Issues tracked:
 * - Missing billing profiles (placed resident with no active profiles)
 * - Recuperative profiles near/exceeding 90-day limit
 * - Activation incomplete (placed resident missing billing setup)
 * - PCP bypass (override recorded without appointment scheduled)
 * - Conflicting assignments (multiple active assignments per resident)
 * - Conflicting beds (multiple active assignments per bed)
 * - Orphaned facilities (active assignment with no valid facility)
 */
import { createClientFromRequest } from 'npm:@base44/sdk@0.8.25';

const LOG = '[syncSystemHealthAlerts]';

function businessDaysSince(dateStr) {
  if (!dateStr) return 0;
  const start = new Date(dateStr);
  const today = new Date();
  let count = 0;
  const cur = new Date(start);
  while (cur < today) {
    cur.setDate(cur.getDate() + 1);
    const dow = cur.getDay();
    if (dow !== 0 && dow !== 6) count++;
  }
  return count;
}

function alertKey(alert_type, resident_id, context) {
  return `${alert_type}:${resident_id || 'system'}:${context || ''}`;
}

const SEVERITY_MAP = {
  missing_billing_profile: 'critical',
  activation_incomplete: 'critical',
  recuperative_expiring: 'warning',
  recuperative_exceeded: 'critical',
  pcp_bypass: 'warning',
  conflicting_assignments: 'critical',
  conflicting_beds: 'critical',
  orphaned_facility: 'error',
};

const GRACE_PERIODS = {
  missing_billing_profile: 24 * 60,    // 24 hours
  activation_incomplete: 24 * 60,      // 24 hours
  recuperative_expiring: 60,           // 1 hour
  recuperative_exceeded: 30,           // 30 minutes
  pcp_bypass: 120,                     // 2 hours
  conflicting_assignments: 30,         // 30 minutes
  conflicting_beds: 30,                // 30 minutes
  orphaned_facility: 60,               // 1 hour
};

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    console.log(`${LOG} Starting sync at ${new Date().toISOString()}`);

    // Load all necessary data
    const [
      residents,
      assignments,
      beds,
      rooms,
      facilities,
      billingProfiles,
      existingAlerts,
      invoices,
      collectionCases,
      payerAliases,
    ] = await Promise.all([
      base44.asServiceRole.entities.Resident.list(),
      base44.asServiceRole.entities.Assignment.list(),
      base44.asServiceRole.entities.Bed.list(),
      base44.asServiceRole.entities.Room.list(),
      base44.asServiceRole.entities.Facility.list(),
      base44.asServiceRole.entities.BillingProfile.list(),
      base44.asServiceRole.entities.SystemAlert.filter({ resolved_at: null }),
      base44.asServiceRole.entities.AccountingInvoice.list(),
      base44.asServiceRole.entities.CollectionCase.list(),
      base44.asServiceRole.entities.PayerAlias.list(),
    ]);

    // Build lookup maps
    const residentMap = Object.fromEntries(residents.map(r => [r.id, r]));
    const bedMap = Object.fromEntries(beds.map(b => [b.id, b]));
    const roomMap = Object.fromEntries(rooms.map(r => [r.id, r]));
    const facilityMap = Object.fromEntries(facilities.map(f => [f.id, f]));

    const profilesByResident = {};
    for (const p of billingProfiles) {
      if (!profilesByResident[p.resident_id]) profilesByResident[p.resident_id] = [];
      profilesByResident[p.resident_id].push(p);
    }

    const activeAssignmentsByResident = {};
    const activeAssignmentsByBed = {};
    for (const a of assignments.filter(a => a.status === 'active')) {
      if (!activeAssignmentsByResident[a.resident_id]) activeAssignmentsByResident[a.resident_id] = [];
      activeAssignmentsByResident[a.resident_id].push(a);
      if (!activeAssignmentsByBed[a.bed_id]) activeAssignmentsByBed[a.bed_id] = [];
      activeAssignmentsByBed[a.bed_id].push(a);
    }

    // Build existing alerts by key
    const existingAlertsByKey = {};
    for (const alert of existingAlerts) {
      const key = alertKey(alert.alert_type, alert.resident_id, alert.context_key);
      existingAlertsByKey[key] = alert;
    }

    const conditionsFound = new Set();
    const alertsCreated = [];
    const alertsResolved = [];
    const now = new Date().toISOString();

    // ── AUTO-RESOLUTION 1: Paid invoices ──────────────────────────────────────────
    const paidInvoiceAlerts = existingAlerts.filter(a => a.alert_type === 'overdue_invoice');
    for (const alert of paidInvoiceAlerts) {
      const invoice = invoices.find(i => i.id === alert.context_key);
      if (invoice && (invoice.status === 'paid' || invoice.status === 'void' || invoice.status === 'credit_memo')) {
        await base44.asServiceRole.entities.SystemAlert.update(alert.id, {
          resolved_at: now,
          resolved_by: 'system',
        });
        alertsResolved.push({ type: 'overdue_invoice', invoice: invoice.number });
        console.log(`${LOG} AUTO-RESOLVED: overdue_invoice ${invoice.number} (status: ${invoice.status})`);
      }
    }

    // ── AUTO-RESOLUTION 2: Collection cases closed ────────────────────────────────
    const collectionAlerts = existingAlerts.filter(a => a.alert_type === 'collection_case_stale' || a.alert_type === 'collection_overdue');
    for (const alert of collectionAlerts) {
      const collectionCase = collectionCases.find(c => c.id === alert.context_key);
      if (collectionCase && (collectionCase.status === 'closed' || collectionCase.status === 'resolved')) {
        await base44.asServiceRole.entities.SystemAlert.update(alert.id, {
          resolved_at: now,
          resolved_by: 'system',
        });
        alertsResolved.push({ type: alert.alert_type, caseId: collectionCase.id });
        console.log(`${LOG} AUTO-RESOLVED: ${alert.alert_type} (case closed)`);
      }
    }

    // ── AUTO-RESOLUTION 3: Activation complete (score >= 100) ────────────────────
    const activationAlerts = existingAlerts.filter(a => a.alert_type === 'pending_activation');
    for (const alert of activationAlerts) {
      const resident = residents.find(r => r.id === alert.resident_id);
      if (resident && resident.activation_score >= 100) {
        await base44.asServiceRole.entities.SystemAlert.update(alert.id, {
          resolved_at: now,
          resolved_by: 'system',
        });
        alertsResolved.push({ type: 'pending_activation', resident: `${resident.first_name} ${resident.last_name}` });
        console.log(`${LOG} AUTO-RESOLVED: pending_activation for ${resident.first_name} ${resident.last_name}`);
      }
    }

    // ── AUTO-RESOLUTION 4: Activation check complete ───────────────────────────────

    // ── AUTO-RESOLUTION 5/6/7/8 — condition-based clears for activation-
    //    related alerts. Reuses the already-loaded `residents`,
    //    `billingProfiles`, `payerAliases`, and `existingAlerts` arrays —
    //    no extra DB reads on the 15-minute schedule.
    //
    //    Maps mirror those used elsewhere in this file. profilesByResident
    //    is already built above for ISSUE 1; we just need a per-id lookup
    //    for the orphan check and an alias map for billability.
    const aliasByIdForAuto = Object.fromEntries(payerAliases.map(a => [a.id, a]));
    const profileById = Object.fromEntries(billingProfiles.map(p => [p.id, p]));

    // Single source of truth for "should this profile still be considered
    // by activation checks?" Mirrors ActivationWizard.jsx:31 and the same
    // SYNCED helper added to verifyBillingProfilesPostActivation /
    // auditActivationFailure in this PR.
    function isBillableAliasInline(alias, profile) {
      if (!alias) return true;
      const canonical = (alias.canonical || '').toLowerCase();
      if (canonical === 'charity_subsidy') return false;
      if (alias.manual_only === true) return false;
      if (alias.automation_enabled === false && Number(profile?.rate_amount ?? alias.default_rate ?? 0) === 0) return false;
      return true;
    }

    function residentHasWorkingBillableProfile(residentId) {
      const profs = (profilesByResident[residentId] || []).filter(
        p => p.status === 'active' && p.billing_active
          && p.recurring_enabled === true
          && !!p.next_invoice_date
      );
      return profs.some(p => isBillableAliasInline(aliasByIdForAuto[p.payer_alias_id], p));
    }

    // ── AUTO-RESOLUTION 5: billing_profile_incomplete ──────────────────────
    // Resolve when the cited profile (context_key='incomplete_<profile.id>')
    // either: no longer exists (orphan, Fix 4), is no longer billable, or
    // is now fully configured (recurring_enabled + next_invoice_date set).
    const incompleteAlerts = existingAlerts.filter(a => a.alert_type === 'billing_profile_incomplete');
    for (const alert of incompleteAlerts) {
      const profileId = (alert.context_key || '').replace(/^incomplete_/, '');
      if (!profileId) continue;
      const profile = profileById[profileId];
      let resolveReason = null;
      if (!profile) {
        // Fix 4 orphan branch — the referenced profile was deleted.
        resolveReason = 'profile_deleted';
      } else {
        const alias = aliasByIdForAuto[profile.payer_alias_id];
        if (!isBillableAliasInline(alias, profile)) {
          resolveReason = 'profile_now_non_billable';
        } else if (
          profile.status === 'active'
          && profile.billing_active
          && profile.recurring_enabled === true
          && !!profile.next_invoice_date
        ) {
          resolveReason = 'profile_now_complete';
        }
      }
      if (resolveReason) {
        await base44.asServiceRole.entities.SystemAlert.update(alert.id, {
          resolved_at: now,
          resolved_by: 'system',
          resolution_reason: resolveReason,
        });
        alertsResolved.push({ type: 'billing_profile_incomplete', alert_id: alert.id, reason: resolveReason });
        console.log(`${LOG} AUTO-RESOLVED: billing_profile_incomplete (${resolveReason}) alert=${alert.id}`);
      }
    }

    // ── AUTO-RESOLUTION 6: activation_billing_profile_missing ──────────────
    // The "⚠️ ACTIVATION FAILURE" alert created by auditActivationFailure.
    // Resolve when the resident now has at least one billable, active,
    // recurring-enabled, next_invoice_date-set profile. Also resolves
    // orphan cases where the resident now has any working profile (covers
    // the deletion-of-original case — the fix is to have ANY working
    // billable profile, not the specific one referenced in the description).
    const activationFailAlerts = existingAlerts.filter(a => a.alert_type === 'activation_billing_profile_missing');
    for (const alert of activationFailAlerts) {
      if (!alert.resident_id) continue;
      if (residentHasWorkingBillableProfile(alert.resident_id)) {
        await base44.asServiceRole.entities.SystemAlert.update(alert.id, {
          resolved_at: now,
          resolved_by: 'system',
          resolution_reason: 'resident_has_working_billable_profile',
        });
        alertsResolved.push({ type: 'activation_billing_profile_missing', alert_id: alert.id });
        console.log(`${LOG} AUTO-RESOLVED: activation_billing_profile_missing alert=${alert.id} resident=${alert.resident_id}`);
      }
    }

    // ── AUTO-RESOLUTION 7: activation_incomplete ──────────────────────────
    // Created by fireActivationIncompleteAlert when staff exits the wizard
    // mid-flow. Resolve when the resident's activation_score reaches 100
    // (same gate that already closes pending_activation in block 3 above).
    const activationIncompleteAlerts = existingAlerts.filter(a => a.alert_type === 'activation_incomplete');
    for (const alert of activationIncompleteAlerts) {
      const resident = residents.find(r => r.id === alert.resident_id);
      if (resident && (resident.activation_score || 0) >= 100) {
        await base44.asServiceRole.entities.SystemAlert.update(alert.id, {
          resolved_at: now,
          resolved_by: 'system',
          resolution_reason: 'activation_score_complete',
        });
        alertsResolved.push({ type: 'activation_incomplete', resident: `${resident.first_name} ${resident.last_name}` });
        console.log(`${LOG} AUTO-RESOLVED: activation_incomplete for ${resident.first_name} ${resident.last_name}`);
      }
    }

    // ── AUTO-RESOLUTION 8: orphan profile-id references ───────────────────
    // (Defense in depth — block 5 already handles this for the
    // billing_profile_incomplete type. Block 8 is the place to add other
    // profile-keyed types in future.)
    // NOTE: activation_billing_profile_missing uses a resident-scoped
    // context_key ('activation_failure_<resident_id>_<error_type>'), not
    // a profile id, so block 6's resident-level check is the correct
    // resolver. There are no other open alert_types in this codebase whose
    // context_key parses to a profile id today.

    // ── DUPLICATE COLLAPSE: same context_key + resolved_at=null ────────────
    // Some legacy creators (early ActivationWizard.handleActivate and the
    // runBillingAlertSweep B.1 backstop) raced and produced duplicate
    // verify_new_resident_* alerts for the same resident. Collapse them
    // here so the operator sees one row per context_key. Keeps the most
    // recently triggered open row, resolves the rest as
    // 'duplicate_of_<id>'. We do NOT touch the surviving row — manual
    // sign-off (the "Mark as Verified" button) still has to land.
    //
    // Scoped to alert_types that are known to be context_key-unique by
    // design so we don't accidentally collapse two legitimately-distinct
    // open alerts.
    const DEDUP_TYPES = new Set([
      'rsc_verify_new_resident_setup',
      'accountant_verify_new_resident_billing',
      'activation_billing_profile_missing',
      'activation_incomplete',
      'billing_profile_incomplete',
      'resident_no_billing_profile',
    ]);
    const dupByCtx = new Map();
    for (const a of existingAlerts) {
      if (!DEDUP_TYPES.has(a.alert_type)) continue;
      // Skip alerts we already resolved earlier in this pass — the in-
      // memory existingAlerts array still shows them as open.
      if (alertsResolved.some(r => r.alert_id === a.id)) continue;
      const ck = a.context_key || `${a.alert_type}:${a.resident_id || 'system'}`;
      if (!dupByCtx.has(ck)) dupByCtx.set(ck, []);
      dupByCtx.get(ck).push(a);
    }
    for (const [ck, alerts] of dupByCtx.entries()) {
      if (alerts.length < 2) continue;
      // Keep the most recently triggered one
      alerts.sort((a, b) => {
        const ta = new Date(a.triggered_at || a.created_date || 0).getTime();
        const tb = new Date(b.triggered_at || b.created_date || 0).getTime();
        return tb - ta;
      });
      const survivor = alerts[0];
      for (let i = 1; i < alerts.length; i++) {
        const dup = alerts[i];
        await base44.asServiceRole.entities.SystemAlert.update(dup.id, {
          resolved_at: now,
          resolved_by: 'system',
          resolution_reason: `duplicate_of_${survivor.id}`,
        });
        alertsResolved.push({ type: dup.alert_type, alert_id: dup.id, reason: 'duplicate' });
        console.log(`${LOG} AUTO-RESOLVED: duplicate ${dup.alert_type} ${dup.id} (survivor=${survivor.id})`);
      }
    }

    // ── CREATION 3: 14-day collection dormancy check ───────────────────────────────
    const today = new Date();
    const dormancyThreshold = new Date(today.getTime() - 14 * 24 * 60 * 60 * 1000);
    for (const collectionCase of collectionCases) {
      if (collectionCase.status !== 'active' && collectionCase.status !== 'open') continue;

      const lastActivityDate = collectionCase.last_activity_at ? new Date(collectionCase.last_activity_at) : new Date(collectionCase.created_date);
      if (lastActivityDate > dormancyThreshold) continue;

      const key = alertKey('collection_dormant', collectionCase.resident_id, collectionCase.id);
      conditionsFound.add(key);

      if (!existingAlertsByKey[key]) {
        const resident = residentMap[collectionCase.resident_id];
        const name = resident ? `${resident.first_name || ''} ${resident.last_name || ''}`.trim() : 'Unknown';
        
        await base44.asServiceRole.entities.SystemAlert.create({
          alert_domain: 'billing',
          alert_type: 'collection_dormant',
          severity: 'critical',
          resident_id: collectionCase.resident_id,
          facility_id: collectionCase.facility_id || null,
          triggered_at: now,
          triggered_by_action: 'system_health_sync',
          grace_period_minutes: 60,
          title: `Collection case dormant 14 days — ${name}`,
          description: `No collection activity logged in 14+ days. Immediate follow-up required. Balance: $${(collectionCase.balance_due || 0).toFixed(2)}`,
          action_url: `/residents/${collectionCase.resident_id}?tab=billing`,
          context_key: collectionCase.id,
          assigned_role: 'admin',
        });
        alertsCreated.push({ type: 'collection_dormant', resident: name });
        console.log(`${LOG} CREATED: collection_dormant for ${name}`);
      }
    }

    // ── ISSUE 1: Missing billing profile (placed resident with no active billing) ─
    for (const resident of residents) {
      if (resident.status !== 'placed') continue;

      const hasActiveAssignment = activeAssignmentsByResident[resident.id]?.length > 0;
      if (!hasActiveAssignment) continue;

      const profiles = profilesByResident[resident.id] || [];
      const hasActiveProfile = profiles.some(p => p.status === 'active' && p.billing_active);

      if (!hasActiveProfile) {
        const key = alertKey('missing_billing_profile', resident.id, '');
        conditionsFound.add(key);

        if (!existingAlertsByKey[key]) {
          const name = `${resident.first_name || ''} ${resident.last_name || ''}`.trim();
          await base44.asServiceRole.entities.SystemAlert.create({
            alert_domain: 'billing',
            alert_type: 'missing_billing_profile',
            severity: SEVERITY_MAP.missing_billing_profile,
            resident_id: resident.id,
            facility_id: resident.assigned_facility_id || null,
            triggered_at: now,
            triggered_by_action: 'system_health_sync',
            grace_period_minutes: GRACE_PERIODS.missing_billing_profile,
            title: `${name} — No active billing profile`,
            description: `${name} is placed with an active assignment but has no active billing profile. Invoices cannot be generated.`,
            action_url: `/residents/${resident.id}?tab=billing`,
            context_key: '',
            assigned_role: 'resident_services_coordinator',
          });
          alertsCreated.push({ type: 'missing_billing_profile', resident: name });
          console.log(`${LOG} CREATED: missing_billing_profile for ${name}`);
        }
      }
    }

    // ── ISSUE 2: Recuperative expiring or exceeded ──────────────────────────────
    for (const profile of billingProfiles.filter(p => p.billing_type === 'recuperative' && p.status === 'active')) {
      if (!profile.recoup_start_date && !profile.start_date) continue;

      const startDate = new Date(profile.recoup_start_date || profile.start_date);
      const today = new Date();
      const daysElapsed = Math.floor((today - startDate) / (1000 * 60 * 60 * 24)) + 1;

      const resident = residentMap[profile.resident_id];
      const name = resident ? `${resident.first_name || ''} ${resident.last_name || ''}`.trim() : 'Unknown';

      // Exceeded (>90 days)
      if (daysElapsed > 90) {
        const key = alertKey('recuperative_exceeded', profile.resident_id, profile.id);
        conditionsFound.add(key);

        if (!existingAlertsByKey[key]) {
          await base44.asServiceRole.entities.SystemAlert.create({
            alert_domain: 'billing',
            alert_type: 'recuperative_exceeded',
            severity: SEVERITY_MAP.recuperative_exceeded,
            resident_id: profile.resident_id,
            facility_id: resident?.assigned_facility_id || null,
            triggered_at: now,
            triggered_by_action: 'system_health_sync',
            grace_period_minutes: GRACE_PERIODS.recuperative_exceeded,
            title: `${name} — Recuperative authorization exceeded`,
            description: `${name} has exceeded the 90-day MasterCare Recuperative limit (${daysElapsed} days). Immediate action required to transition to Long-Term or discharge.`,
            action_url: `/residents/${profile.resident_id}?tab=billing`,
            context_key: profile.id,
            assigned_role: 'resident_services_coordinator',
          });
          alertsCreated.push({ type: 'recuperative_exceeded', resident: name, days: daysElapsed });
          console.log(`${LOG} CREATED: recuperative_exceeded for ${name} (${daysElapsed}d)`);
        }
      }
      // Expiring (75-90 days)
      else if (daysElapsed >= 75) {
        const key = alertKey('recuperative_expiring', profile.resident_id, profile.id);
        conditionsFound.add(key);

        if (!existingAlertsByKey[key]) {
          await base44.asServiceRole.entities.SystemAlert.create({
            alert_domain: 'billing',
            alert_type: 'recuperative_expiring',
            severity: SEVERITY_MAP.recuperative_expiring,
            resident_id: profile.resident_id,
            facility_id: resident?.assigned_facility_id || null,
            triggered_at: now,
            triggered_by_action: 'system_health_sync',
            grace_period_minutes: GRACE_PERIODS.recuperative_expiring,
            title: `${name} — Recuperative authorization expiring`,
            description: `${name} has been on MasterCare Recuperative for ${daysElapsed} days. Only ${90 - daysElapsed} days remain. Confirm re-authorization or plan transition.`,
            action_url: `/residents/${profile.resident_id}?tab=billing`,
            context_key: profile.id,
            assigned_role: 'resident_services_coordinator',
          });
          alertsCreated.push({ type: 'recuperative_expiring', resident: name, days: daysElapsed });
          console.log(`${LOG} CREATED: recuperative_expiring for ${name} (${daysElapsed}d)`);
        }
      }
    }

    // PCP bypass alerts removed. firePCPAlert creates `pcp_override` as the
    // canonical alert. See P2.5b for context.
    //
    // ── ISSUE 3a (P2.5b): PCP bypass expired — fire pcp_bypass_expired ──────
    // For each resident on override with an expiration date in the past
    // and no resolved_at yet: stamp resolved_at, auto-resolve any open
    // pcp_override alert for them, and raise a pcp_bypass_expired alert
    // routed to RSC.
    const todayDate = (() => { const d = new Date(); d.setHours(0,0,0,0); return d; })();
    for (const resident of residents) {
      try {
        if (resident.pcp_status !== 'override') continue;
        if (!resident.pcp_override_expires_at) continue;
        if (resident.pcp_override_resolved_at) continue;
        const expMs = new Date(resident.pcp_override_expires_at + 'T00:00:00').getTime();
        if (!Number.isFinite(expMs) || expMs >= todayDate.getTime()) continue;

        const name = `${resident.first_name || ''} ${resident.last_name || ''}`.trim() || 'Resident';

        // 1. Stamp resolved_at on the resident
        try {
          await base44.asServiceRole.entities.Resident.update(resident.id, {
            pcp_override_resolved_at: now,
          });
        } catch (err) {
          console.warn(`${LOG} pcp_bypass_expired: failed to stamp resolved_at on resident ${resident.id}: ${err.message}`);
        }

        // 2. Auto-resolve any open pcp_override alert for this resident
        try {
          const openOverrideAlerts = (existingAlerts || []).filter(
            a => a.alert_type === 'pcp_override' && a.resident_id === resident.id && !a.resolved_at
          );
          for (const a of openOverrideAlerts) {
            await base44.asServiceRole.entities.SystemAlert.update(a.id, {
              resolved_at: now,
              resolved_by: 'bypass_expired_auto_resolved',
            });
          }
        } catch (err) {
          console.warn(`${LOG} pcp_bypass_expired: open pcp_override resolve failed for resident ${resident.id}: ${err.message}`);
        }

        // 3. Raise pcp_bypass_expired (singleton per resident).
        try {
          const ctx = `pcp_bypass_expired_${resident.id}`;
          const already = (existingAlerts || []).some(
            a => a.alert_type === 'pcp_bypass_expired' && a.context_key === ctx && !a.resolved_at
          );
          if (!already) {
            await base44.asServiceRole.entities.SystemAlert.create({
              alert_domain: 'compliance',
              alert_type: 'pcp_bypass_expired',
              severity: 'warning',
              resident_id: resident.id,
              facility_id: resident.assigned_facility_id || null,
              triggered_at: now,
              triggered_by_action: 'system_health_sync',
              grace_period_minutes: 0,
              assigned_role: 'resident_services_coordinator',
              notify_roles: ['resident_services_coordinator'],
              title: `PCP bypass expired — ${name}`,
              description: `Bypass expired on ${resident.pcp_override_expires_at}. Reason was: ${resident.pcp_override_reason_category || 'unspecified'}. Re-evaluate PCP plan.`,
              action_url: `/residents/${resident.id}`,
              context_key: ctx,
            });
            alertsCreated.push({ type: 'pcp_bypass_expired', resident: name });
            console.log(`${LOG} CREATED: pcp_bypass_expired for ${name}`);
          }
        } catch (err) {
          console.warn(`${LOG} pcp_bypass_expired: create failed for resident ${resident.id}: ${err.message}`);
        }
      } catch (perRowErr) {
        console.warn(`${LOG} pcp_bypass_expired: row failure resident=${resident.id}: ${perRowErr.message}`);
      }
    }

    // ── ISSUE 3b (P2.5b): Auto-resolve pcp_override when status changes ─────
    // If resident.pcp_status !== 'override' but an open pcp_override alert
    // still exists, resolve it.
    try {
      const residentsById = Object.fromEntries(residents.map(r => [r.id, r]));
      const openOverrideAlerts = (existingAlerts || []).filter(
        a => a.alert_type === 'pcp_override' && !a.resolved_at
      );
      for (const a of openOverrideAlerts) {
        try {
          const r = residentsById[a.resident_id];
          if (!r) continue; // resident missing — leave alert alone (different orphan-cleanup concern)
          if (r.pcp_status === 'override') continue;
          await base44.asServiceRole.entities.SystemAlert.update(a.id, {
            resolved_at: now,
            resolved_by: 'status_changed_auto_resolved',
          });
          console.log(`${LOG} RESOLVED: pcp_override (status changed off override) resident=${a.resident_id}`);
        } catch (err) {
          console.warn(`${LOG} pcp_override resolve failed alert=${a.id}: ${err.message}`);
        }
      }
    } catch (err) {
      console.warn(`${LOG} pcp_override status-change pass failed: ${err.message}`);
    }

    // ── ISSUE: Wrap packet not submitted (MC Recuperative residents) ──────────
    const aliasMap = Object.fromEntries(payerAliases.map(a => [a.id, a]));

    const recupResidentIds = new Set(
      billingProfiles
        .filter(p => {
          if (p.status !== 'active') return false;
          const alias = aliasMap[p.payer_alias_id];
          return alias?.canonical?.toLowerCase().includes('recuperative');
        })
        .map(p => p.resident_id)
    );

    for (const resident of residents) {
      if (!recupResidentIds.has(resident.id)) continue;
      if (resident.wrap_packet_submitted) continue;
      if (!resident.move_in_date) continue;

      const bizDays = businessDaysSince(resident.move_in_date);
      const name = `${resident.first_name || ''} ${resident.last_name || ''}`.trim();

      if (bizDays >= 3) {
        const key = alertKey('wrap_packet_due', resident.id, '');
        conditionsFound.add(key);
        if (!existingAlertsByKey[key]) {
          await base44.asServiceRole.entities.SystemAlert.create({
            alert_domain: 'billing',
            alert_type: 'wrap_packet_due',
            severity: 'warning',
            resident_id: resident.id,
            facility_id: resident.assigned_facility_id || null,
            triggered_at: now,
            triggered_by_action: 'system_health_sync',
            grace_period_minutes: 60,
            title: `${name} — Wrap Packet due (Day ${bizDays})`,
            description: `MC Recuperative wrap packet has not been submitted. ${bizDays} business days since move-in. Deadline is 5 business days.`,
            action_url: `/residents/${resident.id}?tab=billing`,
            context_key: '',
            assigned_role: 'resident_services_coordinator',
          });
          alertsCreated.push({ type: 'wrap_packet_due', resident: name, bizDays });
          console.log(`${LOG} CREATED: wrap_packet_due for ${name} (${bizDays} biz days)`);
        }
      }

      if (bizDays >= 5) {
        const key = alertKey('wrap_packet_overdue', resident.id, '');
        conditionsFound.add(key);
        if (!existingAlertsByKey[key]) {
          await base44.asServiceRole.entities.SystemAlert.create({
            alert_domain: 'billing',
            alert_type: 'wrap_packet_overdue',
            severity: 'critical',
            resident_id: resident.id,
            facility_id: resident.assigned_facility_id || null,
            triggered_at: now,
            triggered_by_action: 'system_health_sync',
            grace_period_minutes: 30,
            title: `${name} — Wrap Packet OVERDUE (Day ${bizDays})`,
            description: `MC Recuperative wrap packet is overdue. ${bizDays} business days since move-in. Immediate submission required.`,
            action_url: `/residents/${resident.id}?tab=billing`,
            context_key: '',
            assigned_role: 'resident_services_coordinator',
          });
          alertsCreated.push({ type: 'wrap_packet_overdue', resident: name, bizDays });
          console.log(`${LOG} CREATED: wrap_packet_overdue for ${name} (${bizDays} biz days)`);
        }
      }
    }

    // ── ISSUE: Wrap packet missing on MC Long-Term (presence flag, no clock) ──
    // MC Long-Term residents also owe a wrap-packet submission, but the sharp
    // 3/5-day move-in countdown above is intentionally Recup-only — LT
    // residents often arrive via mid-stay conversion or as legacy imports
    // where days-since-move-in is meaningless. This is a presence flag only:
    // "no submission on file" → one steady warning, no Day-N escalation.
    //
    // Mutual exclusivity with Recup: we skip any resident already in
    // recupResidentIds, so Recup's 3/5-day move-in alerts own those residents
    // and this alert owns MC LT residents. A resident in mid-Recup→LT
    // conversion (both profiles active) stays with Recup until the Recup
    // profile deactivates.
    //
    // Auto-resolve happens in the wrap-packet status-change pass below — it
    // already handles wrap_packet_submitted OR wrap_packet_resolved_at,
    // identical to the Recup logic.
    const mcLongTermResidentIds = new Set(
      billingProfiles
        .filter(p => {
          if (p.status !== 'active') return false;
          if (p.is_primary !== true) return false; // primary alias only
          const alias = aliasMap[p.payer_alias_id];
          return (alias?.canonical || '').toLowerCase() === 'mastercare_long_term';
        })
        .map(p => p.resident_id)
    );

    for (const resident of residents) {
      if (!mcLongTermResidentIds.has(resident.id)) continue;
      if (recupResidentIds.has(resident.id)) continue; // Recup owns this resident
      if (resident.wrap_packet_submitted) continue;
      if (resident.wrap_packet_resolved_at) continue;

      const key = alertKey('mc_lt_wrap_packet_missing', resident.id, '');
      conditionsFound.add(key);
      if (existingAlertsByKey[key]) continue; // already open

      const name = `${resident.first_name || ''} ${resident.last_name || ''}`.trim();
      await base44.asServiceRole.entities.SystemAlert.create({
        alert_domain: 'billing',
        alert_type: 'mc_lt_wrap_packet_missing',
        severity: 'warning',
        resident_id: resident.id,
        facility_id: resident.assigned_facility_id || null,
        triggered_at: now,
        triggered_by_action: 'system_health_sync',
        grace_period_minutes: 60,
        title: `${name} — MC Long-Term wrap packet not on file`,
        description: `MC Long-Term resident has no wrap-packet submission on record. Submit the wrap packet, mark as submitted (outside CRM), or — for legacy/already-wrapped residents — mark resolved on the resident's billing tab.`,
        action_url: `/residents/${resident.id}?tab=billing`,
        context_key: '',
        assigned_role: 'resident_services_coordinator',
      });
      alertsCreated.push({ type: 'mc_lt_wrap_packet_missing', resident: name });
      console.log(`${LOG} CREATED: mc_lt_wrap_packet_missing for ${name}`);
    }

    // ── Auto-resolve wrap_packet_due / wrap_packet_overdue / mc_lt_wrap_packet_missing ──
    // Once a resident leaves pending state — wrap_packet_submitted=true OR
    // wrap_packet_resolved_at is set (B.7 stamped it, or wizard pre-stamped on
    // import) — close any open alerts. Mirrors the pcp_override status-change
    // pattern earlier in this file. All three alert types use the same two
    // signals, so one loop handles them all.
    try {
      const residentsByIdForWrap = Object.fromEntries(residents.map(r => [r.id, r]));
      const openWrapAlerts = (existingAlerts || []).filter(
        a => (a.alert_type === 'wrap_packet_due' || a.alert_type === 'wrap_packet_overdue' || a.alert_type === 'mc_lt_wrap_packet_missing') && !a.resolved_at
      );
      for (const a of openWrapAlerts) {
        try {
          const r = residentsByIdForWrap[a.resident_id];
          if (!r) continue;
          const cleared = !!r.wrap_packet_submitted || !!r.wrap_packet_resolved_at;
          if (!cleared) continue;
          await base44.asServiceRole.entities.SystemAlert.update(a.id, {
            resolved_at: now,
            resolved_by: r.wrap_packet_submitted ? 'wrap_packet_submitted_auto_resolved' : 'wrap_packet_resolved_auto_resolved',
          });
          console.log(`${LOG} RESOLVED: ${a.alert_type} (wrap packet no longer pending) resident=${a.resident_id}`);
        } catch (err) {
          console.warn(`${LOG} wrap_packet resolve failed alert=${a.id}: ${err.message}`);
        }
      }
    } catch (err) {
      console.warn(`${LOG} wrap_packet status-change pass failed: ${err.message}`);
    }

    // ── ISSUE 4: Conflicting assignments (multiple active per resident) ────────
    for (const [residentId, assignmentList] of Object.entries(activeAssignmentsByResident)) {
      if (assignmentList.length <= 1) continue;

      const resident = residentMap[residentId];
      const name = resident ? `${resident.first_name || ''} ${resident.last_name || ''}`.trim() : 'Unknown';
      const key = alertKey('conflicting_assignments', residentId, '');
      conditionsFound.add(key);

      if (!existingAlertsByKey[key]) {
        await base44.asServiceRole.entities.SystemAlert.create({
          alert_domain: 'system',
          alert_type: 'conflicting_assignments',
          severity: SEVERITY_MAP.conflicting_assignments,
          resident_id: residentId,
          facility_id: resident?.assigned_facility_id || null,
          triggered_at: now,
          triggered_by_action: 'system_health_sync',
          grace_period_minutes: GRACE_PERIODS.conflicting_assignments,
          title: `${name} — Multiple active assignments`,
          description: `${name} has ${assignmentList.length} active assignments. Only one should be active. Close duplicates immediately.`,
          action_url: `/system-health`,
          context_key: '',
          assigned_role: 'admin',
        });
        alertsCreated.push({ type: 'conflicting_assignments', resident: name });
        console.log(`${LOG} CREATED: conflicting_assignments for ${name}`);
      }
    }

    // ── ISSUE 5: Conflicting beds (multiple active assignments per bed) ────────
    for (const [bedId, assignmentList] of Object.entries(activeAssignmentsByBed)) {
      if (assignmentList.length <= 1) continue;

      const bed = bedMap[bedId];
      const room = bed ? roomMap[bed.room_id] : null;
      const facility = room ? facilityMap[room.facility_id] : null;
      const key = alertKey('conflicting_beds', null, bedId);
      conditionsFound.add(key);

      if (!existingAlertsByKey[key]) {
        const bedLabel = bed?.bed_label || bedId;
        const roomLabel = room?.room_number || '?';
        const facilityName = facility?.name || 'Unknown';

        await base44.asServiceRole.entities.SystemAlert.create({
          alert_domain: 'system',
          alert_type: 'conflicting_beds',
          severity: SEVERITY_MAP.conflicting_beds,
          facility_id: facility?.id || null,
          triggered_at: now,
          triggered_by_action: 'system_health_sync',
          grace_period_minutes: GRACE_PERIODS.conflicting_beds,
          title: `Bed conflict — ${facilityName} Room ${roomLabel} Bed ${bedLabel}`,
          description: `This bed has ${assignmentList.length} active assignments. Only one resident should occupy a bed.`,
          action_url: `/system-health`,
          context_key: bedId,
          assigned_role: 'admin',
        });
        alertsCreated.push({ type: 'conflicting_beds', bed: bedLabel });
        console.log(`${LOG} CREATED: conflicting_beds for bed ${bedLabel}`);
      }
    }

    // ── ISSUE 6: Orphaned facilities (active assignment with no valid facility) ─
    for (const assignment of assignments.filter(a => a.status === 'active')) {
      const bed = bedMap[assignment.bed_id];
      const room = bed ? roomMap[bed.room_id] : null;
      const facility = room ? facilityMap[room.facility_id] : null;

      if (facility) continue; // valid facility found

      const resident = residentMap[assignment.resident_id];
      const name = resident ? `${resident.first_name || ''} ${resident.last_name || ''}`.trim() : 'Unknown';
      const key = alertKey('orphaned_facility', assignment.resident_id, assignment.id);
      conditionsFound.add(key);

      if (!existingAlertsByKey[key]) {
        await base44.asServiceRole.entities.SystemAlert.create({
          alert_domain: 'system',
          alert_type: 'orphaned_facility',
          severity: SEVERITY_MAP.orphaned_facility,
          resident_id: assignment.resident_id,
          triggered_at: now,
          triggered_by_action: 'system_health_sync',
          grace_period_minutes: GRACE_PERIODS.orphaned_facility,
          title: `${name} — No facility found`,
          description: `${name} has an active assignment but the facility/room/bed chain is broken.`,
          action_url: `/system-health`,
          context_key: assignment.id,
          assigned_role: 'admin',
        });
        alertsCreated.push({ type: 'orphaned_facility', resident: name });
        console.log(`${LOG} CREATED: orphaned_facility for ${name}`);
      }
    }

    // ── DELIVERY HEALTH: email failure rate, manual delivery aging, portal upload aging ──
    try {
      const allInvoices = invoices || [];
      const nowMs = Date.now();
      const todayStr = now.slice(0, 10);

      // (a) Email delivery failure rate (last 24h)
      const dayAgoMs = nowMs - 24 * 60 * 60 * 1000;
      let attempts24h = 0;
      let failures24h = 0;
      for (const inv of allInvoices) {
        if (!inv.last_delivery_attempted_at) continue;
        const t = new Date(inv.last_delivery_attempted_at).getTime();
        if (isNaN(t) || t < dayAgoMs) continue;
        attempts24h++;
        if (inv.delivery_status === 'failed') failures24h++;
      }
      const failureRate = attempts24h > 0 ? failures24h / attempts24h : 0;
      if (attempts24h > 10 && failureRate > 0.05) {
        const ctx = `email_degradation_${todayStr}`;
        const key = alertKey('email_delivery_degraded', null, ctx);
        conditionsFound.add(key);
        if (!existingAlertsByKey[key]) {
          await base44.asServiceRole.entities.SystemAlert.create({
            alert_domain: 'system',
            alert_type: 'email_delivery_degraded',
            severity: 'critical',
            triggered_at: now,
            triggered_by_action: 'system_health_sync',
            grace_period_minutes: 0,
            notify_roles: ['accounting_manager'],
            title: `Email delivery degraded: ${(failureRate * 100).toFixed(1)}% failure rate on ${attempts24h} attempts in last 24h`,
            description: `${failures24h} of ${attempts24h} invoice email attempts failed in the past 24 hours. Investigate Resend API status, sender reputation, and recent failures in the Manual Delivery / Failed queue.`,
            action_url: '/manual-delivery-queue',
            context_key: ctx,
          });
          alertsCreated.push({ type: 'email_delivery_degraded', rate: failureRate, attempts: attempts24h });
          console.log(`${LOG} CREATED: email_delivery_degraded (${(failureRate * 100).toFixed(1)}% / ${attempts24h})`);
        }
      }

      // (b) and (c) — Manual delivery and Portal upload per-invoice alerts removed.
      //                Replaced by syncDeliveryQueueAlerts which generates two
      //                queue-summary alerts instead of per-invoice rows.
    } catch (deliveryErr) {
      console.error(`${LOG} delivery health block error: ${deliveryErr.message}`);
    }

    // ── AUTO-RESOLVE: conditions no longer true ──────────────────────────────
    for (const [key, alert] of Object.entries(existingAlertsByKey)) {
      if (!conditionsFound.has(key)) {
        // Only auto-resolve if this is a system health alert
        if (alert.triggered_by_action !== 'system_health_sync') continue;

        await base44.asServiceRole.entities.SystemAlert.update(alert.id, {
          resolved_at: now,
          resolved_by: 'system_health_sync',
        });
        alertsResolved.push({ type: alert.alert_type, id: alert.id });
        console.log(`${LOG} RESOLVED: ${alert.alert_type} (condition fixed)`);
      }
    }

    console.log(`${LOG} ✓ Sync complete: ${alertsCreated.length} created, ${alertsResolved.length} resolved`);

    return Response.json({
      success: true,
      alerts_created: alertsCreated.length,
      alerts_resolved: alertsResolved.length,
      details: { created: alertsCreated, resolved: alertsResolved },
    });
  } catch (error) {
    console.error(`${LOG} ERROR:`, error.message);
    return Response.json({ error: error.message }, { status: 500 });
  }
});