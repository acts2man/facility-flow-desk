/**
 * verifyPayerAliasConfig
 *
 * One-time admin-gated read-only audit. Compares every active PayerAlias
 * to a target spec and returns a structured JSON divergence report.
 * DOES NOT MODIFY any record.
 *
 * Invoke once via the admin functions page. Output is the JSON report.
 */
import { createClientFromRequest } from 'npm:@base44/sdk@0.8.25';

// Target spec keyed by canonical. Field values use the schema enums in
// base44/entities/PayerAlias.jsonc, NOT the human-readable UI labels.
//
// Adjustments from the spec sheet (per task instructions to match schema):
//   - calaim.billing_calculation_method: "prorated_by_days" → "prorate_by_days"
//     (schema enum spelling has no "d")
//   - mastercare_long_term.split_15_50_rule → field name is split_15_50_logic
//     in the schema; compared against split_15_50_logic.
//
// Surfaced in schema_warnings (NOT silently adjusted):
//   - mastercare_long_term.pause_logic_type: "long_term_rules" — the schema
//     enum is ["recuperative_rules","none","hospitalization_only","manual_override"]
//     and does NOT include "long_term_rules". Kept verbatim so any actual stored
//     value will surface as a divergence.
const TARGET_SPEC: Record<string, Record<string, unknown>> = {
  mastercare_recuperative: {
    billing_type: 'usage_based',
    proration_allowed: true,
    move_in_proration_allowed: true,
    move_out_proration_allowed: false,
    pause_logic_type: 'recuperative_rules',
    hold_adjustment_type: 'recuperative_rules',
    invoice_schedule: '15th_and_last',
    billing_period_direction: 'reverse',
    billing_calculation_method: 'daily_rate_by_days',
    prepaid: false,
    payment_terms_days: 45,
    automation_enabled: true,
    manual_only: false,
    requires_secondary_profile: false,
  },
  mastercare_long_term: {
    billing_type: 'usage_based',
    proration_allowed: true,
    move_in_proration_allowed: true,
    move_out_proration_allowed: false,
    pause_logic_type: 'long_term_rules', // not in schema enum — surfaced in schema_warnings
    hold_adjustment_type: 'long_term_rules',
    invoice_schedule: 'last_day_of_month',
    billing_period_direction: 'reverse',
    billing_calculation_method: 'split_15_50_rule',
    prepaid: false,
    payment_terms_days: 45,
    automation_enabled: true,
    manual_only: false,
    requires_secondary_profile: true,
    split_15_50_logic: true,
  },
  private_pay_full_private_pay: {
    billing_type: 'calendar_based',
    proration_allowed: false,
    move_in_proration_allowed: true,
    move_out_proration_allowed: false,
    pause_logic_type: 'none',
    hold_adjustment_type: 'none',
    invoice_schedule: '20th_of_month',
    billing_period_direction: 'forward',
    billing_calculation_method: 'full_month_flat',
    prepaid: true,
    payment_terms_days: 15,
    automation_enabled: true,
    manual_only: false,
    requires_secondary_profile: false,
  },
  private_pay: {
    billing_type: 'calendar_based',
    proration_allowed: false,
    move_in_proration_allowed: true,
    move_out_proration_allowed: false,
    pause_logic_type: 'none',
    hold_adjustment_type: 'none',
    invoice_schedule: '20th_of_month',
    billing_period_direction: 'forward',
    billing_calculation_method: 'full_month_flat',
    prepaid: true,
    payment_terms_days: 15,
    automation_enabled: true,
    manual_only: false,
    requires_secondary_profile: false,
  },
  asc: {
    billing_type: 'calendar_based',
    proration_allowed: false,
    move_in_proration_allowed: true,
    move_out_proration_allowed: true,
    pause_logic_type: 'none',
    hold_adjustment_type: 'none',
    invoice_schedule: '20th_of_month',
    billing_period_direction: 'forward',
    billing_calculation_method: 'full_month_flat',
    prepaid: true,
    payment_terms_days: 30,
    automation_enabled: true,
    manual_only: false,
    alert_bookkeeping_on_generation: true,
    requires_secondary_profile: true,
  },
  ils: {
    billing_type: 'calendar_based',
    proration_allowed: false,
    move_in_proration_allowed: true,
    move_out_proration_allowed: true,
    pause_logic_type: 'none',
    hold_adjustment_type: 'none',
    invoice_schedule: '15th_of_month',
    billing_period_direction: 'forward',
    billing_calculation_method: 'full_month_flat',
    prepaid: true,
    payment_terms_days: 30,
    automation_enabled: true,
    manual_only: false,
    alert_bookkeeping_on_generation: true,
    requires_manual_portal_upload: true,
    requires_secondary_profile: true,
  },
  kaiser: {
    billing_type: 'usage_based',
    proration_allowed: false,
    move_in_proration_allowed: true,
    move_out_proration_allowed: true,
    pause_logic_type: 'recuperative_rules',
    hold_adjustment_type: 'recuperative_rules',
    invoice_schedule: 'manual',
    billing_period_direction: 'reverse',
    billing_calculation_method: 'manual',
    prepaid: false,
    payment_terms_days: 30,
    automation_enabled: true,
    manual_only: false,
    alert_bookkeeping_on_generation: true,
    requires_manual_portal_upload: true,
  },
  sutter: {
    billing_type: 'usage_based',
    proration_allowed: false,
    move_in_proration_allowed: true,
    move_out_proration_allowed: false,
    pause_logic_type: 'none',
    hold_adjustment_type: 'none',
    invoice_schedule: 'manual',
    billing_period_direction: 'forward',
    billing_calculation_method: 'manual',
    prepaid: false,
    payment_terms_days: 30,
    automation_enabled: true,
    manual_only: false,
    alert_bookkeeping_on_generation: true,
  },
  calaim: {
    billing_type: 'usage_based',
    proration_allowed: true,
    move_in_proration_allowed: true,
    move_out_proration_allowed: true,
    pause_logic_type: 'none',
    hold_adjustment_type: 'none',
    invoice_schedule: 'manual',
    billing_period_direction: 'forward',
    billing_calculation_method: 'prorate_by_days', // schema spelling (spec said "prorated_by_days")
    prepaid: false,
    payment_terms_days: 30,
    automation_enabled: true,
    manual_only: false,
    alert_bookkeeping_on_generation: true,
    requires_manual_portal_upload: true,
    requires_secondary_profile: true,
  },
  alta: {
    billing_type: 'calendar_based',
    proration_allowed: false,
    move_in_proration_allowed: true,
    move_out_proration_allowed: true,
    pause_logic_type: 'none',
    hold_adjustment_type: 'none',
    invoice_schedule: '1st_of_month',
    billing_period_direction: 'forward',
    billing_calculation_method: 'full_month_flat',
    prepaid: true,
    payment_terms_days: 30,
    automation_enabled: true,
    manual_only: false,
    alert_bookkeeping_on_generation: true,
    requires_manual_portal_upload: true,
    requires_secondary_profile: true,
  },
  charity_subsidy: {
    billing_type: 'calendar_based',
    proration_allowed: false,
    move_in_proration_allowed: true,
    move_out_proration_allowed: false,
    pause_logic_type: 'none',
    hold_adjustment_type: 'none',
    invoice_schedule: 'manual',
    billing_period_direction: 'forward',
    billing_calculation_method: 'manual',
    prepaid: false,
    default_rate: 0,
    rate_locked: true,
    payment_terms_days: 30,
    automation_enabled: false,
    manual_only: false,
  },
};

// Schema warnings — spec values that aren't in the PayerAlias.jsonc enum,
// reported for transparency. Not treated as divergences themselves.
const SCHEMA_WARNINGS = [
  {
    field: 'pause_logic_type',
    note: 'PayerAlias schema enum is ["recuperative_rules","none","hospitalization_only","manual_override"]. The spec uses "long_term_rules" for mastercare_long_term, which is NOT in the schema enum. Base44 may have rejected the write or stored a different value — examine actual closely.',
  },
  {
    field: 'billing_calculation_method',
    note: 'Spec said "prorated_by_days" for calaim; schema enum is "prorate_by_days" (no "d"). Adjusted expected to schema spelling.',
  },
  {
    field: 'split_15_50_logic',
    note: 'Spec used field name "split_15_50_rule" for mastercare_long_term; PayerAlias schema field is "split_15_50_logic" (boolean). Compared against split_15_50_logic.',
  },
];

// Strict equality. null/undefined are NOT equivalent to false per task instructions.
function compareValue(expected: unknown, actual: unknown): boolean {
  return actual === expected;
}

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);

    // Admin gate — strict. Refuse if auth.me() throws or role is not admin.
    let isAdmin = false;
    try {
      const user = await base44.auth.me();
      isAdmin = user?.role === 'admin';
    } catch {
      isAdmin = false;
    }
    if (!isAdmin) {
      return Response.json({ error: 'Forbidden — admin access required' }, { status: 403 });
    }

    // Read-only fetch of all PayerAlias rows. Filter to active.
    const allAliases = await base44.asServiceRole.entities.PayerAlias.list();
    const activeAliases = (allAliases || []).filter((a: any) => a.active !== false);

    const expectedCanonicals = Object.keys(TARGET_SPEC);
    const liveByCanonical: Record<string, any> = {};
    for (const a of activeAliases) {
      if (a.canonical) liveByCanonical[a.canonical] = a;
    }

    const byAlias: Record<string, any> = {};
    let aliasesMatching = 0;
    let aliasesWithDivergences = 0;
    const missingAliases: string[] = [];

    for (const canonical of expectedCanonicals) {
      const live = liveByCanonical[canonical];
      const spec = TARGET_SPEC[canonical];

      if (!live) {
        missingAliases.push(canonical);
        byAlias[canonical] = {
          canonical,
          alias: null,
          id: null,
          status: 'missing',
          matches: [],
          divergences: Object.keys(spec).map(field => ({
            field,
            expected: spec[field],
            actual: null,
            note: 'Alias not found in DB (or active=false)',
          })),
        };
        aliasesWithDivergences++;
        continue;
      }

      const matches: string[] = [];
      const divergences: any[] = [];
      for (const [field, expected] of Object.entries(spec)) {
        const actual = live[field];
        if (compareValue(expected, actual)) {
          matches.push(field);
        } else {
          divergences.push({
            field,
            expected,
            actual: actual === undefined ? null : actual,
          });
        }
      }

      byAlias[canonical] = {
        canonical,
        alias: live.alias || null,
        id: live.id || null,
        status: divergences.length === 0 ? 'matches' : 'divergent',
        matches,
        divergences,
      };

      if (divergences.length === 0) aliasesMatching++;
      else aliasesWithDivergences++;
    }

    // Active aliases in DB whose canonical is not in the spec
    const unexpectedAliases = activeAliases
      .filter((a: any) => a.canonical && !TARGET_SPEC[a.canonical])
      .map((a: any) => ({
        id: a.id,
        canonical: a.canonical,
        alias: a.alias,
      }));

    return Response.json({
      run_at: new Date().toISOString(),
      summary: {
        total_aliases_checked: expectedCanonicals.length,
        live_active_aliases_count: activeAliases.length,
        aliases_matching_spec: aliasesMatching,
        aliases_with_divergences: aliasesWithDivergences,
        missing_aliases: missingAliases,
        unexpected_aliases: unexpectedAliases,
      },
      schema_warnings: SCHEMA_WARNINGS,
      by_alias: byAlias,
    });
  } catch (error) {
    console.error('[verifyPayerAliasConfig] ERROR:', (error as Error).message);
    return Response.json({ error: (error as Error).message }, { status: 500 });
  }
});
