/**
 * auditTodaysOnboardings
 *
 * READ-ONLY admin audit of BillingProfiles created today (Pacific Time).
 * Walks each profile, resolves its Resident / PayerAlias / Facility / LLC /
 * AccountingInvoices / BillingAuditLogs, computes derived fields (recoup
 * usage, expected vs actual LLC prefix, per-invoice net-terms drift),
 * classifies into Phase 0.6 cleanup buckets, and returns one JSON blob.
 *
 * Admin-gated. Returns 403 for non-admin callers.
 *
 * Invariants:
 *   - No .create(), .update(), or .delete() calls anywhere.
 *   - No invocations of other functions.
 *   - No data writes of any kind.
 *
 * Invoke from the admin Functions page with body `{}` (no parameters
 * required).
 */
import { createClientFromRequest } from 'npm:@base44/sdk@0.8.25';

// ── Date helpers (PT-locked, never UTC for date-only logic) ──────────────
const PT_TIMEZONE = 'America/Los_Angeles';
function todayPT(): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: PT_TIMEZONE,
    year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(new Date());
}
function parseLocal(s: string): Date {
  const [y, m, d] = s.split('-').map(Number);
  return new Date(y, m - 1, d);
}
function ptMidnightUtcIsoForToday(): string {
  // Compute the UTC instant corresponding to today's PT midnight.
  // Today PT midnight is at 07:00 UTC during PDT (March–November) and
  // 08:00 UTC during PST. Use Intl to derive the correct offset for
  // today's date rather than hardcoding 07:00.
  const todayPtStr = todayPT();
  const [y, m, d] = todayPtStr.split('-').map(Number);
  // Probe noon-PT on this date to determine the UTC offset for PT today.
  const probe = new Date(Date.UTC(y, m - 1, d, 12, 0, 0));
  const ptHourAtProbe = Number(
    new Intl.DateTimeFormat('en-US', { timeZone: PT_TIMEZONE, hour: '2-digit', hour12: false }).format(probe)
  );
  // ptHourAtProbe is the PT hour when UTC is noon. So offset = 12 - ptHourAtProbe.
  const offsetHours = 12 - ptHourAtProbe;
  const midnightUtc = new Date(Date.UTC(y, m - 1, d, offsetHours, 0, 0));
  return midnightUtc.toISOString();
}
function daysBetween(aStr: string, bStr: string): number {
  // Inclusive day count from a to b. Returns negative if b < a.
  const a = parseLocal(aStr);
  const b = parseLocal(bStr);
  return Math.round((b.getTime() - a.getTime()) / 86400000);
}

// Expected LLC prefix: uppercase, strip non-alphanumerics, NO truncation.
// claimInvoiceNumber currently applies .slice(0, 6) which collapses any
// 7+ char id (e.g. LLC0001) to its first 6 chars (LLC000), causing
// neighboring LLCs to collide. This audit reports the un-truncated form
// so we can detect collapse.
function expectedLlcPrefix(llcIdOrName: string): string {
  return (llcIdOrName || '').toString().toUpperCase().replace(/[^A-Z0-9]/g, '');
}
// Actual prefix as it appears on a generated invoice number (before the -INV- separator).
function extractActualPrefix(invoiceNumber: string): string {
  if (!invoiceNumber) return '';
  const idx = invoiceNumber.indexOf('-INV-');
  return idx > 0 ? invoiceNumber.slice(0, idx) : invoiceNumber;
}

// Net days between invoice.date and invoice.due_date.
function netDays(invDate?: string, dueDate?: string): number | null {
  if (!invDate || !dueDate) return null;
  return daysBetween(invDate, dueDate);
}

// Period overlap check: existing.start ≤ other.end AND existing.end ≥ other.start
function periodsOverlap(aStart: string, aEnd: string, bStart: string, bEnd: string): boolean {
  if (!aStart || !aEnd || !bStart || !bEnd) return false;
  return aStart <= bEnd && aEnd >= bStart;
}

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me();
    if (!user) return Response.json({ error: 'Unauthorized' }, { status: 401 });
    if (user?.role !== 'admin') {
      return Response.json({ error: 'Forbidden: Admin access required' }, { status: 403 });
    }

    const todayStr = todayPT();
    const sinceUtcIso = ptMidnightUtcIsoForToday();

    // ── Load BillingProfiles created today (PT) ─────────────────────────
    // We fetch all profiles and filter in-memory rather than relying on
    // a $gte server-side query, because Base44's date-range filter syntax
    // varies. In-memory filter is read-only and fine for a one-shot audit.
    //
    // NOTE: the activation_mode filter was REMOVED in the diagnostic
    // expansion. Some profiles in production carry null / undefined /
    // 'manual' / other values for activation_mode and were silently
    // excluded by the prior filter. We now include every BillingProfile
    // created since today's PT-midnight cutoff regardless of activation
    // mode. The diagnostics section below reports the actual distribution
    // of activation_mode values found, so the operator can verify
    // coverage.
    const allProfiles: any[] = await base44.asServiceRole.entities.BillingProfile.list();
    const totalBillingProfilesInDb = (allProfiles || []).length;

    // Helper to normalize a created_date value for cutoff comparison.
    // Handles ISO strings, Date objects, and numeric timestamps.
    function normalizeCreatedDate(raw: any): { iso: string | null; type: string } {
      const t = raw === null ? 'null'
        : raw === undefined ? 'undefined'
        : raw instanceof Date ? 'Date'
        : typeof raw;
      if (raw === null || raw === undefined) return { iso: null, type: t };
      try {
        const d = raw instanceof Date ? raw : new Date(raw);
        if (isNaN(d.getTime())) return { iso: null, type: t };
        return { iso: d.toISOString(), type: t };
      } catch {
        return { iso: null, type: t };
      }
    }

    // Diagnostic: 10 most recently created profiles, regardless of date,
    // with normalized created_date + cutoff match status.
    const profilesByCreatedDateDesc = (allProfiles || [])
      .slice()
      .sort((a: any, b: any) => {
        const at = normalizeCreatedDate(a.created_date).iso || '';
        const bt = normalizeCreatedDate(b.created_date).iso || '';
        return at < bt ? 1 : (at > bt ? -1 : 0);
      });
    const sampleRecentProfiles = profilesByCreatedDateDesc.slice(0, 10).map((p: any) => {
      const norm = normalizeCreatedDate(p.created_date);
      return {
        id: p.id,
        resident_id: p.resident_id,
        payer_name: p.payer_name,
        status: p.status,
        activation_mode: p.activation_mode ?? null,
        created_date: p.created_date,
        typeof_created_date: norm.type,
        created_date_iso_normalized: norm.iso,
        matches_cutoff: norm.iso !== null && norm.iso >= sinceUtcIso,
      };
    });

    // Today's profiles: now uses ONLY the created_date cutoff. No
    // activation_mode filter.
    const todaysProfiles = (allProfiles || []).filter((p: any) => {
      const norm = normalizeCreatedDate(p.created_date);
      return norm.iso !== null && norm.iso >= sinceUtcIso;
    });
    const profilesWithCreatedDateTodayPt = todaysProfiles.length;

    // Activation-mode distribution among today's profiles.
    const activationModeDistribution: Record<string, number> = {};
    for (const p of todaysProfiles) {
      const key =
        p.activation_mode === null ? 'null'
        : p.activation_mode === undefined ? 'undefined'
        : String(p.activation_mode);
      activationModeDistribution[key] = (activationModeDistribution[key] || 0) + 1;
    }

    // Bulk-load supporting entities once.
    const [allAliases, allFacilities, allLlcs] = await Promise.all([
      base44.asServiceRole.entities.PayerAlias.list(),
      base44.asServiceRole.entities.Facility.list(),
      base44.asServiceRole.entities.LLC.list(),
    ]);
    const aliasById = new Map((allAliases || []).map((a: any) => [a.id, a]));
    const facilityById = new Map((allFacilities || []).map((f: any) => [f.id, f]));
    const llcById = new Map((allLlcs || []).map((l: any) => [l.id, l]));
    // Map by llc_id text field too (e.g. "LLC-0001") for prefix lookups.
    const llcByCode = new Map((allLlcs || []).map((l: any) => [l.llc_id, l]));

    // Buckets accumulator
    const bucketSummary: Record<string, number> = {
      BUCKET_OK: 0,
      BUCKET_RECOUP_EXPIRED_NO_INVOICES: 0,
      BUCKET_RECOUP_EXPIRED_WITH_AUTOSTOP: 0,
      BUCKET_NUMBER_COLLISION: 0,
      BUCKET_WRONG_TERMS: 0,
      BUCKET_MISSING_INVOICES: 0,
      BUCKET_DUPLICATE_PERIODS: 0,
      BUCKET_PREFIX_COLLAPSED: 0,
      BUCKET_OTHER: 0,
    };

    // For global prefix-collision detection
    const prefixToLlcs = new Map<string, Set<string>>(); // actualPrefix → set of llc_id codes
    // For global duplicate-invoice-number detection (across today's profiles)
    const numberOccurrences = new Map<string, { count: number; residents: Set<string> }>();

    const profileRows: any[] = [];

    for (const profile of todaysProfiles) {
      const residentId = profile.resident_id;
      const aliasId = profile.payer_alias_id;

      // Resident
      let resident: any = null;
      if (residentId) {
        const rs = await base44.asServiceRole.entities.Resident.filter({ id: residentId });
        resident = rs?.[0] || null;
      }
      const residentName = resident
        ? `${resident.first_name || ''} ${resident.last_name || ''}`.trim() || '(unnamed)'
        : '(resident missing)';

      // Alias
      const alias: any = aliasId ? (aliasById.get(aliasId) || null) : null;

      // Facility + LLC via resident.assigned_facility_id
      let facility: any = null;
      let llc: any = null;
      if (resident?.assigned_facility_id) {
        facility = facilityById.get(resident.assigned_facility_id) || null;
        if (facility?.llc_id) llc = llcById.get(facility.llc_id) || null;
      }
      const llcIdText: string = llc?.llc_id || llc?.name || '';
      const expectedPrefix = expectedLlcPrefix(llcIdText);

      // Invoices (non-void) on this profile
      const allInvoicesForProfile: any[] = await base44.asServiceRole.entities.AccountingInvoice.filter({
        billing_profile_id: profile.id,
      });
      const invoices = (allInvoicesForProfile || []).filter((i: any) => i.status !== 'void');
      // Sort by date asc then number
      invoices.sort((a: any, b: any) => {
        const ad = a.date || ''; const bd = b.date || '';
        if (ad !== bd) return ad < bd ? -1 : 1;
        return (a.number || '').localeCompare(b.number || '');
      });

      // Audit log entries
      let auditLog: any[] = [];
      try {
        const logs: any[] = await base44.asServiceRole.entities.BillingAuditLog.filter({
          entity_type: 'BillingProfile',
          entity_id: profile.id,
        });
        auditLog = (logs || [])
          .sort((a: any, b: any) =>
            new Date(b.performed_at || 0).getTime() - new Date(a.performed_at || 0).getTime()
          )
          .slice(0, 20)
          .map((l: any) => ({
            performed_at: l.performed_at,
            performed_by: l.performed_by,
            action: l.action,
            notes: l.notes,
          }));
      } catch {
        // BillingAuditLog query failed — non-fatal, leave empty.
      }

      // Recoup days (MasterCare Recuperative only)
      let recoupDaysUsed: number | null = null;
      let recoupRemaining: number | null = null;
      if (alias?.canonical === 'mastercare_recuperative' && resident?.recoup_start_date) {
        recoupDaysUsed = daysBetween(resident.recoup_start_date, todayStr);
        recoupRemaining = 90 - recoupDaysUsed;
      }

      // Per-invoice derived fields
      const invoiceRows = invoices.map((inv: any) => {
        const actualPrefix = extractActualPrefix(inv.number || '');
        const netActual = netDays(inv.date, inv.due_date);
        const netExpected = alias?.payment_terms_days ?? null;
        const mismatch =
          netActual !== null && netExpected !== null && netActual !== netExpected;
        // Record for global collision detection
        if (actualPrefix && llcIdText) {
          if (!prefixToLlcs.has(actualPrefix)) prefixToLlcs.set(actualPrefix, new Set());
          prefixToLlcs.get(actualPrefix)!.add(llcIdText);
        }
        if (inv.number) {
          const occ = numberOccurrences.get(inv.number) || { count: 0, residents: new Set<string>() };
          occ.count += 1;
          occ.residents.add(residentName);
          numberOccurrences.set(inv.number, occ);
        }
        return {
          number: inv.number,
          actual_llc_prefix: actualPrefix,
          period_start: inv.period_start,
          period_end: inv.period_end,
          total: inv.total,
          status: inv.status,
          delivery_status: inv.delivery_status,
          date: inv.date,
          due_date: inv.due_date,
          net_days_actual: netActual,
          net_days_expected: netExpected,
          net_terms_mismatch: mismatch,
          invoice_type: inv.invoice_type,
          notes: inv.notes,
        };
      });

      // ── Bucket classification ─────────────────────────────────────────
      const buckets: string[] = [];
      const otherReasons: string[] = [];

      // Prefix collapse
      const firstInvoicePrefix = invoiceRows[0]?.actual_llc_prefix || null;
      const prefixCollapsed = !!(
        firstInvoicePrefix &&
        expectedPrefix &&
        firstInvoicePrefix !== expectedPrefix
      );
      if (prefixCollapsed) buckets.push('BUCKET_PREFIX_COLLAPSED');

      // Number collision (same number appears 2+ times in non-void on THIS profile)
      const numbersOnProfile = invoiceRows.map((r) => r.number).filter(Boolean);
      const numberCounts: Record<string, number> = {};
      for (const n of numbersOnProfile) numberCounts[n] = (numberCounts[n] || 0) + 1;
      const profileNumberCollision = Object.values(numberCounts).some((c) => c >= 2);
      if (profileNumberCollision) buckets.push('BUCKET_NUMBER_COLLISION');

      // Wrong net terms — any invoice mismatched
      if (invoiceRows.some((r) => r.net_terms_mismatch)) buckets.push('BUCKET_WRONG_TERMS');

      // Missing invoices: billing_start in past, profile active, zero invoices
      if (
        profile.start_date &&
        profile.start_date < todayStr &&
        invoices.length === 0 &&
        profile.status === 'active' &&
        profile.billing_active !== false
      ) {
        buckets.push('BUCKET_MISSING_INVOICES');
      }

      // Duplicate periods on profile
      let dupPeriods = false;
      for (let i = 0; i < invoiceRows.length && !dupPeriods; i++) {
        for (let j = i + 1; j < invoiceRows.length; j++) {
          if (
            periodsOverlap(
              invoiceRows[i].period_start, invoiceRows[i].period_end,
              invoiceRows[j].period_start, invoiceRows[j].period_end
            )
          ) {
            dupPeriods = true;
            break;
          }
        }
      }
      if (dupPeriods) buckets.push('BUCKET_DUPLICATE_PERIODS');

      // Recoup expired
      if (recoupDaysUsed !== null && recoupDaysUsed >= 90) {
        if (invoices.length === 0) {
          buckets.push('BUCKET_RECOUP_EXPIRED_NO_INVOICES');
        } else if (
          profile.status === 'ended' &&
          invoices.some((i: any) => /final|discharge|autostop/i.test(i.notes || ''))
        ) {
          buckets.push('BUCKET_RECOUP_EXPIRED_WITH_AUTOSTOP');
        } else {
          otherReasons.push(
            `Recoup days used (${recoupDaysUsed}) >= 90 but profile not in clean autoStop state`
          );
        }
      }

      // OTHER catch-alls
      if (!alias) otherReasons.push('PayerAlias not resolvable');
      if (!facility) otherReasons.push('Facility not resolvable from resident.assigned_facility_id');
      if (!llc) otherReasons.push('LLC not resolvable from facility.llc_id');

      if (otherReasons.length > 0) buckets.push('BUCKET_OTHER');

      // BUCKET_OK only if no anomalies and at least one invoice (unless future billing start)
      const noAnomalies = buckets.length === 0;
      const billingStartIsPastOrToday = profile.start_date && profile.start_date <= todayStr;
      if (noAnomalies && invoices.length > 0) {
        buckets.push('BUCKET_OK');
      } else if (noAnomalies && !billingStartIsPastOrToday) {
        // Future-dated, zero invoices is expected — still OK.
        buckets.push('BUCKET_OK');
      } else if (noAnomalies && invoices.length === 0) {
        // No invoices but no detected anomaly either — flag OTHER
        otherReasons.push('No invoices yet and no other anomaly detected (possibly fine)');
        buckets.push('BUCKET_OTHER');
      }

      // Tally buckets in summary
      for (const b of buckets) {
        bucketSummary[b] = (bucketSummary[b] || 0) + 1;
      }

      profileRows.push({
        resident_name: residentName,
        resident_id: residentId,
        profile_id: profile.id,
        move_in_date: resident?.move_in_date || null,
        billing_start_date: profile.start_date || null,
        go_live_date: profile.go_live_date || null,
        activation_mode: profile.activation_mode,
        created_date: profile.created_date,
        payer_alias_id: aliasId,
        payer_alias_name: alias?.alias || null,
        payer_alias_canonical: alias?.canonical || null,
        alias_billing_type: alias?.billing_type || null,
        alias_invoice_schedule: alias?.invoice_schedule || null,
        alias_billing_period_direction: alias?.billing_period_direction || null,
        alias_billing_calculation_method: alias?.billing_calculation_method || null,
        alias_payment_terms_days: alias?.payment_terms_days ?? null,
        alias_max_invoices: alias?.max_invoices ?? null,
        alias_requires_manual_portal_upload: alias?.requires_manual_portal_upload ?? null,
        alias_alert_bookkeeping_on_generation: alias?.alert_bookkeeping_on_generation ?? null,
        facility_name: facility?.name || null,
        facility_id: facility?.id || null,
        llc_id: llcIdText || null,
        llc_name: llc?.name || null,
        expected_llc_prefix: expectedPrefix || null,
        profile_status: profile.status,
        billing_active: profile.billing_active,
        recurring_enabled: profile.recurring_enabled,
        next_invoice_date: profile.next_invoice_date,
        rate_amount: profile.rate_amount,
        rate_type: profile.rate_type,
        recoup_start_date: resident?.recoup_start_date || null,
        recoup_days_used: recoupDaysUsed,
        recoup_remaining: recoupRemaining,
        invoice_count: invoices.length,
        invoices: invoiceRows,
        buckets,
        bucket_other_reasons: otherReasons.length > 0 ? otherReasons : undefined,
        audit_log_recent: auditLog,
      });
    }

    // ── Global anomalies ────────────────────────────────────────────────
    const prefixCollisions: any[] = [];
    for (const [prefix, llcSet] of prefixToLlcs.entries()) {
      if (llcSet.size >= 2) {
        prefixCollisions.push({
          prefix,
          actual_llcs: Array.from(llcSet).map((code) => {
            const l: any = llcByCode.get(code);
            return { llc_id: code, name: l?.name || null };
          }),
        });
      }
    }
    const duplicateInvoiceNumbers: any[] = [];
    for (const [number, occ] of numberOccurrences.entries()) {
      if (occ.count >= 2) {
        duplicateInvoiceNumbers.push({
          number,
          occurrences: occ.count,
          residents: Array.from(occ.residents),
        });
      }
    }

    return Response.json({
      audit_date: todayStr,
      audit_since_utc: sinceUtcIso,
      total_profiles_today: profileRows.length,
      // ── Diagnostic block: surfaces why a profile is or isn't in scope ──
      // Helps debug "expected N profiles, got M" situations. All counts
      // are post-cutoff (created_date >= today PT midnight UTC) unless
      // explicitly noted otherwise.
      diagnostics: {
        total_billingprofiles_in_db: totalBillingProfilesInDb,
        profiles_with_created_date_today_pt: profilesWithCreatedDateTodayPt,
        activation_mode_distribution: activationModeDistribution,
        sample_recent_profiles: sampleRecentProfiles,
        note: 'sample_recent_profiles shows the 10 most recently created BillingProfile records regardless of date, with normalized created_date + cutoff match status. activation_mode_distribution counts today\'s profiles only.',
      },
      bucket_summary: bucketSummary,
      profiles: profileRows,
      global_anomalies: {
        prefix_collisions: prefixCollisions,
        duplicate_invoice_numbers: duplicateInvoiceNumbers,
      },
      note: 'READ-ONLY audit. No records were modified or created. No functions were invoked. activation_mode filter REMOVED — all BillingProfiles created today are included.',
    });
  } catch (error: any) {
    console.error('[auditTodaysOnboardings] FATAL:', error?.message);
    return Response.json({ error: error?.message || 'Unknown error' }, { status: 500 });
  }
});
