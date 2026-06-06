/**
 * auditAllResidentBillingInvoices
 *
 * READ-ONLY admin audit. Scans EVERY BillingProfile and every AccountingInvoice
 * in the database (no date filter, no resident filter). Surfaces every broken
 * invoice and computes voidability so the operator can decide cleanup scope
 * before the slice(0,7) + LLC-filter-key fix lands.
 *
 * Per-invoice flag categories:
 *   PREFIX_COLLAPSED                 — actual prefix shorter than expected
 *                                      (e.g. "LLC000" instead of "LLC0001")
 *   PREFIX_OK_BUT_FROM_BUGGED_RANGE  — prefix matches expected, but the LLC
 *                                      code's length means the prefix happens
 *                                      to look right; included so operator
 *                                      can sanity-check by eye
 *   WRONG_NET_TERMS                  — (due_date - date) != alias.payment_terms_days
 *   NUMBER_COLLIDES_GLOBALLY         — same number appears on ≥2 non-void
 *                                      invoices across the DB
 *   DUPLICATE_PERIOD_SAME_RESIDENT   — overlaps another non-void invoice on
 *                                      the same resident
 *   STATUS_PAID                      — invoice already paid (do NOT void)
 *   STATUS_SENT                      — delivery_status indicates payer received
 *   STATUS_SYNCED_QB                 — qb_invoice_id set (already in QuickBooks)
 *   SAFE_TO_VOID                     — none of the status flags fire and the
 *                                      invoice is non-void
 *
 * Voiding recommendation per invoice:
 *   - safe_to_void: SAFE_TO_VOID flag present and at least one "broken" flag
 *     (PREFIX_COLLAPSED / NUMBER_COLLIDES_GLOBALLY / DUPLICATE_PERIOD_SAME_RESIDENT
 *     / WRONG_NET_TERMS) present
 *   - do_not_void: any of STATUS_PAID, STATUS_SYNCED_QB
 *   - requires_review: STATUS_SENT (customer-received but not paid/synced) or
 *     ambiguous combinations
 *
 * Admin-gated. 401 if unauthenticated, 403 if not admin.
 *
 * Invariants:
 *   - No .create(), .update(), or .delete() calls anywhere.
 *   - No functions.invoke() calls.
 *   - No data writes of any kind.
 *
 * Invoke with body `{}`.
 */
import { createClientFromRequest } from 'npm:@base44/sdk@0.8.25';

// ── Helpers (read-only computations) ─────────────────────────────────────
function expectedLlcPrefix(llcCode: string | null | undefined): string {
  // Mirrors the FIXED form: strip non-alphanumerics, uppercase, NO truncation.
  if (!llcCode) return '';
  return llcCode.toString().toUpperCase().replace(/[^A-Z0-9]/g, '');
}
function extractActualPrefix(invoiceNumber: string | null | undefined): string {
  if (!invoiceNumber) return '';
  const idx = invoiceNumber.indexOf('-INV-');
  return idx > 0 ? invoiceNumber.slice(0, idx) : '';
}
function daysBetween(a: string | undefined, b: string | undefined): number | null {
  if (!a || !b) return null;
  const [ay, am, ad] = a.split('-').map(Number);
  const [by, bm, bd] = b.split('-').map(Number);
  if (!ay || !by) return null;
  return Math.round((new Date(by, bm - 1, bd).getTime() - new Date(ay, am - 1, ad).getTime()) / 86400000);
}
function periodsOverlap(aStart?: string, aEnd?: string, bStart?: string, bEnd?: string): boolean {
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

    // ── Bulk load (single roundtrip per table) ──────────────────────────
    const [allProfiles, allInvoices, allFacilities, allLlcs, allAliases, allResidents] = await Promise.all([
      base44.asServiceRole.entities.BillingProfile.list(),
      base44.asServiceRole.entities.AccountingInvoice.list(),
      base44.asServiceRole.entities.Facility.list(),
      base44.asServiceRole.entities.LLC.list(),
      base44.asServiceRole.entities.PayerAlias.list(),
      base44.asServiceRole.entities.Resident.list(),
    ]);

    const profiles = allProfiles || [];
    const invoicesAll = allInvoices || [];
    const facilities = allFacilities || [];
    const llcs = allLlcs || [];
    const aliases = allAliases || [];
    const residents = allResidents || [];

    const facilityById = new Map((facilities as any[]).map((f) => [f.id, f]));
    const llcByCode = new Map((llcs as any[]).map((l) => [l.llc_id, l]));
    const aliasById = new Map((aliases as any[]).map((a) => [a.id, a]));
    const residentById = new Map((residents as any[]).map((r) => [r.id, r]));

    // ── Global indexes for cross-DB anomaly detection ───────────────────
    // 1) number → invoice records (non-void only)
    const nonVoid = (invoicesAll as any[]).filter((i) => i.status !== 'void');
    const numberToInvoices = new Map<string, any[]>();
    for (const inv of nonVoid) {
      if (!inv.number) continue;
      if (!numberToInvoices.has(inv.number)) numberToInvoices.set(inv.number, []);
      numberToInvoices.get(inv.number)!.push(inv);
    }

    // 2) prefix → set of true LLC codes (to detect collapse evidence)
    const prefixToLlcCodes = new Map<string, Set<string>>();
    const prefixToInvoiceCount = new Map<string, number>();
    for (const inv of nonVoid) {
      const actualPrefix = extractActualPrefix(inv.number);
      if (!actualPrefix) continue;
      prefixToInvoiceCount.set(actualPrefix, (prefixToInvoiceCount.get(actualPrefix) || 0) + 1);
      // Find the invoice's facility → llc to determine the TRUE LLC code
      const fac: any = inv.facility_id ? facilityById.get(inv.facility_id) : null;
      const trueLlcCode = fac?.llc_id;
      if (trueLlcCode) {
        if (!prefixToLlcCodes.has(actualPrefix)) prefixToLlcCodes.set(actualPrefix, new Set());
        prefixToLlcCodes.get(actualPrefix)!.add(trueLlcCode);
      }
    }

    // 3) profile_id → non-void invoices (for per-profile period-overlap check)
    const profileIdToInvoices = new Map<string, any[]>();
    for (const inv of nonVoid) {
      if (!inv.billing_profile_id) continue;
      if (!profileIdToInvoices.has(inv.billing_profile_id)) profileIdToInvoices.set(inv.billing_profile_id, []);
      profileIdToInvoices.get(inv.billing_profile_id)!.push(inv);
    }

    // 4) resident_id → non-void invoices (for per-resident period-overlap check)
    const residentIdToInvoices = new Map<string, any[]>();
    for (const inv of nonVoid) {
      if (!inv.resident_id) continue;
      if (!residentIdToInvoices.has(inv.resident_id)) residentIdToInvoices.set(inv.resident_id, []);
      residentIdToInvoices.get(inv.resident_id)!.push(inv);
    }

    // ── Per-profile rows ────────────────────────────────────────────────
    const profileRows: any[] = [];
    let totalSafe = 0;
    let totalReview = 0;
    let totalDoNotVoid = 0;
    const byResident: Record<string, { resident_name: string; safe: number; review: number; do_not_void: number }> = {};

    for (const profile of profiles as any[]) {
      const resident: any = profile.resident_id ? residentById.get(profile.resident_id) : null;
      const residentName = resident
        ? `${resident.first_name || ''} ${resident.last_name || ''}`.trim() || '(unnamed)'
        : '(resident missing)';
      const alias: any = profile.payer_alias_id ? aliasById.get(profile.payer_alias_id) : null;

      // Facility resolution: prefer assignment-derived facility from resident,
      // fall back to whatever the invoice itself records (handled per-invoice below).
      const facility: any = resident?.assigned_facility_id ? facilityById.get(resident.assigned_facility_id) : null;
      const facilityLlcCode: string | null = facility?.llc_id || null;
      const expectedPrefix = expectedLlcPrefix(facilityLlcCode);
      const resolvedLlcName = facilityLlcCode ? (llcByCode.get(facilityLlcCode)?.name ?? null) : null;

      // Profile's non-void invoices, sorted by date asc
      const profileInvoices = (profileIdToInvoices.get(profile.id) || []).slice().sort((a, b) => {
        const ad = a.date || '';
        const bd = b.date || '';
        return ad < bd ? -1 : ad > bd ? 1 : 0;
      });

      // Per-resident period-overlap candidate set (all non-void invoices for this resident)
      const residentInvoices = profile.resident_id ? residentIdToInvoices.get(profile.resident_id) || [] : [];

      const invoiceRows = profileInvoices.map((inv: any) => {
        // Prefix analysis: use this invoice's own facility (not the profile's)
        // because invoices can outlive a resident's assignment changes.
        const invFac: any = inv.facility_id ? facilityById.get(inv.facility_id) : null;
        const invFacilityLlcCode: string | null = invFac?.llc_id || null;
        const invExpectedPrefix = expectedLlcPrefix(invFacilityLlcCode);
        const invActualPrefix = extractActualPrefix(inv.number);
        const prefixMismatch = !!(invExpectedPrefix && invActualPrefix && invExpectedPrefix !== invActualPrefix);

        // Net terms
        const netActual = daysBetween(inv.date, inv.due_date);
        const netExpected = alias?.payment_terms_days ?? null;
        const netMismatch = netActual !== null && netExpected !== null && netActual !== netExpected;

        // QB sync — primary signal is qb_invoice_id (set during QB sync or migration).
        const qbInvoiceId = inv.qb_invoice_id ?? null;
        const syncedToQb = !!qbInvoiceId;

        // Number collision — check global index
        const sameNumber = inv.number ? (numberToInvoices.get(inv.number) || []) : [];
        const numberCollides = sameNumber.length >= 2;

        // Duplicate period vs other non-void invoices for the SAME resident
        // (excluding this invoice itself)
        const overlapping = residentInvoices.filter(
          (other: any) =>
            other.id !== inv.id &&
            other.status !== 'void' &&
            periodsOverlap(inv.period_start, inv.period_end, other.period_start, other.period_end)
        );
        const duplicatePeriod = overlapping.length > 0;

        // Status flags
        const statusPaid = inv.status === 'paid' || (typeof inv.balance === 'number' && inv.balance === 0 && (inv.amount_paid || 0) > 0);
        const sentStatuses = new Set(['sent', 'manual_delivered', 'portal_uploaded']);
        const statusSent = sentStatuses.has(inv.delivery_status);
        const statusSyncedQb = syncedToQb;

        const flags: string[] = [];
        if (prefixMismatch) flags.push('PREFIX_COLLAPSED');
        // PREFIX_OK_BUT_FROM_BUGGED_RANGE: actual prefix matches expected, but
        // a different invoice in the DB (different LLC) uses the SAME prefix.
        // That signals the collapse-bug range is in play even though this
        // particular invoice's prefix string happens to be unique-looking.
        if (
          !prefixMismatch &&
          invActualPrefix &&
          (prefixToLlcCodes.get(invActualPrefix)?.size ?? 0) >= 2
        ) {
          flags.push('PREFIX_OK_BUT_FROM_BUGGED_RANGE');
        }
        if (netMismatch) flags.push('WRONG_NET_TERMS');
        if (numberCollides) flags.push('NUMBER_COLLIDES_GLOBALLY');
        if (duplicatePeriod) flags.push('DUPLICATE_PERIOD_SAME_RESIDENT');
        if (statusPaid) flags.push('STATUS_PAID');
        if (statusSent) flags.push('STATUS_SENT');
        if (statusSyncedQb) flags.push('STATUS_SYNCED_QB');

        const isBroken =
          flags.includes('PREFIX_COLLAPSED') ||
          flags.includes('NUMBER_COLLIDES_GLOBALLY') ||
          flags.includes('DUPLICATE_PERIOD_SAME_RESIDENT') ||
          flags.includes('WRONG_NET_TERMS');
        const isStatusBlocking = flags.includes('STATUS_PAID') || flags.includes('STATUS_SYNCED_QB');
        const isStatusReview = flags.includes('STATUS_SENT');

        if (!isStatusBlocking && !isStatusReview && inv.status !== 'void') {
          flags.push('SAFE_TO_VOID');
        }

        // Per-invoice voidability classification
        let voidability: 'safe' | 'review' | 'do_not_void' | 'no_action_needed';
        if (isStatusBlocking) {
          voidability = 'do_not_void';
        } else if (isStatusReview) {
          voidability = 'review';
        } else if (isBroken) {
          voidability = 'safe';
        } else {
          voidability = 'no_action_needed';
        }

        return {
          id: inv.id,
          number: inv.number,
          period_start: inv.period_start,
          period_end: inv.period_end,
          total: inv.total,
          status: inv.status,
          delivery_status: inv.delivery_status,
          date: inv.date,
          due_date: inv.due_date,
          invoice_type: inv.invoice_type,
          actual_prefix: invActualPrefix,
          expected_prefix: invExpectedPrefix,
          prefix_mismatch: prefixMismatch,
          net_days_actual: netActual,
          net_days_expected: netExpected,
          net_terms_mismatch: netMismatch,
          synced_to_qb: syncedToQb,
          qb_invoice_id: qbInvoiceId,
          flag_categories: flags,
          voidability,
          overlapping_invoice_ids: overlapping.map((o: any) => o.id),
        };
      });

      // Tally per-resident voidability counts
      const residentKey = profile.resident_id || '(no_resident)';
      if (!byResident[residentKey]) {
        byResident[residentKey] = { resident_name: residentName, safe: 0, review: 0, do_not_void: 0 };
      }
      for (const r of invoiceRows) {
        if (r.voidability === 'safe') { totalSafe++; byResident[residentKey].safe++; }
        else if (r.voidability === 'review') { totalReview++; byResident[residentKey].review++; }
        else if (r.voidability === 'do_not_void') { totalDoNotVoid++; byResident[residentKey].do_not_void++; }
      }

      profileRows.push({
        resident_name: residentName,
        resident_id: profile.resident_id,
        profile_id: profile.id,
        created_date: profile.created_date,
        profile_status: profile.status,
        billing_start_date: profile.start_date || null,
        move_in_date: resident?.move_in_date || null,
        end_date: profile.end_date || null,
        activation_mode: profile.activation_mode || null,
        payer_alias_id: profile.payer_alias_id,
        payer_alias_name: alias?.alias || null,
        payer_alias_canonical: alias?.canonical || null,
        alias_payment_terms_days: alias?.payment_terms_days ?? null,
        facility_name: facility?.name || null,
        facility_id: facility?.id || null,
        facility_llc_code: facilityLlcCode,
        facility_resolved_llc_name: resolvedLlcName,
        expected_invoice_prefix: expectedPrefix || null,
        invoice_count_non_void: invoiceRows.length,
        invoices: invoiceRows,
      });
    }

    // ── Global anomalies ────────────────────────────────────────────────
    const duplicateInvoiceNumbers: any[] = [];
    for (const [number, list] of numberToInvoices.entries()) {
      if (list.length >= 2) {
        const residentSet = new Set<string>();
        const llcSet = new Set<string>();
        for (const inv of list) {
          const r: any = inv.resident_id ? residentById.get(inv.resident_id) : null;
          if (r) {
            const n = `${r.first_name || ''} ${r.last_name || ''}`.trim() || r.id;
            residentSet.add(n);
          } else if (inv.resident_id) {
            residentSet.add(inv.resident_id);
          }
          const fac: any = inv.facility_id ? facilityById.get(inv.facility_id) : null;
          if (fac?.llc_id) llcSet.add(fac.llc_id);
        }
        duplicateInvoiceNumbers.push({
          number,
          occurrences: list.length,
          residents: Array.from(residentSet),
          llc_codes_involved: Array.from(llcSet),
        });
      }
    }

    const prefixCollapseEvidence: any[] = [];
    for (const [prefix, llcSet] of prefixToLlcCodes.entries()) {
      if (llcSet.size >= 2) {
        prefixCollapseEvidence.push({
          collapsed_prefix: prefix,
          true_llc_codes: Array.from(llcSet),
          invoice_count: prefixToInvoiceCount.get(prefix) || 0,
        });
      }
    }

    return Response.json({
      audit_at: new Date().toISOString(),
      summary: {
        total_billing_profiles: profiles.length,
        total_invoices_non_void: nonVoid.length,
        total_invoices_void: invoicesAll.length - nonVoid.length,
        total_facilities: facilities.length,
        total_llcs: llcs.length,
      },
      global_anomalies: {
        duplicate_invoice_numbers: duplicateInvoiceNumbers,
        prefix_collapse_evidence: prefixCollapseEvidence,
      },
      profiles: profileRows,
      voiding_recommendation: {
        safe_to_void_count: totalSafe,
        requires_review_count: totalReview,
        do_not_void_count: totalDoNotVoid,
        by_resident: byResident,
      },
      note: 'READ-ONLY audit. No records were modified, created, or invoked. No data writes of any kind.',
    });
  } catch (error: any) {
    console.error('[auditAllResidentBillingInvoices] FATAL:', error?.message);
    return Response.json({ error: error?.message || 'Unknown error' }, { status: 500 });
  }
});
