/**
 * runBillingAlertSweep
 *
 * Daily scheduled function that checks for billing setup problems and
 * creates/resolves SystemAlert records accordingly.
 *
 * Runs daily at 8:05 AM PT (after recurringBillingRun at 8:00 AM).
 *
 * Alert types handled:
 *   1. resident_no_billing_profile   — placed resident with no active profiles (24h grace)
 *   2. missing_secondary_profile     — primary payer without required secondary
 *   3. recurring_no_rate             — recurring_enabled=true but rate_amount=0 or null
 *   4. duplicate_primary             — two active primary profiles for same resident
 *   5. discontinued_payer_alias      — profile references a PayerAlias with active=false
 *   6. missing_billing_contact       — profile has billing_contact_id that no longer exists
 *   7. invoice_delivery_failed       — invoice stuck in delivery_status=failed
 *
 * Auto-resolution: alerts resolve themselves when the problem is fixed.
 * The sweep creates alerts when conditions are found and resolves them
 * when they are no longer true.
 */
import { createClientFromRequest } from 'npm:@base44/sdk@0.8.25';

const LOG = '[runBillingAlertSweep]';
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

// Grace periods (minutes) before an alert is considered actionable
const GRACE_PERIODS = {
  resident_no_billing_profile: 24 * 60,   // 24 hours
  missing_secondary_profile: 60,           // 1 hour
  recurring_no_rate: 60,                   // 1 hour
  duplicate_primary: 30,                   // 30 minutes
  discontinued_payer_alias: 60,            // 1 hour
  missing_billing_contact: 60,             // 1 hour
  invoice_delivery_failed: 60,             // 1 hour
  recuperative_expiring: 60,               // 1 hour
};

const SEVERITY = {
  resident_no_billing_profile: 'critical',
  missing_secondary_profile: 'warning',
  recurring_no_rate: 'critical',
  duplicate_primary: 'critical',
  discontinued_payer_alias: 'warning',
  missing_billing_contact: 'warning',
  invoice_delivery_failed: 'warning',
  recuperative_expiring: 'warning',
};

// Helper: create a unique key for each alert instance so we can
// detect duplicates and avoid creating the same alert twice
function alertKey(alert_type, resident_id, context) {
  return `${alert_type}:${resident_id || 'system'}:${context || ''}`;
}

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    console.log(`${LOG} ═══════════════════════════════════════`);
    console.log(`${LOG} Starting billing alert sweep at ${new Date().toISOString()}`);

    // ── Load all data needed for sweep ───────────────────────────────────────
    const [
      residents,
      billingProfiles,
      payerAliases,
      billingContacts,
      failedInvoices,
      existingAlerts,
    ] = await Promise.all([
      base44.asServiceRole.entities.Resident.filter({ status: 'placed' }),
      base44.asServiceRole.entities.BillingProfile.filter({ status: 'active' }),
      base44.asServiceRole.entities.PayerAlias.list(),
      base44.asServiceRole.entities.BillingContact.list(),
      base44.asServiceRole.entities.AccountingInvoice.filter({ delivery_status: 'failed' }),
      base44.asServiceRole.entities.SystemAlert.filter({ resolved_at: null }),
    ]);

    console.log(`${LOG} Loaded: ${residents.length} placed residents, ${billingProfiles.length} active profiles, ${existingAlerts.length} open alerts`);

    // Build lookup maps
    const payerAliasMap = Object.fromEntries(payerAliases.map(a => [a.id, a]));
    const billingContactMap = Object.fromEntries(billingContacts.map(c => [c.id, c]));
    const profilesByResident = {};
    for (const p of billingProfiles) {
      if (!profilesByResident[p.resident_id]) profilesByResident[p.resident_id] = [];
      profilesByResident[p.resident_id].push(p);
    }

    // Build map of existing open alerts by key
    const existingAlertsByKey = {};
    for (const alert of existingAlerts) {
      const key = alertKey(alert.alert_type, alert.resident_id, alert.context_key);
      existingAlertsByKey[key] = alert;
    }

    const alertsCreated = [];
    const alertsResolved = [];
    const conditionsFound = new Set(); // track which keys are still active

    const now = new Date().toISOString();

    // Throttle counter — pause 300ms every 5 writes to avoid rate limiting
    let writeCount = 0;
    async function doWrite(fn) {
      writeCount++;
      if (writeCount > 1 && writeCount % 5 === 0) await sleep(300);
      return fn();
    }

    // ── CHECK 1: Placed resident with no active billing profiles ─────────────
    for (const resident of residents) {
      const profiles = profilesByResident[resident.id] || [];
      const residentName = `${resident.first_name || ''} ${resident.last_name || ''}`.trim();

      if (profiles.length === 0) {
        const key = alertKey('resident_no_billing_profile', resident.id, '');
        conditionsFound.add(key);

        if (!existingAlertsByKey[key]) {
          const alert = await doWrite(() => base44.asServiceRole.entities.SystemAlert.create({
            alert_domain: 'billing',
            alert_type: 'resident_no_billing_profile',
            severity: SEVERITY.resident_no_billing_profile,
            resident_id: resident.id,
            facility_id: resident.assigned_facility_id || null,
            triggered_at: now,
            triggered_by_action: 'daily_sweep',
            grace_period_minutes: GRACE_PERIODS.resident_no_billing_profile,
            title: `${residentName} — No billing profile`,
            description: `${residentName} is placed but has no active billing profiles. Invoices cannot be generated until at least one profile is created.`,
            action_url: `/residents/${resident.id}?tab=billing`,
            escalation_status: 'none',
            context_key: '',
            notify_roles: ['resident_services_coordinator', 'accounting_manager'],
          }));
          alertsCreated.push({ type: 'resident_no_billing_profile', resident: residentName });
          console.log(`${LOG} CREATED alert: resident_no_billing_profile for ${residentName}`);
        }
      }

      // ── CHECK 2: Primary without required secondary ─────────────────────
      const primaryProfiles = profiles.filter(p => p.is_primary === true);
      const secondaryProfiles = profiles.filter(p => p.is_primary === false);

      for (const primary of primaryProfiles) {
        const alias = payerAliasMap[primary.payer_alias_id];
        if (!alias?.requires_secondary_profile) continue;

        if (secondaryProfiles.length === 0) {
          const key = alertKey('missing_secondary_profile', resident.id, primary.id);
          conditionsFound.add(key);

          if (!existingAlertsByKey[key]) {
            await doWrite(() => base44.asServiceRole.entities.SystemAlert.create({
              alert_domain: 'billing',
              alert_type: 'missing_secondary_profile',
              severity: SEVERITY.missing_secondary_profile,
              resident_id: resident.id,
              facility_id: resident.assigned_facility_id || null,
              triggered_at: now,
              triggered_by_action: 'daily_sweep',
              grace_period_minutes: GRACE_PERIODS.missing_secondary_profile,
              title: `${residentName} — Missing secondary profile`,
              description: `${residentName} has ${alias.alias} (primary) but no secondary profile. ${alias.alias} residents typically need a secondary (Private Pay Resident's Portion or Charity).`,
              action_url: `/residents/${resident.id}?tab=billing`,
              escalation_status: 'none',
              context_key: primary.id,
              notify_roles: ['resident_services_coordinator', 'accounting_manager'],
            }));
            alertsCreated.push({ type: 'missing_secondary_profile', resident: residentName });
            console.log(`${LOG} CREATED alert: missing_secondary_profile for ${residentName}`);
          }
        }
      }

      // ── CHECK 3: Recurring enabled but no rate amount ───────────────────
      for (const profile of profiles) {
        if (!profile.recurring_enabled) continue;
        if (profile.rate_amount && Number(profile.rate_amount) > 0) continue;

        const key = alertKey('recurring_no_rate', resident.id, profile.id);
        conditionsFound.add(key);

        if (!existingAlertsByKey[key]) {
          await doWrite(() => base44.asServiceRole.entities.SystemAlert.create({
            alert_domain: 'billing',
            alert_type: 'recurring_no_rate',
            severity: SEVERITY.recurring_no_rate,
            resident_id: resident.id,
            facility_id: resident.assigned_facility_id || null,
            triggered_at: now,
            triggered_by_action: 'daily_sweep',
            grace_period_minutes: GRACE_PERIODS.recurring_no_rate,
            title: `${residentName} — Recurring billing with no rate`,
            description: `${residentName} has recurring billing enabled on ${profile.payer_name} but the rate amount is $0 or not set. Invoices will be generated for $0.`,
            action_url: `/residents/${resident.id}?tab=billing`,
            escalation_status: 'none',
            context_key: profile.id,
            notify_roles: ['resident_services_coordinator', 'accounting_manager'],
          }));
          alertsCreated.push({ type: 'recurring_no_rate', resident: residentName });
          console.log(`${LOG} CREATED alert: recurring_no_rate for ${residentName}`);
        }
      }

      // ── CHECK 4: Two active primary profiles ────────────────────────────
      if (primaryProfiles.length > 1) {
        const key = alertKey('duplicate_primary', resident.id, '');
        conditionsFound.add(key);

        if (!existingAlertsByKey[key]) {
          const payerNames = primaryProfiles.map(p => p.payer_name).join(', ');
          await doWrite(() => base44.asServiceRole.entities.SystemAlert.create({
            alert_domain: 'billing',
            alert_type: 'duplicate_primary',
            severity: SEVERITY.duplicate_primary,
            resident_id: resident.id,
            facility_id: resident.assigned_facility_id || null,
            triggered_at: now,
            triggered_by_action: 'daily_sweep',
            grace_period_minutes: GRACE_PERIODS.duplicate_primary,
            title: `${residentName} — Multiple primary payers`,
            description: `${residentName} has ${primaryProfiles.length} active primary profiles (${payerNames}). Only one primary payer should be active at a time.`,
            action_url: `/residents/${resident.id}?tab=billing`,
            escalation_status: 'none',
            context_key: '',
            notify_roles: ['resident_services_coordinator', 'accounting_manager'],
          }));
          alertsCreated.push({ type: 'duplicate_primary', resident: residentName });
          console.log(`${LOG} CREATED alert: duplicate_primary for ${residentName}`);
        }
      }

      // ── CHECK 5: Profile references discontinued PayerAlias ─────────────
      for (const profile of profiles) {
        if (!profile.payer_alias_id) continue;
        const alias = payerAliasMap[profile.payer_alias_id];
        if (!alias || alias.active !== false) continue;

        const key = alertKey('discontinued_payer_alias', resident.id, profile.id);
        conditionsFound.add(key);

        if (!existingAlertsByKey[key]) {
          await doWrite(() => base44.asServiceRole.entities.SystemAlert.create({
            alert_domain: 'billing',
            alert_type: 'discontinued_payer_alias',
            severity: SEVERITY.discontinued_payer_alias,
            resident_id: resident.id,
            facility_id: resident.assigned_facility_id || null,
            triggered_at: now,
            triggered_by_action: 'daily_sweep',
            grace_period_minutes: GRACE_PERIODS.discontinued_payer_alias,
            title: `${residentName} — Profile references discontinued payer`,
            description: `${residentName} has an active billing profile pointing to "${alias.alias}" which has been discontinued. Update or close this profile.`,
            action_url: `/residents/${resident.id}?tab=billing`,
            escalation_status: 'none',
            context_key: profile.id,
            notify_roles: ['resident_services_coordinator', 'accounting_manager'],
          }));
          alertsCreated.push({ type: 'discontinued_payer_alias', resident: residentName });
          console.log(`${LOG} CREATED alert: discontinued_payer_alias for ${residentName}`);
        }
      }

      // ── CHECK 6: Profile references missing billing contact ──────────────
      for (const profile of profiles) {
        if (!profile.billing_contact_id) continue;
        if (billingContactMap[profile.billing_contact_id]) continue;

        const key = alertKey('missing_billing_contact', resident.id, profile.id);
        conditionsFound.add(key);

        if (!existingAlertsByKey[key]) {
          await doWrite(() => base44.asServiceRole.entities.SystemAlert.create({
            alert_domain: 'billing',
            alert_type: 'missing_billing_contact',
            severity: SEVERITY.missing_billing_contact,
            resident_id: resident.id,
            facility_id: resident.assigned_facility_id || null,
            triggered_at: now,
            triggered_by_action: 'daily_sweep',
            grace_period_minutes: GRACE_PERIODS.missing_billing_contact,
            title: `${residentName} — Missing billing contact`,
            description: `${residentName} has a billing profile (${profile.payer_name}) that references a billing contact which no longer exists. Invoices may fail to deliver.`,
            action_url: `/residents/${resident.id}?tab=billing`,
            escalation_status: 'none',
            context_key: profile.id,
            notify_roles: ['resident_services_coordinator', 'accounting_manager'],
          }));
          alertsCreated.push({ type: 'missing_billing_contact', resident: residentName });
          console.log(`${LOG} CREATED alert: missing_billing_contact for ${residentName}`);
        }
      }
    }

    // ── CHECK 7: Failed invoice deliveries ───────────────────────────────────
    for (const invoice of failedInvoices) {
      const key = alertKey('invoice_delivery_failed', invoice.resident_id, invoice.id);
      conditionsFound.add(key);

      if (!existingAlertsByKey[key]) {
        await doWrite(() => base44.asServiceRole.entities.SystemAlert.create({
          alert_domain: 'system',
          alert_type: 'invoice_delivery_failed',
          severity: SEVERITY.invoice_delivery_failed,
          resident_id: invoice.resident_id || null,
          facility_id: invoice.facility_id || null,
          triggered_at: now,
          triggered_by_action: 'daily_sweep',
          grace_period_minutes: GRACE_PERIODS.invoice_delivery_failed,
          title: `Invoice ${invoice.number || invoice.id} failed to deliver`,
          description: `Invoice ${invoice.number || invoice.id} has delivery_status=failed. ${invoice.notes || 'No error details available.'}`,
          action_url: invoice.resident_id ? `/residents/${invoice.resident_id}?tab=billing` : '/finance-reports',
          escalation_status: 'none',
          context_key: invoice.id,
          notify_roles: ['resident_services_coordinator', 'accounting_manager'],
        }));
        alertsCreated.push({ type: 'invoice_delivery_failed', invoice: invoice.number });
        console.log(`${LOG} CREATED alert: invoice_delivery_failed for invoice ${invoice.number}`);
      }
    }

    // ── CHECK 8: Recuperative profiles approaching 90-day limit ──────────────
    const recoupProfiles = await base44.asServiceRole.entities.BillingProfile.filter({
      billing_type: 'recuperative',
      status: 'active',
    });

    for (const rp of recoupProfiles) {
      if (!rp.recoup_start_date) continue;

      const startDate = new Date(rp.recoup_start_date);
      const today = new Date();
      const daysElapsed = Math.floor((today - startDate) / (1000 * 60 * 60 * 24));

      if (daysElapsed < 75) continue; // under warning threshold

      const severity = daysElapsed >= 85 ? 'critical' : 'warning';
      const key = alertKey('recuperative_expiring', rp.resident_id, rp.id);
      conditionsFound.add(key);

      if (!existingAlertsByKey[key]) {
        const residents_recoup = await base44.asServiceRole.entities.Resident.filter({
          id: rp.resident_id,
        });
        const rName = residents_recoup[0]
          ? `${residents_recoup[0].first_name} ${residents_recoup[0].last_name}`.trim()
          : 'Unknown resident';

        await doWrite(() => base44.asServiceRole.entities.SystemAlert.create({
          alert_domain: 'billing',
          alert_type: 'recuperative_expiring',
          severity,
          resident_id: rp.resident_id,
          facility_id: rp.facility_id || null,
          triggered_at: now,
          triggered_by_action: 'daily_sweep',
          grace_period_minutes: GRACE_PERIODS.recuperative_expiring,
          title: `${rName} — Recuperative authorization expiring`,
          description: `${rName} has been on MasterCare Recuperative for ${daysElapsed} days. The 90-day authorization limit is ${90 - daysElapsed} days away. Confirm re-authorization or plan transition to Long-Term.`,
          action_url: `/residents/${rp.resident_id}?tab=billing`,
          escalation_status: 'none',
          context_key: rp.id,
          notify_roles: ['resident_services_coordinator', 'accounting_manager'],
        }));
        alertsCreated.push({ type: 'recuperative_expiring', resident: rName, days: daysElapsed });
        console.log(`${LOG} CREATED alert: recuperative_expiring for ${rName} (${daysElapsed} days)`);
      }
    }

    // ── AUTO-RESOLVE: close alerts whose conditions are no longer true ───────
    const toResolve = Object.entries(existingAlertsByKey).filter(([key]) => !conditionsFound.has(key));
    for (const [, alert] of toResolve) {
      // Only auto-resolve alerts that this sweep created — never touch alerts
      // owned by other functions (e.g. checkInsuranceWorkflowAlerts, syncSystemHealthAlerts).
      if (alert.triggered_by_action !== 'daily_sweep') continue;
      await doWrite(() => base44.asServiceRole.entities.SystemAlert.update(alert.id, {
        resolved_at: now,
        resolved_by: 'auto_sweep',
      }));
      alertsResolved.push({ type: alert.alert_type, id: alert.id });
      console.log(`${LOG} RESOLVED alert: ${alert.alert_type} (condition no longer true)`);
    }

    // ════════════════════════════════════════════════════════════════════════
    // P2.5a — Verify-new-resident + stale-billing-profile + severity ladder
    // ════════════════════════════════════════════════════════════════════════
    // These four passes run after the legacy CHECK 1-8 + auto-resolve logic
    // above so they only operate on their own alert types and never touch
    // alerts owned by other sweeps. triggered_by_action discriminates owners:
    //   - 'verify_new_resident_sweep' for the two verify alerts
    //   - 'stale_profile_sweep'       for billing_profile_stale_no_invoice
    // The escalation pass at the end only escalates these three alert types.

    const VERIFY_ALERT_TYPES = [
      'accountant_verify_new_resident_billing',
      'rsc_verify_new_resident_setup',
    ];
    const STALE_ALERT_TYPE = 'billing_profile_stale_no_invoice';
    const NEW_ALERT_TYPES = [...VERIFY_ALERT_TYPES, STALE_ALERT_TYPE];

    const ms24h = 24 * 60 * 60 * 1000;
    const ms72h = 72 * 60 * 60 * 1000;
    const nowMs = Date.now();
    const placedActiveStatuses = new Set(['placed', 'active']);
    const terminalStatuses = new Set(['discharged', 'voluntary_left', 'evicted', 'deceased', 'archived']);

    // ── Load extra data: full alert list (incl. resolved, to dedupe creates),
    //    invoices, payer aliases, and a residents-by-id lookup.
    let allVerifyAlerts = [];
    let allStaleAlerts = [];
    let invoicesByResident = {};
    let invoicesByProfile = {};
    let residentsById = Object.fromEntries(residents.map(r => [r.id, r]));
    try {
      const [verifyAlertRows, staleAlertRows, allInvoices] = await Promise.all([
        base44.asServiceRole.entities.SystemAlert.filter({ alert_type: { $in: VERIFY_ALERT_TYPES } }),
        base44.asServiceRole.entities.SystemAlert.filter({ alert_type: STALE_ALERT_TYPE }),
        base44.asServiceRole.entities.AccountingInvoice.list('-date', 5000),
      ]);
      allVerifyAlerts = verifyAlertRows || [];
      allStaleAlerts = staleAlertRows || [];
      for (const inv of (allInvoices || [])) {
        if ((inv.status || '').toLowerCase() === 'void') continue;
        if (inv.resident_id) {
          if (!invoicesByResident[inv.resident_id]) invoicesByResident[inv.resident_id] = [];
          invoicesByResident[inv.resident_id].push(inv);
        }
        if (inv.billing_profile_id) {
          if (!invoicesByProfile[inv.billing_profile_id]) invoicesByProfile[inv.billing_profile_id] = [];
          invoicesByProfile[inv.billing_profile_id].push(inv);
        }
      }
    } catch (loadErr) {
      console.warn(`${LOG} P2.5a: extra-data load failed (non-fatal): ${loadErr.message}`);
    }

    // Index existing verify alerts by context_key for dedup / resolve.
    const verifyAlertsByCk = {};
    for (const a of allVerifyAlerts) {
      if (!verifyAlertsByCk[a.context_key]) verifyAlertsByCk[a.context_key] = [];
      verifyAlertsByCk[a.context_key].push(a);
    }
    const staleAlertsByCk = {};
    for (const a of allStaleAlerts) {
      if (!staleAlertsByCk[a.context_key]) staleAlertsByCk[a.context_key] = [];
      staleAlertsByCk[a.context_key].push(a);
    }

    // ── B.1: VERIFY backstop ───────────────────────────────────────────────
    // For each resident in placed/active status, created within the last 7
    // days, that has at least one active BillingProfile (proves Activation
    // Wizard ran), upsert both verify alerts if NO alert with the matching
    // context_key exists at all (open OR resolved). This avoids re-creating
    // alerts that the operator has already verified.
    const sevenDaysAgoMs = nowMs - 7 * ms24h;
    const allResidentsForBackstop = await base44.asServiceRole.entities.Resident.filter({
      status: { $in: ['active', 'placed'] },
    }).catch(() => []);
    residentsById = { ...residentsById, ...Object.fromEntries((allResidentsForBackstop || []).map(r => [r.id, r])) };
    for (const r of (allResidentsForBackstop || [])) {
      const createdMs = r.created_date ? new Date(r.created_date).getTime() : 0;
      if (!createdMs || createdMs < sevenDaysAgoMs) continue;
      const profiles = profilesByResident[r.id] || [];
      const hasActiveProfile = profiles.some(p => p.status === 'active');
      if (!hasActiveProfile) continue;

      const ckBilling = `verify_new_resident_billing_${r.id}`;
      const ckSetup = `verify_new_resident_setup_${r.id}`;
      const resName = `${r.first_name || ''} ${r.last_name || ''}`.trim() || 'resident';

      if (!verifyAlertsByCk[ckBilling] || verifyAlertsByCk[ckBilling].length === 0) {
        await doWrite(() => base44.asServiceRole.entities.SystemAlert.create({
          alert_domain: 'billing_setup',
          alert_type: 'accountant_verify_new_resident_billing',
          severity: 'warning',
          escalation_status: 'none',
          assigned_role: 'accounting_manager',
          resident_id: r.id,
          triggered_at: now,
          triggered_by_action: 'verify_new_resident_sweep',
          title: `Verify billing setup — ${resName}`,
          description: 'New resident activated. Verify (1) billing profile set up correctly for the payer alias, (2) first invoice generated correctly, (3) recurring billing is enabled.',
          action_url: `/residents/${r.id}?tab=billing`,
          context_key: ckBilling,
        }));
        alertsCreated.push({ type: 'accountant_verify_new_resident_billing', resident_id: r.id });
        console.log(`${LOG} CREATED accountant_verify_new_resident_billing for resident ${r.id} (backstop)`);
      }
      if (!verifyAlertsByCk[ckSetup] || verifyAlertsByCk[ckSetup].length === 0) {
        await doWrite(() => base44.asServiceRole.entities.SystemAlert.create({
          alert_domain: 'placement',
          alert_type: 'rsc_verify_new_resident_setup',
          severity: 'warning',
          escalation_status: 'none',
          assigned_role: 'resident_services_coordinator',
          resident_id: r.id,
          triggered_at: now,
          triggered_by_action: 'verify_new_resident_sweep',
          title: `Verify resident setup — ${resName}`,
          description: 'New resident activated. Verify resident setup is complete — assignment, insurance, LIC 602, PCP scheduling.',
          action_url: `/residents/${r.id}?tab=compliance`,
          context_key: ckSetup,
        }));
        alertsCreated.push({ type: 'rsc_verify_new_resident_setup', resident_id: r.id });
        console.log(`${LOG} CREATED rsc_verify_new_resident_setup for resident ${r.id} (backstop)`);
      }
    }

    // ── B.2: FIRST-INVOICE AUTO-RESOLVE (accountant alert only) ───────────
    for (const a of allVerifyAlerts) {
      if (a.resolved_at) continue;
      if (a.alert_type !== 'accountant_verify_new_resident_billing') continue;
      const residentId = a.resident_id || a.context_key?.replace('verify_new_resident_billing_', '');
      const invoices = invoicesByResident[residentId] || [];
      if (invoices.length === 0) continue;
      await doWrite(() => base44.asServiceRole.entities.SystemAlert.update(a.id, {
        resolved_at: now,
        resolved_by: 'first_invoice_auto_resolved',
      }));
      alertsResolved.push({ type: a.alert_type, id: a.id });
      console.log(`${LOG} RESOLVED accountant_verify_new_resident_billing for resident ${residentId} (first invoice)`);
    }

    // ── B.3: DISCHARGE AUTO-RESOLVE (safety net for verify alerts +
    //          P3.1 recup_agreement_overdue + P3.2 sba_conversion_overdue) ──
    // Load open recup_agreement_overdue alerts once for the B.3 + B.6 passes.
    let allRecupAgreementAlerts = [];
    try {
      allRecupAgreementAlerts = await base44.asServiceRole.entities.SystemAlert.filter({
        alert_type: 'recup_agreement_overdue',
      }) || [];
    } catch (err) {
      console.warn(`${LOG} P3.1: recup_agreement alert load failed (non-fatal): ${err.message}`);
    }

    // Load open sba_conversion_overdue alerts once for the B.3 + B.7 passes.
    let allSbaConversionAlerts = [];
    try {
      allSbaConversionAlerts = await base44.asServiceRole.entities.SystemAlert.filter({
        alert_type: 'sba_conversion_overdue',
      }) || [];
    } catch (err) {
      console.warn(`${LOG} P3.2: sba_conversion alert load failed (non-fatal): ${err.message}`);
    }

    const dischargeCandidates = [
      ...allVerifyAlerts,
      ...allRecupAgreementAlerts,
      ...allSbaConversionAlerts,
    ];
    const DISCHARGE_RESOLVE_TYPES = [...VERIFY_ALERT_TYPES, 'recup_agreement_overdue', 'sba_conversion_overdue'];
    for (const a of dischargeCandidates) {
      if (a.resolved_at) continue;
      if (!DISCHARGE_RESOLVE_TYPES.includes(a.alert_type)) continue;
      const residentId = a.resident_id;
      const r = residentsById[residentId];
      if (!r) continue;
      if (!terminalStatuses.has(r.status)) continue;
      await doWrite(() => base44.asServiceRole.entities.SystemAlert.update(a.id, {
        resolved_at: now,
        resolved_by: 'discharge_sweep_auto_resolved',
      }));
      alertsResolved.push({ type: a.alert_type, id: a.id });
      console.log(`${LOG} RESOLVED ${a.alert_type} for resident ${residentId} (discharge)`);
    }

    // ── B.4: STALE BILLING PROFILE SWEEP ──────────────────────────────────
    // Fire when a BillingProfile is recurring-enabled and active but past
    // its next_invoice_date by 24h+ with zero non-void invoices. Excludes
    // LOA-anchored payers (Kaiser/Sutter) where recurring isn't normal.
    const staleConditionsFound = new Set();
    for (const profile of billingProfiles) {
      if (profile.status !== 'active') continue;
      if (profile.billing_active === false) continue;
      if (profile.recurring_enabled !== true) continue;
      if (!profile.next_invoice_date) continue;
      const alias = payerAliasMap[profile.payer_alias_id];
      if (alias?.invoice_schedule === 'admission_date_anchored') continue;

      // Parse next_invoice_date as local-date midnight; alert if >= 24h past.
      const [y, m, d] = String(profile.next_invoice_date).split('-').map(Number);
      const nidMs = new Date(y || 1970, (m || 1) - 1, d || 1).getTime();
      if (!nidMs || nowMs - nidMs < ms24h) continue;

      const invs = invoicesByProfile[profile.id] || [];
      if (invs.length > 0) continue;

      const ck = `stale_billing_profile_${profile.id}`;
      staleConditionsFound.add(ck);

      const existing = (staleAlertsByCk[ck] || []).find(x => !x.resolved_at);
      if (existing) continue;

      const r = residentsById[profile.resident_id];
      const resName = r ? `${r.first_name || ''} ${r.last_name || ''}`.trim() : 'Unknown resident';
      await doWrite(() => base44.asServiceRole.entities.SystemAlert.create({
        alert_domain: 'billing',
        alert_type: STALE_ALERT_TYPE,
        severity: 'warning',
        escalation_status: 'none',
        assigned_role: 'accounting_manager',
        resident_id: profile.resident_id,
        triggered_at: now,
        triggered_by_action: 'stale_profile_sweep',
        title: `Billing profile not invoicing — ${resName}`,
        description: `Active billing profile (next_invoice_date=${profile.next_invoice_date}, payer=${alias?.alias || alias?.canonical || 'unknown'}) is past its next invoice date but no invoice has generated. Investigate.`,
        action_url: `/residents/${profile.resident_id}?tab=billing`,
        context_key: ck,
      }));
      alertsCreated.push({ type: STALE_ALERT_TYPE, profile_id: profile.id });
      console.log(`${LOG} CREATED ${STALE_ALERT_TYPE} for profile ${profile.id}`);
    }

    // Resolve stale alerts whose condition cleared. Only touch alerts this
    // sweep owns (triggered_by_action === 'stale_profile_sweep').
    for (const a of allStaleAlerts) {
      if (a.resolved_at) continue;
      if (a.triggered_by_action !== 'stale_profile_sweep') continue;
      if (staleConditionsFound.has(a.context_key)) continue;
      await doWrite(() => base44.asServiceRole.entities.SystemAlert.update(a.id, {
        resolved_at: now,
        resolved_by: 'stale_profile_sweep_auto_resolved',
      }));
      alertsResolved.push({ type: a.alert_type, id: a.id });
      console.log(`${LOG} RESOLVED ${a.alert_type} ck=${a.context_key} (condition cleared)`);
    }

    // ── B.5: SEVERITY ESCALATION (warning → critical at 72h) ──────────────
    // Operate only on the three new alert types. Other alerts' ladders are
    // owned by their respective sweeps.
    const escalationCandidates = [
      ...allVerifyAlerts,
      ...allStaleAlerts,
    ];
    for (const a of escalationCandidates) {
      if (a.resolved_at) continue;
      if (!NEW_ALERT_TYPES.includes(a.alert_type)) continue;
      if (a.severity !== 'warning') continue;
      const triggeredMs = a.triggered_at ? new Date(a.triggered_at).getTime() : 0;
      if (!triggeredMs || nowMs - triggeredMs < ms72h) continue;
      await doWrite(() => base44.asServiceRole.entities.SystemAlert.update(a.id, {
        severity: 'critical',
        last_escalated_at: now,
        escalation_status: 'banner',
      }));
      console.log(`${LOG} ESCALATED ${a.alert_type} ${a.id} → critical (>72h unresolved)`);
    }

    // ──────────────────────────────────────────────────────────────────────
    // B.6 — RECUP AGREEMENT TRACKING SWEEP (P3.1)
    // For each MC Recuperative resident with discharge_paperwork_sent_at set:
    //   Compute days since send.
    //   Age-driven severity ladder: info (14-27) → warning (28-59) → critical (60+)
    //   Single alert per resident, updated in place as days progress.
    //   Auto-resolve when a ResidentDocument with
    //   document_type='recuperative_agreement' exists for the resident.
    //   Stamp Resident.recup_agreement_received_at on auto-resolve.
    //   NOTE: ladder is managed here — do NOT add this alert_type to B.5.
    // ──────────────────────────────────────────────────────────────────────
    try {
      // 1. Load signed Recup Agreement documents.
      let recupAgreementDocs = [];
      try {
        recupAgreementDocs = await base44.asServiceRole.entities.ResidentDocument.filter({
          document_type: 'recuperative_agreement',
        }) || [];
      } catch (err) {
        console.warn(`${LOG} B.6: recup_agreement document load failed (non-fatal): ${err.message}`);
      }
      const residentsWithSignedAgreement = new Set(recupAgreementDocs.map(d => d.resident_id).filter(Boolean));

      // Index open recup_agreement_overdue alerts by resident for dedup.
      const recupAlertByResident = {};
      for (const a of allRecupAgreementAlerts) {
        if (a.resolved_at) continue;
        if (a.alert_type !== 'recup_agreement_overdue') continue;
        if (a.resident_id) recupAlertByResident[a.resident_id] = a;
      }

      // Helpers
      // Thresholds calibrated to Troy's operational rhythm: the agreement is
      // ASKED FOR roughly 4-6 weeks after move-in. Anchor is
      // discharge_paperwork_sent_at, which ≈ move-in + a few days, so:
      //   day 28 of clock ≈ start of expected ask window  → info
      //   day 42 of clock ≈ end of expected ask window    → warning ("overdue")
      //   day 60 ≈ ~9 weeks post move-in                  → critical + exec
      //   day 90 ≈ ~13 weeks post move-in                 → critical + app_manager
      // The previous day-14 INFO fired ~2.5 weeks post-move-in, before Troy's
      // ask window even opened — pure queue noise — and the day-28 tier was
      // labeled "overdue" while the operator was actually right on schedule,
      // training operators to ignore "overdue" labels on this alert.
      const recupSeverityFor = (daysSince) => {
        if (daysSince >= 60) return 'critical';
        if (daysSince >= 42) return 'warning';
        if (daysSince >= 28) return 'info';
        return null;
      };
      const recupTitleFor = (daysSince, residentName) => {
        const base = `Recup Agreement — Day ${daysSince} (${residentName})`;
        if (daysSince >= 90) return `${base} — MAJOR BREAKDOWN`;
        if (daysSince >= 60) return `${base} — manager attention required`;
        if (daysSince >= 42) return `${base} — overdue, escalate follow-up`;
        return `${base} — ask window open, follow up if no response from MasterCare`;
      };
      const recupNotifyRoles = (daysSince) => {
        const roles = ['resident_services_coordinator'];
        if (daysSince >= 90) {
          roles.push('executive_director', 'app_manager');
        } else if (daysSince >= 60) {
          roles.push('executive_director');
        }
        return roles;
      };
      const recupDescriptionFor = (daysSince, sentIso) => {
        const sentLabel = sentIso ? new Date(sentIso).toISOString().slice(0, 10) : 'unknown';
        return `Discharge paperwork sent on ${sentLabel}. Day ${daysSince} of awaiting signed Recuperative Agreement from MasterCare. Upload the signed agreement to the Documents tab (document_type='recuperative_agreement') to resolve.`;
      };
      const severityRank = { info: 0, warning: 1, critical: 2 };

      // 2. Main loop — only "active"/"placed" residents.
      for (const resident of residents) {
        try {
          if (!resident?.id) continue;
          if (!placedActiveStatuses.has(resident.status)) continue;
          if (!resident.discharge_paperwork_sent_at) continue;
          if (resident.recup_agreement_received_at) continue; // defensive

          // MC Recuperative detection — active billing profile's alias canonical.
          const profiles = profilesByResident[resident.id] || [];
          const isMCRecup = profiles.some(p => {
            if (p.status !== 'active') return false;
            const alias = payerAliasMap[p.payer_alias_id];
            return (alias?.canonical || '').toLowerCase().includes('recuperative');
          });
          if (!isMCRecup) continue;

          const sentMs = new Date(resident.discharge_paperwork_sent_at).getTime();
          if (!Number.isFinite(sentMs) || sentMs <= 0) continue;
          const daysSince = Math.floor((nowMs - sentMs) / 86400000);

          const ck = `recup_agreement_${resident.id}`;
          const existing = recupAlertByResident[resident.id] || null;
          const residentName = `${resident.first_name || ''} ${resident.last_name || ''}`.trim() || 'Resident';

          // 2a. Auto-resolve path: signed agreement uploaded.
          if (residentsWithSignedAgreement.has(resident.id)) {
            if (existing) {
              try {
                await doWrite(() => base44.asServiceRole.entities.SystemAlert.update(existing.id, {
                  resolved_at: now,
                  resolved_by: 'recup_agreement_received_auto_resolved',
                  resolved_notes: 'Auto-resolved: signed Recuperative Agreement detected in ResidentDocument',
                }));
                alertsResolved.push({ type: 'recup_agreement_overdue', id: existing.id });
                console.log(`${LOG} RESOLVED recup_agreement_overdue for resident ${resident.id} (signed agreement uploaded)`);
              } catch (err) {
                console.warn(`${LOG} B.6 resolve failed alert=${existing.id}: ${err.message}`);
              }
            }
            // Stamp received_at on the resident (one-shot — already gated above)
            try {
              await doWrite(() => base44.asServiceRole.entities.Resident.update(resident.id, {
                recup_agreement_received_at: now,
              }));
              console.log(`${LOG} B.6 stamped recup_agreement_received_at for resident ${resident.id}`);
            } catch (err) {
              console.warn(`${LOG} B.6 stamp recup_agreement_received_at failed resident=${resident.id}: ${err.message}`);
            }
            continue;
          }

          // 2b. Day-count predicate.
          const targetSeverity = recupSeverityFor(daysSince);
          if (!targetSeverity) continue; // < 14d: no alert

          const title = recupTitleFor(daysSince, residentName);
          const description = recupDescriptionFor(daysSince, resident.discharge_paperwork_sent_at);

          const notify_roles = recupNotifyRoles(daysSince);

          if (!existing) {
            try {
              await doWrite(() => base44.asServiceRole.entities.SystemAlert.create({
                alert_domain: 'compliance',
                alert_type: 'recup_agreement_overdue',
                severity: targetSeverity,
                assigned_role: 'resident_services_coordinator',
                notify_roles,
                context_key: ck,
                triggered_by_action: 'recup_agreement_sweep',
                triggered_at: now,
                action_url: `/residents/${resident.id}?tab=compliance`,
                escalation_status: targetSeverity === 'critical' ? 'banner' : 'none',
                resident_id: resident.id,
                facility_id: resident.assigned_facility_id || null,
                title,
                description,
              }));
              alertsCreated.push({ type: 'recup_agreement_overdue', resident: residentName, day: daysSince });
              console.log(`${LOG} CREATED recup_agreement_overdue for resident ${resident.id} day=${daysSince} sev=${targetSeverity}`);
            } catch (err) {
              console.warn(`${LOG} B.6 create failed resident=${resident.id}: ${err.message}`);
            }
          } else {
            // Update in place. Bump last_escalated_at + escalation_status if
            // severity ratcheted up the ladder. notify_roles is recomputed
            // every run so role escalation (exec at day 60, app_manager at
            // day 90) lands on existing alerts, not just newly-created ones.
            const update = { title, description, severity: targetSeverity, notify_roles };
            const prevRank = severityRank[existing.severity] ?? -1;
            const newRank = severityRank[targetSeverity] ?? -1;
            if (newRank > prevRank) {
              update.last_escalated_at = now;
              update.escalation_status = targetSeverity === 'critical' ? 'banner' : 'none';
            }
            try {
              await doWrite(() => base44.asServiceRole.entities.SystemAlert.update(existing.id, update));
              console.log(`${LOG} UPDATED recup_agreement_overdue alert=${existing.id} day=${daysSince} sev=${existing.severity}→${targetSeverity}`);
            } catch (err) {
              console.warn(`${LOG} B.6 update failed alert=${existing.id}: ${err.message}`);
            }
          }
        } catch (perRowErr) {
          console.warn(`${LOG} B.6 row failure resident=${resident?.id}: ${perRowErr.message}`);
        }
      }
    } catch (b6Err) {
      console.warn(`${LOG} B.6 sweep failed (non-fatal): ${b6Err.message}`);
    }

    // ──────────────────────────────────────────────────────────────────
    // B.7 — SBA / LONG-TERM CONVERSION TRACKING SWEEP (P3.2)
    // For each resident with wrap_packet_submitted_at set:
    //   Compute days since wrap packet submission.
    //   Sticky-upward severity ladder (Day 30 info → Day 60 warning → Day 90+ critical).
    //   Auto-resolve when ANY of:
    //     (a) SBA document uploaded → 'sba_received_auto_resolved' + stamp sba_received_at
    //     (b) Active MC Long-Term billing profile → 'long_term_profile_active_auto_resolved' + stamp
    //     (c) Active non-MC billing profile → 'non_mc_payer_active_auto_resolved' (no stamp)
    //     (d) Terminal status → handled by B.3 extension
    //   Title/description framing changes at Day 90 (recup ended → unbillable gap).
    //   NOTE: ladder is managed here — do NOT add this alert_type to B.5.
    // ──────────────────────────────────────────────────────────────────
    try {
      // 1. Load SBA documents.
      let sbaDocs = [];
      try {
        sbaDocs = await base44.asServiceRole.entities.ResidentDocument.filter({
          document_type: 'sba',
        }) || [];
      } catch (err) {
        console.warn(`${LOG} B.7: sba document load failed (non-fatal): ${err.message}`);
      }
      const residentsWithSBA = new Set(sbaDocs.map(d => d.resident_id).filter(Boolean));

      // Index open sba_conversion_overdue alerts by resident.
      const sbaAlertByResident = {};
      for (const a of allSbaConversionAlerts) {
        if (a.resolved_at) continue;
        if (a.alert_type !== 'sba_conversion_overdue') continue;
        if (a.resident_id) sbaAlertByResident[a.resident_id] = a;
      }

      // Helpers
      const sbaConversionSeverityFor = (daysSince, currentSeverity) => {
        let target;
        if (daysSince >= 90) target = 'critical';
        else if (daysSince >= 60) target = 'warning';
        else if (daysSince >= 30) target = 'info';
        else target = null;

        const order = { info: 1, warning: 2, critical: 3 };
        if (currentSeverity && order[currentSeverity] > (order[target] || 0)) {
          return currentSeverity; // sticky-upward
        }
        return target;
      };
      const sbaConversionNotifyRoles = (daysSince) => {
        const roles = ['resident_services_coordinator'];
        if (daysSince >= 180) {
          roles.push('executive_director', 'app_manager');
        } else if (daysSince >= 150) {
          roles.push('executive_director');
        }
        return roles;
      };
      const sbaConversionTitleFor = (daysSince, residentName) => {
        const base = `SBA Review — Day ${daysSince} (${residentName})`;
        if (daysSince >= 180) return `${base} — ${daysSince - 90}d unbillable, MAJOR BREAKDOWN`;
        if (daysSince >= 150) return `${base} — ${daysSince - 90}d unbillable, escalate to manager`;
        if (daysSince >= 120) return `${base} — ${daysSince - 90}d into unbillable gap`;
        if (daysSince >= 90) return `${base} — Recup ENDED, no decision yet — billing gap began on day 90`;
        if (daysSince >= 60) return `${base} — MasterCare slow, follow up`;
        return `${base} — MasterCare review in motion`;
      };
      const sbaConversionDescriptionFor = (daysSince, submittedAt) => {
        const submittedLabel = submittedAt ? new Date(submittedAt).toISOString().slice(0, 10) : 'unknown';
        if (daysSince >= 90) {
          return `Wrap packet submitted on ${submittedLabel}. Day ${daysSince} of awaiting MasterCare's SBA / long-term decision. Recup billing ended on day 90 — resident is currently unbillable. Upload signed SBA to Documents tab to resolve, or transition to alternate payer.`;
        }
        return `Wrap packet submitted on ${submittedLabel}. Day ${daysSince} of awaiting MasterCare's SBA / long-term decision. Recup billing continues through day 90; ensure follow-up before that deadline.`;
      };
      const severityRank = { info: 0, warning: 1, critical: 2 };

      // 2. Main loop — only "active"/"placed" residents.
      for (const resident of residents) {
        try {
          if (!resident?.id) continue;
          if (!placedActiveStatuses.has(resident.status)) continue;
          if (!resident.wrap_packet_submitted_at) continue;
          if (resident.sba_received_at) continue; // defensive

          const profiles = profilesByResident[resident.id] || [];
          const ck = `sba_conversion_${resident.id}`;
          const existing = sbaAlertByResident[resident.id] || null;
          const residentName = `${resident.first_name || ''} ${resident.last_name || ''}`.trim() || 'Resident';

          // 2a. Auto-resolve (a): SBA upload.
          if (residentsWithSBA.has(resident.id)) {
            if (existing) {
              try {
                await doWrite(() => base44.asServiceRole.entities.SystemAlert.update(existing.id, {
                  resolved_at: now,
                  resolved_by: 'sba_received_auto_resolved',
                  resolved_notes: 'Auto-resolved: signed SBA detected in ResidentDocument',
                }));
                alertsResolved.push({ type: 'sba_conversion_overdue', id: existing.id });
                console.log(`${LOG} RESOLVED sba_conversion_overdue for resident ${resident.id} (SBA uploaded)`);
              } catch (err) {
                console.warn(`${LOG} B.7 resolve(sba) failed alert=${existing.id}: ${err.message}`);
              }
            }
            try {
              // Additive: also stamp wrap_packet_resolved_at so wrap-packet
              // pending status clears in lockstep with sba_received_at.
              // Idempotent — only writes the field if not already set.
              const wpUpdate = { sba_received_at: now };
              if (!resident.wrap_packet_resolved_at) {
                wpUpdate.wrap_packet_resolved_at = now;
              }
              await doWrite(() => base44.asServiceRole.entities.Resident.update(resident.id, wpUpdate));
              console.log(`${LOG} B.7 stamped sba_received_at${wpUpdate.wrap_packet_resolved_at ? ' + wrap_packet_resolved_at' : ''} for resident ${resident.id} (SBA uploaded)`);
            } catch (err) {
              console.warn(`${LOG} B.7 stamp sba_received_at failed resident=${resident.id}: ${err.message}`);
            }
            continue;
          }

          // 2b. Auto-resolve (b): active MC Long-Term billing profile.
          const hasActiveMCLongTerm = profiles.some(p => {
            if (p.status !== 'active') return false;
            const alias = payerAliasMap[p.payer_alias_id];
            return (alias?.canonical || '').toLowerCase().includes('long_term');
          });
          if (hasActiveMCLongTerm) {
            if (existing) {
              try {
                await doWrite(() => base44.asServiceRole.entities.SystemAlert.update(existing.id, {
                  resolved_at: now,
                  resolved_by: 'long_term_profile_active_auto_resolved',
                  resolved_notes: 'Auto-resolved: resident transitioned to MC Long-Term billing',
                }));
                alertsResolved.push({ type: 'sba_conversion_overdue', id: existing.id });
                console.log(`${LOG} RESOLVED sba_conversion_overdue for resident ${resident.id} (LT profile active)`);
              } catch (err) {
                console.warn(`${LOG} B.7 resolve(lt) failed alert=${existing.id}: ${err.message}`);
              }
            }
            try {
              // Additive: also stamp wrap_packet_resolved_at so wrap-packet
              // pending status clears when the resident transitions to MC LT.
              // Idempotent — only writes the field if not already set.
              const wpUpdate = { sba_received_at: now };
              if (!resident.wrap_packet_resolved_at) {
                wpUpdate.wrap_packet_resolved_at = now;
              }
              await doWrite(() => base44.asServiceRole.entities.Resident.update(resident.id, wpUpdate));
              console.log(`${LOG} B.7 stamped sba_received_at${wpUpdate.wrap_packet_resolved_at ? ' + wrap_packet_resolved_at' : ''} for resident ${resident.id} (implicit via LT profile)`);
            } catch (err) {
              console.warn(`${LOG} B.7 stamp sba_received_at(lt) failed resident=${resident.id}: ${err.message}`);
            }
            continue;
          }

          // 2c. Auto-resolve (c): active non-MC billing profile.
          const hasActiveNonMC = profiles.some(p => {
            if (p.status !== 'active') return false;
            const alias = payerAliasMap[p.payer_alias_id];
            const canonical = (alias?.canonical || '').toLowerCase();
            if (!canonical) return false;
            return !canonical.includes('mastercare') && !canonical.includes('recuperative') && !canonical.includes('long_term');
          });
          if (hasActiveNonMC) {
            if (existing) {
              try {
                await doWrite(() => base44.asServiceRole.entities.SystemAlert.update(existing.id, {
                  resolved_at: now,
                  resolved_by: 'non_mc_payer_active_auto_resolved',
                  resolved_notes: 'Auto-resolved: resident transitioned to non-MasterCare payer (MasterCare review effectively abandoned)',
                }));
                alertsResolved.push({ type: 'sba_conversion_overdue', id: existing.id });
                console.log(`${LOG} RESOLVED sba_conversion_overdue for resident ${resident.id} (non-MC payer active)`);
              } catch (err) {
                console.warn(`${LOG} B.7 resolve(nonmc) failed alert=${existing.id}: ${err.message}`);
              }
            }
            // Do NOT stamp sba_received_at — no SBA was received.
            continue;
          }

          // 2d. Day-count predicate.
          const submittedMs = new Date(resident.wrap_packet_submitted_at).getTime();
          if (!Number.isFinite(submittedMs) || submittedMs <= 0) continue;
          const daysSince = Math.floor((nowMs - submittedMs) / 86400000);

          const targetSeverity = sbaConversionSeverityFor(daysSince, existing?.severity);
          if (!targetSeverity) continue; // < 30d: no alert

          const title = sbaConversionTitleFor(daysSince, residentName);
          const description = sbaConversionDescriptionFor(daysSince, resident.wrap_packet_submitted_at);
          const notify_roles = sbaConversionNotifyRoles(daysSince);

          if (!existing) {
            try {
              await doWrite(() => base44.asServiceRole.entities.SystemAlert.create({
                alert_domain: 'compliance',
                alert_type: 'sba_conversion_overdue',
                severity: targetSeverity,
                assigned_role: 'resident_services_coordinator',
                notify_roles,
                context_key: ck,
                triggered_by_action: 'sba_conversion_sweep',
                triggered_at: now,
                action_url: `/residents/${resident.id}?tab=compliance`,
                escalation_status: targetSeverity === 'critical' ? 'banner' : 'none',
                resident_id: resident.id,
                facility_id: resident.assigned_facility_id || null,
                title,
                description,
              }));
              alertsCreated.push({ type: 'sba_conversion_overdue', resident: residentName, day: daysSince });
              console.log(`${LOG} CREATED sba_conversion_overdue for resident ${resident.id} day=${daysSince} sev=${targetSeverity}`);
            } catch (err) {
              console.warn(`${LOG} B.7 create failed resident=${resident.id}: ${err.message}`);
            }
          } else {
            const update = { title, description, severity: targetSeverity, notify_roles };
            const prevRank = severityRank[existing.severity] ?? -1;
            const newRank = severityRank[targetSeverity] ?? -1;
            if (newRank > prevRank) {
              update.last_escalated_at = now;
              update.escalation_status = targetSeverity === 'critical' ? 'banner' : 'none';
            }
            try {
              await doWrite(() => base44.asServiceRole.entities.SystemAlert.update(existing.id, update));
              console.log(`${LOG} UPDATED sba_conversion_overdue alert=${existing.id} day=${daysSince} sev=${existing.severity}→${targetSeverity}`);
            } catch (err) {
              console.warn(`${LOG} B.7 update failed alert=${existing.id}: ${err.message}`);
            }
          }
        } catch (perRowErr) {
          console.warn(`${LOG} B.7 row failure resident=${resident?.id}: ${perRowErr.message}`);
        }
      }
    } catch (b7Err) {
      console.warn(`${LOG} B.7 sweep failed (non-fatal): ${b7Err.message}`);
    }

    // ── B.8 — KAISER / SUTTER → LONG-TERM CONVERSION SWEEP ──────────────────
    // Structurally cloned from B.7 (sba_conversion_overdue). When a Kaiser or
    // Sutter LOA hits its 2-invoice max, the generator flips
    // BillingProfile.billing_active=false and fires a one-shot `loa_ending`
    // alert. After that — without this pass — nothing escalates if the RSC
    // never converts the resident to ILS or MC Long-Term, and they sit
    // unbillable indefinitely.
    //
    // ANCHOR: the `loa_ending` SystemAlert's `triggered_at` for that profile
    // (preferred — set once at LOA-end and never updated). Fallback for
    // legacy profiles with no loa_ending alert: latest AccountingInvoice
    // invoice_date for that profile. Skip with warning if neither exists.
    //
    // ESCALATION LADDER (Option A — mirrors sba_conversion_overdue with
    // executive escalation pulled forward one tier because LOA-end is
    // unbillable from day 0):
    //   Day 30  → info,     RSC
    //   Day 60  → warning,  RSC
    //   Day 90  → critical, RSC + executive_director
    //   Day 120 → critical, RSC + executive_director
    //   Day 150 → critical, RSC + executive_director
    //   Day 180 → critical, RSC + executive_director + app_manager
    //
    // RESOLVE: when the resident has at least one ACTIVE + billing_active=true
    // BillingProfile on a BILLABLE alias, determined by EXCLUSION:
    //   billable = ANY alias EXCEPT
    //     (a) Charity / Subsidy ($0, revenue-at-risk only — not resolving)
    //     (b) Private Pay (Resident's Portion) when it is the ONLY active
    //         profile (it's a secondary, alone it means setup is incomplete).
    //         Resident's Portion alongside a billable primary DOES resolve.
    // Future new payer aliases resolve by default (exclusion list, not
    // enumeration). Resolution notes vary by what we found.
    try {
      const aliasById = Object.fromEntries(payerAliases.map(a => [a.id, a]));
      const KAISER_SUTTER = new Set(['kaiser', 'sutter']);
      const LONG_TERM = new Set(['ils', 'mastercare_long_term']);
      const CHARITY_CANON = 'charity_subsidy';
      const PP_RESIDENT_CANON = 'private_pay';
      const MC_RECUP_CANON = 'mastercare_recuperative';

      // Index existing loa_ending alerts by profile_id (context_key pattern is
      // `loa_ending_<profile_id>`) and by triggered_at so we can use it as
      // the day-anchor.
      const loaEndingByProfileId: Record<string, any> = {};
      for (const a of existingAlerts || []) {
        if (a.alert_type !== 'loa_ending') continue;
        const ck = a.context_key || '';
        if (!ck.startsWith('loa_ending_')) continue;
        const profileId = ck.slice('loa_ending_'.length);
        if (profileId) loaEndingByProfileId[profileId] = a;
      }

      // Index existing kaiser_sutter_conversion_overdue alerts by resident.
      const ksAlertByResident: Record<string, any> = {};
      for (const a of existingAlerts || []) {
        if (a.alert_type !== 'kaiser_sutter_conversion_overdue') continue;
        if (a.resolved_at) continue;
        if (a.resident_id) ksAlertByResident[a.resident_id] = a;
      }

      // Helpers — mirror sba_conversion_overdue's structure.
      const ksSeverityFor = (daysSince: number, currentSeverity: string | null) => {
        let target: string | null;
        if (daysSince >= 90) target = 'critical';
        else if (daysSince >= 60) target = 'warning';
        else if (daysSince >= 30) target = 'info';
        else target = null;

        const order: Record<string, number> = { info: 1, warning: 2, critical: 3 };
        if (currentSeverity && (order[currentSeverity] || 0) > (order[target || ''] || 0)) {
          return currentSeverity; // sticky-upward
        }
        return target;
      };
      const ksNotifyRoles = (daysSince: number) => {
        const roles = ['resident_services_coordinator'];
        if (daysSince >= 180) {
          roles.push('executive_director', 'app_manager');
        } else if (daysSince >= 90) {
          roles.push('executive_director');
        }
        return roles;
      };
      const ksTitleFor = (daysSince: number, residentName: string, deadAliasLabel: string) => {
        const base = `${deadAliasLabel} LOA Conversion — Day ${daysSince} (${residentName})`;
        if (daysSince >= 180) return `${base} — ${daysSince}d unbillable, MAJOR BREAKDOWN`;
        if (daysSince >= 150) return `${base} — ${daysSince}d unbillable, escalate to manager`;
        if (daysSince >= 120) return `${base} — ${daysSince}d into unbillable gap`;
        if (daysSince >= 90) return `${base} — 90d unbillable, conversion overdue`;
        if (daysSince >= 60) return `${base} — 60d unbillable, follow up`;
        return `${base} — LOA ended, conversion in motion`;
      };
      const ksDescriptionFor = (daysSince: number, anchorAt: string, deadAliasLabel: string) => {
        const anchorLabel = anchorAt ? new Date(anchorAt).toISOString().slice(0, 10) : 'unknown';
        return `${deadAliasLabel} LOA reached its 2-invoice max on ${anchorLabel}. Day ${daysSince} since billing deactivation. Resident is currently unbillable — complete conversion to ILS or MasterCare Long-Term, or discharge.`;
      };
      const severityRank: Record<string, number> = { info: 0, warning: 1, critical: 2 };

      // Resolving-profile predicate. Returns { resolving: boolean, canonical?: string }
      // where canonical is the alias canonical that satisfied the rule (used
      // to pick the resolution note).
      const findResolvingCanonical = (profiles: any[]): { resolving: boolean; canonical?: string } => {
        const activeBillable = (profiles || []).filter(p => p.status === 'active' && p.billing_active === true);
        if (activeBillable.length === 0) return { resolving: false };

        const items = activeBillable.map(p => ({
          canonical: (aliasById[p.payer_alias_id]?.canonical || '').toLowerCase(),
        })).filter(i => i.canonical);

        // Strip charity — not resolving.
        const nonCharity = items.filter(i => i.canonical !== CHARITY_CANON);
        if (nonCharity.length === 0) return { resolving: false };

        // Strip resident's-portion when alone. If after removing it there's
        // still a billable, that billable counts.
        const nonResidentPortionAlone = nonCharity.filter(i => i.canonical !== PP_RESIDENT_CANON);
        if (nonResidentPortionAlone.length === 0) return { resolving: false };

        // Pick the most informative resolving canonical for the note text.
        // Priority: long-term (ILS / MC LT) → MC Recup (handoff) → other billable.
        const ltMatch = nonResidentPortionAlone.find(i => LONG_TERM.has(i.canonical));
        if (ltMatch) return { resolving: true, canonical: ltMatch.canonical };
        const recupMatch = nonResidentPortionAlone.find(i => i.canonical === MC_RECUP_CANON);
        if (recupMatch) return { resolving: true, canonical: recupMatch.canonical };
        return { resolving: true, canonical: nonResidentPortionAlone[0].canonical };
      };

      // Main loop — only placed/active residents.
      for (const resident of residents) {
        try {
          if (!resident?.id) continue;
          if (!placedActiveStatuses.has(resident.status)) continue;

          const profiles = profilesByResident[resident.id] || [];

          // Identify dead Kaiser/Sutter LOA profile(s).
          const deadLoaProfiles = profiles.filter(p => {
            if (p.billing_active !== false) return false;
            const c = (aliasById[p.payer_alias_id]?.canonical || '').toLowerCase();
            return KAISER_SUTTER.has(c);
          });
          if (deadLoaProfiles.length === 0) continue;

          // Pick the most-recently-anchored dead LOA profile (so we use the
          // latest LOA-end as the clock anchor).
          let anchorMs: number | null = null;
          let anchorIso = '';
          let anchorProfile: any = null;

          for (const p of deadLoaProfiles) {
            // Preferred anchor: loa_ending alert's triggered_at for this profile.
            const loaAlert = loaEndingByProfileId[p.id];
            let candidateIso = loaAlert?.triggered_at || null;

            // Fallback: latest AccountingInvoice.invoice_date for this profile.
            if (!candidateIso) {
              try {
                const invs = await base44.asServiceRole.entities.AccountingInvoice.filter({ billing_profile_id: p.id });
                if (Array.isArray(invs) && invs.length > 0) {
                  const dates = invs.map((i: any) => i.invoice_date).filter(Boolean).sort();
                  if (dates.length > 0) candidateIso = dates[dates.length - 1];
                }
              } catch (invErr) {
                console.warn(`${LOG} B.8 invoice fallback failed profile=${p.id}: ${invErr.message}`);
              }
            }

            if (!candidateIso) continue;
            const candidateMs = new Date(candidateIso).getTime();
            if (Number.isNaN(candidateMs)) continue;
            if (anchorMs === null || candidateMs > anchorMs) {
              anchorMs = candidateMs;
              anchorIso = candidateIso;
              anchorProfile = p;
            }
          }

          if (anchorMs === null || !anchorProfile) {
            console.warn(`${LOG} B.8 skipped resident=${resident.id}: no loa_ending alert AND no invoice fallback for Kaiser/Sutter dead LOA profile(s)`);
            continue;
          }

          const residentName = `${resident.first_name || ''} ${resident.last_name || ''}`.trim() || 'Resident';
          const deadCanonical = (aliasById[anchorProfile.payer_alias_id]?.canonical || '').toLowerCase();
          const deadAliasLabel = deadCanonical === 'kaiser' ? 'Kaiser' : (deadCanonical === 'sutter' ? 'Sutter' : 'LOA');

          const ck = `kaiser_sutter_conversion_${resident.id}`;
          const existing = ksAlertByResident[resident.id] || null;

          // Auto-resolve: is there a resolving billable profile?
          const resolveResult = findResolvingCanonical(profiles);
          if (resolveResult.resolving) {
            if (existing) {
              let resolvedNote: string;
              if (LONG_TERM.has(resolveResult.canonical || '')) {
                resolvedNote = `Auto-resolved: active ${resolveResult.canonical} long-term profile detected.`;
              } else if (resolveResult.canonical === MC_RECUP_CANON) {
                resolvedNote = 'Auto-resolved: converted to Recuperative — now tracked by Recup conversion clock.';
              } else {
                resolvedNote = `Auto-resolved: active billable profile on ${resolveResult.canonical} detected.`;
              }
              try {
                await doWrite(() => base44.asServiceRole.entities.SystemAlert.update(existing.id, {
                  resolved_at: now,
                  resolved_by: 'kaiser_sutter_conversion_auto_resolved',
                  resolved_notes: resolvedNote,
                }));
                alertsResolved.push({ type: 'kaiser_sutter_conversion_overdue', id: existing.id });
                console.log(`${LOG} RESOLVED kaiser_sutter_conversion_overdue for resident ${resident.id} (${resolvedNote})`);
              } catch (err) {
                console.warn(`${LOG} B.8 resolve failed alert=${existing.id}: ${err.message}`);
              }
            }
            continue;
          }

          // Compute days since the LOA-end anchor.
          const daysSince = Math.floor((Date.parse(now) - anchorMs) / (1000 * 60 * 60 * 24));
          const targetSeverity = ksSeverityFor(daysSince, existing?.severity || null);
          if (!targetSeverity) continue; // pre-day-30 — no alert yet

          if (!existing) {
            try {
              const title = ksTitleFor(daysSince, residentName, deadAliasLabel);
              const description = ksDescriptionFor(daysSince, anchorIso, deadAliasLabel);
              const notify_roles = ksNotifyRoles(daysSince);
              await doWrite(() => base44.asServiceRole.entities.SystemAlert.create({
                alert_domain: 'billing',
                alert_type: 'kaiser_sutter_conversion_overdue',
                severity: targetSeverity,
                resident_id: resident.id,
                facility_id: resident.assigned_facility_id || null,
                triggered_at: now,
                triggered_by_action: 'runBillingAlertSweep',
                title,
                description,
                action_url: `/residents/${resident.id}?tab=billing`,
                context_key: ck,
                notify_roles,
              }));
              alertsCreated.push({ type: 'kaiser_sutter_conversion_overdue', resident: residentName, day: daysSince });
              console.log(`${LOG} CREATED kaiser_sutter_conversion_overdue for resident ${resident.id} day=${daysSince} sev=${targetSeverity}`);
            } catch (err) {
              console.warn(`${LOG} B.8 create failed resident=${resident.id}: ${err.message}`);
            }
          } else {
            // Update existing alert's severity / title / description / notify_roles
            // as the day count advances. Severity is sticky-upward.
            const needsBump =
              (severityRank[targetSeverity] || 0) > (severityRank[existing.severity] || 0) ||
              (existing.title || '').indexOf(`Day ${daysSince}`) === -1;
            if (!needsBump) continue;
            try {
              await doWrite(() => base44.asServiceRole.entities.SystemAlert.update(existing.id, {
                severity: targetSeverity,
                title: ksTitleFor(daysSince, residentName, deadAliasLabel),
                description: ksDescriptionFor(daysSince, anchorIso, deadAliasLabel),
                notify_roles: ksNotifyRoles(daysSince),
              }));
              console.log(`${LOG} UPDATED kaiser_sutter_conversion_overdue alert=${existing.id} day=${daysSince} sev=${existing.severity}→${targetSeverity}`);
            } catch (err) {
              console.warn(`${LOG} B.8 update failed alert=${existing.id}: ${err.message}`);
            }
          }
        } catch (perRowErr) {
          console.warn(`${LOG} B.8 row failure resident=${resident?.id}: ${perRowErr.message}`);
        }
      }
    } catch (b8Err) {
      console.warn(`${LOG} B.8 sweep failed (non-fatal): ${b8Err.message}`);
    }

    console.log(`${LOG} Sweep complete: ${alertsCreated.length} created, ${alertsResolved.length} resolved`);

    return Response.json({
      success: true,
      alerts_created: alertsCreated.length,
      alerts_resolved: alertsResolved.length,
      details: { created: alertsCreated, resolved: alertsResolved },
    });

  } catch (error) {
    console.error(`${LOG} FATAL: ${error.message}`);
    return Response.json({ error: error.message }, { status: 500 });
  }
});