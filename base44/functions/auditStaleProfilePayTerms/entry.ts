/**
 * auditStaleProfilePayTerms
 *
 * READ-ONLY admin diagnostic. Identifies BillingProfile records whose
 * stored `pay_terms` value no longer matches the linked PayerAlias's
 * `payment_terms_days`.
 *
 * Context: PRs #98 and #99 fixed all invoice-creation code paths to read
 * `alias.payment_terms_days` as the source of truth at write time, so
 * net-terms drift no longer makes it onto new invoices. But existing
 * profile records may still carry stale `pay_terms` values from before
 * the fix (set by ActivationWizard, BillingProfileSection UI edits,
 * ChangePayerDialog, transfer workflow, etc.). The stored value is
 * cosmetic going forward, but operators may want to backfill it for
 * consistency and future debugging.
 *
 * This audit lists which profiles need backfill and proposes per-profile
 * target values. No writes are performed.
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

// Standard terms enum (matches BillingProfile.pay_terms schema and
// calcDueDate's termDays map across all invoice-creation functions).
const TERMS_MAP_DAYS_TO_STRING: Record<number, string> = {
  0: 'due_on_receipt',
  10: 'net_10',
  15: 'net_15',
  30: 'net_30',
  45: 'net_45',
  60: 'net_60',
  90: 'net_90',
};
const TERMS_MAP_STRING_TO_DAYS: Record<string, number> = {
  due_on_receipt: 0,
  net_10: 10,
  net_15: 15,
  net_30: 30,
  net_45: 45,
  net_60: 60,
  net_90: 90,
};

function termsStringFromDays(days: number | null | undefined): string | null {
  if (days === null || days === undefined) return null;
  return TERMS_MAP_DAYS_TO_STRING[days] ?? null;
}

function termsDaysFromString(s: string | null | undefined): number | null {
  if (!s) return null;
  return TERMS_MAP_STRING_TO_DAYS[s] ?? null;
}

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me();
    if (!user) return Response.json({ error: 'Unauthorized' }, { status: 401 });
    if (user?.role !== 'admin') {
      return Response.json({ error: 'Forbidden: Admin access required' }, { status: 403 });
    }

    // ── Bulk load ────────────────────────────────────────────────────────
    const [allProfiles, allAliases, allResidents] = await Promise.all([
      base44.asServiceRole.entities.BillingProfile.list(),
      base44.asServiceRole.entities.PayerAlias.list(),
      base44.asServiceRole.entities.Resident.list(),
    ]);

    const profiles = allProfiles || [];
    const aliasById = new Map((allAliases || []).map((a: any) => [a.id, a]));
    const residentById = new Map((allResidents || []).map((r: any) => [r.id, r]));

    // ── Per-profile classification ──────────────────────────────────────
    let matching = 0;
    let stale = 0;
    let missing = 0;
    let unresolvableAlias = 0;

    const staleProfiles: any[] = [];
    const driftByAlias: Record<string, any> = {};

    for (const profile of profiles as any[]) {
      const alias: any = profile.payer_alias_id ? aliasById.get(profile.payer_alias_id) : null;

      // Bucket: alias not resolvable (can't audit drift without source-of-truth value)
      if (!alias) {
        unresolvableAlias++;
        continue;
      }

      const aliasDays: number | null = (typeof alias.payment_terms_days === 'number')
        ? alias.payment_terms_days
        : null;
      const expectedString = termsStringFromDays(aliasDays);

      const profileTerms: string | null = profile.pay_terms ?? null;
      const profileDays = termsDaysFromString(profileTerms);

      // Bucket: profile.pay_terms not set at all
      if (profileTerms === null || profileTerms === undefined) {
        missing++;
        // Still record as "needs backfill" if alias has a defined value.
        if (aliasDays !== null) {
          const resident: any = profile.resident_id ? residentById.get(profile.resident_id) : null;
          const residentName = resident
            ? `${resident.first_name || ''} ${resident.last_name || ''}`.trim() || '(unnamed)'
            : '(resident missing)';
          staleProfiles.push({
            profile_id: profile.id,
            resident_name: residentName,
            resident_id: profile.resident_id,
            payer_alias_name: alias.alias || null,
            payer_alias_canonical: alias.canonical || null,
            alias_payment_terms_days: aliasDays,
            profile_pay_terms: null,
            profile_pay_terms_as_days: null,
            drift_days: aliasDays, // (alias - null) is conceptually the full alias value
            profile_status: profile.status,
            created_date: profile.created_date,
            last_updated_date: profile.updated_date || profile.last_edited_at || null,
            classification: 'missing_pay_terms',
          });
          // Tally under the alias bucket
          const key = alias.canonical || alias.alias || alias.id;
          if (!driftByAlias[key]) {
            driftByAlias[key] = {
              alias_payment_terms_days: aliasDays,
              expected_pay_terms_string: expectedString,
              stale_profile_count: 0,
              sample_stale_values: {},
            };
          }
          driftByAlias[key].stale_profile_count++;
          driftByAlias[key].sample_stale_values['(missing)'] =
            (driftByAlias[key].sample_stale_values['(missing)'] || 0) + 1;
        }
        continue;
      }

      // Drift check
      if (aliasDays === null) {
        // Alias has no payment_terms_days set. Cannot determine drift.
        // We don't tally this as stale — flag in summary's
        // unresolvable bucket implicitly handled by aliasDays===null.
        // For visibility, still treat as resolved-but-no-alias-terms.
        matching++; // Cannot prove drift; default to matching to avoid false positives.
        continue;
      }

      if (profileDays === aliasDays) {
        matching++;
        continue;
      }

      // Stale: profile.pay_terms decodes to a different days value than the alias.
      stale++;
      const resident: any = profile.resident_id ? residentById.get(profile.resident_id) : null;
      const residentName = resident
        ? `${resident.first_name || ''} ${resident.last_name || ''}`.trim() || '(unnamed)'
        : '(resident missing)';

      staleProfiles.push({
        profile_id: profile.id,
        resident_name: residentName,
        resident_id: profile.resident_id,
        payer_alias_name: alias.alias || null,
        payer_alias_canonical: alias.canonical || null,
        alias_payment_terms_days: aliasDays,
        profile_pay_terms: profileTerms,
        profile_pay_terms_as_days: profileDays,
        // drift_days = alias - profile (positive means profile undercounts vs alias)
        drift_days: profileDays === null ? aliasDays : aliasDays - profileDays,
        profile_status: profile.status,
        created_date: profile.created_date,
        last_updated_date: profile.updated_date || profile.last_edited_at || null,
        classification: 'stale_pay_terms',
      });

      // Tally drift_by_alias
      const key = alias.canonical || alias.alias || alias.id;
      if (!driftByAlias[key]) {
        driftByAlias[key] = {
          alias_payment_terms_days: aliasDays,
          expected_pay_terms_string: expectedString,
          stale_profile_count: 0,
          sample_stale_values: {},
        };
      }
      driftByAlias[key].stale_profile_count++;
      driftByAlias[key].sample_stale_values[profileTerms] =
        (driftByAlias[key].sample_stale_values[profileTerms] || 0) + 1;
    }

    // ── Proposed backfill plan ──────────────────────────────────────────
    const proposedBackfillPlan: Record<string, any> = {};
    for (const sp of staleProfiles) {
      const correctDays = sp.alias_payment_terms_days;
      const correctString = termsStringFromDays(correctDays);
      proposedBackfillPlan[sp.profile_id] = {
        current: sp.profile_pay_terms,
        correct_days: correctDays,
        correct_as_string: correctString,
        resident_name: sp.resident_name,
      };
    }

    return Response.json({
      audit_at: new Date().toISOString(),
      summary: {
        total_billing_profiles: profiles.length,
        profiles_with_stale_pay_terms: stale,
        profiles_with_matching_pay_terms: matching,
        profiles_missing_pay_terms: missing,
        profiles_with_unresolvable_alias: unresolvableAlias,
      },
      drift_by_alias: driftByAlias,
      stale_profiles: staleProfiles,
      proposed_backfill_plan: proposedBackfillPlan,
      note: 'READ-ONLY audit. No records were modified or created. No functions were invoked. The proposed_backfill_plan is informational only — an operator-approved backfill function would apply the values.',
    });
  } catch (error: any) {
    console.error('[auditStaleProfilePayTerms] FATAL:', error?.message);
    return Response.json({ error: error?.message || 'Unknown error' }, { status: 500 });
  }
});
