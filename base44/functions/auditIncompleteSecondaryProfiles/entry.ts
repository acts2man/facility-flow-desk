/**
 * auditIncompleteSecondaryProfiles
 *
 * Finds all BillingProfiles that are in a stalled/incomplete state matching
 * the William Echols pattern:
 *   - billing_setup_complete = false OR null
 *   - billing_entity_id = null
 *   - status = active
 *   - is_soft_deleted != true
 *
 * Also flags profiles where recurring_enabled = false on a non-supplemental
 * profile that appears to have been created by the wizard (has start_date, rate_amount > 0).
 *
 * Returns a full audit report with resident names, facility, payer info, and
 * the specific flags that are wrong on each profile.
 */
import { createClientFromRequest } from 'npm:@base44/sdk@0.8.25';

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me();
    if (!user || user.role !== 'admin') {
      return Response.json({ error: 'Admin access required' }, { status: 403 });
    }

    // Load all the reference data in parallel
    const [allProfiles, allResidents, allFacilities, allAliases] = await Promise.all([
      base44.asServiceRole.entities.BillingProfile.list('-created_date', 2000),
      base44.asServiceRole.entities.Resident.list('-created_date', 2000),
      base44.asServiceRole.entities.Facility.list(),
      base44.asServiceRole.entities.PayerAlias.list(),
    ]);

    // Build lookup maps
    const residentMap = Object.fromEntries(allResidents.map(r => [r.id, r]));
    const facilityMap = Object.fromEntries(allFacilities.map(f => [f.id, f]));
    const aliasMap = Object.fromEntries(allAliases.map(a => [a.id, a]));

    // Active, non-deleted residents for scoping
    const activeResidentIds = new Set(
      allResidents
        .filter(r => r.status === 'active' || r.status === 'placed')
        .map(r => r.id)
    );

    // Group profiles by resident
    const profilesByResident = {};
    for (const p of allProfiles) {
      if (!p.resident_id) continue;
      if (!profilesByResident[p.resident_id]) profilesByResident[p.resident_id] = [];
      profilesByResident[p.resident_id].push(p);
    }

    const stalledProfiles = [];
    const recurringDisabledWarnings = [];

    for (const profile of allProfiles) {
      // Skip soft-deleted
      if (profile.is_soft_deleted) continue;
      // Skip legacy imports
      if (profile.is_legacy_import || profile.is_imported) continue;
      // Skip inactive/paused
      if (profile.status !== 'active') continue;
      // Skip zero-rate (charity/subsidy)
      if (!profile.rate_amount || profile.rate_amount === 0) continue;

      const resident = residentMap[profile.resident_id];
      if (!resident) continue;

      // Only care about active/placed residents
      if (!activeResidentIds.has(profile.resident_id)) continue;

      const facility = facilityMap[resident.assigned_facility_id];
      const alias = aliasMap[profile.payer_alias_id] || null;
      const residentName = `${resident.first_name} ${resident.last_name}`;

      const issues = [];

      // Issue 1: billing_setup_complete is false/null
      if (!profile.billing_setup_complete) {
        issues.push('billing_setup_complete=false');
      }

      // Issue 2: billing_entity_id is null
      if (!profile.billing_entity_id) {
        issues.push('billing_entity_id=null');
      }

      // Issue 3: recurring_enabled=false on a non-LOA, non-supplemental profile
      // that has a start_date and rate — these should be enabled
      const isLoaPayer = alias?.invoice_schedule === 'admission_date_anchored' && alias?.max_invoices;
      const isManualOnly = alias?.manual_only;
      const isSupplemental = profile.billing_type === 'supplemental';

      if (!profile.recurring_enabled && !isLoaPayer && !isManualOnly && !isSupplemental && profile.start_date) {
        issues.push('recurring_enabled=false (unexpected)');
      }

      // Issue 4: no next_invoice_date set (and not LOA/manual)
      if (!profile.next_invoice_date && !isLoaPayer && !isManualOnly) {
        issues.push('next_invoice_date=null');
      }

      if (issues.length > 0) {
        stalledProfiles.push({
          profile_id: profile.id,
          resident_id: profile.resident_id,
          resident_name: residentName,
          resident_status: resident.status,
          facility_name: facility?.name || 'Unknown',
          payer_name: profile.payer_name,
          payer_type: profile.payer_type,
          billing_type: profile.billing_type,
          alias_canonical: alias?.canonical || null,
          start_date: profile.start_date,
          rate_amount: profile.rate_amount,
          rate_type: profile.rate_type,
          recurring_enabled: profile.recurring_enabled,
          billing_setup_complete: profile.billing_setup_complete,
          billing_entity_id: profile.billing_entity_id,
          next_invoice_date: profile.next_invoice_date,
          go_live_date: profile.go_live_date,
          created_date: profile.created_date,
          issues,
          // Is this the William pattern exactly?
          is_william_pattern: !profile.billing_setup_complete && !profile.billing_entity_id,
        });
      }

      // Separate warning list: recurring=false but otherwise looks fine
      // (billing_setup_complete=true, has billing_entity_id) — may be intentional
      if (
        profile.billing_setup_complete &&
        profile.billing_entity_id &&
        !profile.recurring_enabled &&
        !isLoaPayer &&
        !isManualOnly &&
        !isSupplemental &&
        profile.start_date
      ) {
        recurringDisabledWarnings.push({
          profile_id: profile.id,
          resident_name: residentName,
          payer_name: profile.payer_name,
          start_date: profile.start_date,
          facility_name: facility?.name || 'Unknown',
          note: 'billing_setup_complete=true but recurring_enabled=false — may be intentional (manually disabled)',
        });
      }
    }

    // Summarize by issue type
    const williamPatternCount = stalledProfiles.filter(p => p.is_william_pattern).length;
    const setupIncompleteOnly = stalledProfiles.filter(p =>
      p.issues.includes('billing_setup_complete=false') && !p.is_william_pattern
    ).length;

    // Sort: William pattern first, then by resident name
    stalledProfiles.sort((a, b) => {
      if (a.is_william_pattern && !b.is_william_pattern) return -1;
      if (!a.is_william_pattern && b.is_william_pattern) return 1;
      return a.resident_name.localeCompare(b.resident_name);
    });

    return Response.json({
      success: true,
      summary: {
        total_active_profiles_checked: allProfiles.filter(p => !p.is_soft_deleted && !p.is_legacy_import && p.status === 'active').length,
        stalled_profiles_found: stalledProfiles.length,
        william_pattern_exact: williamPatternCount,
        setup_incomplete_other: setupIncompleteOnly,
        recurring_disabled_warnings: recurringDisabledWarnings.length,
      },
      stalled_profiles: stalledProfiles,
      recurring_disabled_warnings: recurringDisabledWarnings,
    });

  } catch (error) {
    console.error('[auditIncompleteSecondaryProfiles] ERROR:', error.message);
    return Response.json({ error: error.message }, { status: 500 });
  }
});