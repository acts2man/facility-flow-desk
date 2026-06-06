import { createClientFromRequest } from 'npm:@base44/sdk@0.8.25';

/**
 * READ-ONLY audit. Flags BillingProfiles whose schedule fields drift from
 * their linked PayerAlias defaults — i.e. the candidate "Bug 1 victims"
 * created by the pre-fix Change Payer flow that copied schedule fields off
 * the previous (now-inactive) profile instead of deriving them from the
 * new alias.
 *
 * Detects mismatches between BillingProfile and its linked PayerAlias on:
 *   - pay_terms (vs alias.payment_terms_days)
 *   - recurring_frequency (vs alias.invoice_schedule)
 *   - billing_type (vs alias.canonical)
 *   - rate_type (vs alias.rate_type / billing_type)
 *   - late_fee_enabled / late_fee_amount / grace_period_days set on a
 *     non-recuperative alias (Recuperative-specific config bleeding in)
 *   - recoup_override=true on a non-recuperative alias
 *
 * Also verifies that PayerAliases that should require a secondary profile
 * (mastercare_long_term, ils, kaiser, asc, alta) have
 * `requires_secondary_profile === true` seeded.
 *
 * Does NOT modify any record. Returns a list for manual review.
 */

const REQUIRES_SECONDARY_CANONICALS = ['mastercare_long_term', 'ils', 'asc', 'alta', 'kaiser'];

function termsFromDays(days: any) {
  const map: Record<number, string> = {
    0: 'due_on_receipt', 10: 'net_10', 15: 'net_15',
    30: 'net_30', 45: 'net_45', 60: 'net_60', 90: 'net_90',
  };
  return map[Number(days)] || 'net_30';
}

function freqFromSchedule(schedule: any) {
  if (schedule === '15th_and_last') return 'semi_monthly';
  if (
    schedule === 'last_day_of_month' ||
    schedule === '1st_of_month' ||
    schedule === '20th_of_month' ||
    schedule === '15th_of_month'
  ) return 'monthly';
  return 'monthly';
}

const CANONICAL_TO_BILLING_TYPE: Record<string, string> = {
  mastercare_recuperative: 'recuperative',
  mastercare_long_term: 'long_term',
  asc: 'long_term',
  alta: 'long_term',
  calaim: 'long_term',
  ils: 'long_term',
  kaiser: 'other',
  sutter: 'other',
  private_pay_full_private_pay: 'private_pay',
  private_pay: 'private_pay',
  charity_subsidy: 'supplemental',
};

function expectedRateType(alias: any) {
  if (alias?.rate_type) {
    return alias.rate_type === 'flat_period' ? 'monthly' : alias.rate_type;
  }
  return alias?.billing_type === 'usage_based' ? 'daily' : 'monthly';
}

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);

    const [billingProfiles, payerAliases] = await Promise.all([
      base44.asServiceRole.entities.BillingProfile.list(),
      base44.asServiceRole.entities.PayerAlias.list(),
    ]);

    const aliasMap = new Map((payerAliases || []).map((a: any) => [a.id, a]));

    const driftRows: any[] = [];

    for (const p of (billingProfiles || []) as any[]) {
      if (!p.payer_alias_id) continue; // unmapped — skip; covered by other audit
      const alias: any = aliasMap.get(p.payer_alias_id);
      if (!alias) continue; // covered by auditPayerAliasMapping

      const expPayTerms = termsFromDays(alias.payment_terms_days);
      const expFreq = freqFromSchedule(alias.invoice_schedule);
      const expBillingType = CANONICAL_TO_BILLING_TYPE[alias.canonical];
      const expRateType = expectedRateType(alias);

      const drift: Record<string, any> = {};

      if (p.pay_terms && p.pay_terms !== expPayTerms) {
        drift.pay_terms = { actual: p.pay_terms, expected: expPayTerms };
      }
      if (p.recurring_frequency && p.recurring_frequency !== expFreq) {
        drift.recurring_frequency = { actual: p.recurring_frequency, expected: expFreq };
      }
      if (expBillingType && p.billing_type && p.billing_type !== expBillingType) {
        drift.billing_type = { actual: p.billing_type, expected: expBillingType };
      }
      if (p.rate_type && p.rate_type !== expRateType) {
        drift.rate_type = { actual: p.rate_type, expected: expRateType };
      }

      // Recuperative-specific config leaking onto a non-recuperative alias
      const isRecup = alias.canonical === 'mastercare_recuperative';
      if (!isRecup) {
        if (p.late_fee_enabled === true) {
          drift.late_fee_enabled = { actual: true, expected: 'false (non-recuperative)' };
        }
        if (p.late_fee_amount != null && Number(p.late_fee_amount) > 0) {
          drift.late_fee_amount = { actual: p.late_fee_amount, expected: 'unset (non-recuperative)' };
        }
        if (p.grace_period_days != null) {
          drift.grace_period_days = { actual: p.grace_period_days, expected: 'unset (non-recuperative)' };
        }
        if (p.recoup_override === true) {
          drift.recoup_override = { actual: true, expected: 'false (non-recuperative)' };
        }
      }

      if (Object.keys(drift).length > 0) {
        driftRows.push({
          profile_id: p.id,
          resident_id: p.resident_id,
          payer_alias_id: p.payer_alias_id,
          alias_canonical: alias.canonical,
          alias_name: alias.alias,
          payer_name: p.payer_name,
          status: p.status,
          start_date: p.start_date,
          end_date: p.end_date,
          recurring_enabled: p.recurring_enabled,
          next_invoice_date: p.next_invoice_date,
          drift,
        });
      }
    }

    // Verify requires_secondary_profile seeding
    const secondarySeedingIssues: any[] = [];
    for (const a of (payerAliases || []) as any[]) {
      if (REQUIRES_SECONDARY_CANONICALS.includes(a.canonical)) {
        if (a.requires_secondary_profile !== true) {
          secondarySeedingIssues.push({
            alias_id: a.id,
            alias: a.alias,
            canonical: a.canonical,
            requires_secondary_profile: a.requires_secondary_profile ?? null,
          });
        }
      }
    }

    // Group active vs inactive Bug 1 victims for triage
    const activeVictims = driftRows.filter(r => r.status === 'active');
    const inactiveVictims = driftRows.filter(r => r.status !== 'active');

    const summary = {
      totalProfilesScanned: billingProfiles?.length ?? 0,
      totalAliases: payerAliases?.length ?? 0,
      totalDriftRows: driftRows.length,
      activeDriftCount: activeVictims.length,
      inactiveDriftCount: inactiveVictims.length,
      secondarySeedingIssueCount: secondarySeedingIssues.length,
    };

    console.log('[auditBillingProfileScheduleDrift]', summary);

    return Response.json({
      summary,
      activeVictims,
      inactiveVictims,
      secondarySeedingIssues,
      note: 'READ-ONLY audit. No records modified. Review activeVictims first; inactiveVictims are historical and may be left alone unless they still drive reporting.',
    });
  } catch (error: any) {
    console.error('[auditBillingProfileScheduleDrift] Fatal:', error.message);
    return Response.json({ error: error.message }, { status: 500 });
  }
});
