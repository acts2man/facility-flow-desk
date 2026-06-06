import { createClientFromRequest } from 'npm:@base44/sdk@0.8.25';

/**
 * Audit script to identify PayerAlias → AccountingCustomer mapping issues.
 * 
 * Reports:
 * - BillingProfiles missing payer_alias_id
 * - PayerAliases without matching AccountingCustomer
 * - Duplicate or mismatched mappings
 */
Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);

    const [billingProfiles, payerAliases, customers] = await Promise.all([
      base44.asServiceRole.entities.BillingProfile.list(),
      base44.asServiceRole.entities.PayerAlias.list(),
      base44.asServiceRole.entities.AccountingCustomer.list(),
    ]);

    console.log(`\n[Audit] Loaded ${billingProfiles?.length ?? 0} profiles, ${payerAliases?.length ?? 0} aliases, ${customers?.length ?? 0} customers`);

    const issues = {
      profilesMissingAlias: [],
      aliasesWithoutCustomer: [],
      profilesWithInvalidAlias: [],
      missingCustomerForProfile: [],
      summary: {},
    };

    // ── Issue 1: BillingProfiles missing payer_alias_id ──────────────────────
    const missingAlias = (billingProfiles || []).filter(p => !p.payer_alias_id);
    issues.profilesMissingAlias = missingAlias.map(p => ({
      id: p.id,
      resident_id: p.resident_id,
      payer_name: p.payer_name,
      payer_type: p.payer_type,
      status: p.status,
    }));

    // ── Issue 2: PayerAliases without matching AccountingCustomer ────────────
    const aliasToCustomer = new Map();
    for (const customer of customers || []) {
      const key = customer.canonical_key?.toLowerCase();
      if (key) {
        if (aliasToCustomer.has(key)) {
          // Duplicate customer for same canonical key
          aliasToCustomer.get(key).push(customer.id);
        } else {
          aliasToCustomer.set(key, [customer.id]);
        }
      }
    }

    issues.aliasesWithoutCustomer = (payerAliases || [])
      .filter(a => {
        const key = a.canonical?.toLowerCase();
        if (!key) {
          console.warn(`[Audit] PayerAlias id=${a.id} alias="${a.alias}" has no canonical key`);
          return true;
        }
        const customerIds = aliasToCustomer.get(key);
        if (!customerIds) {
          console.warn(`[Audit] PayerAlias id=${a.id} alias="${a.alias}" canonical="${a.canonical}" has no matching AccountingCustomer`);
          return true;
        }
        if (customerIds.length > 1) {
          console.warn(`[Audit] PayerAlias id=${a.id} canonical="${a.canonical}" maps to ${customerIds.length} customers (ambiguous)`);
        }
        return false;
      })
      .map(a => ({
        id: a.id,
        alias: a.alias,
        canonical: a.canonical,
        active: a.active,
      }));

    // ── Issue 3: BillingProfiles with invalid payer_alias_id ─────────────────
    const aliasMap = new Map(payerAliases?.map(a => [a.id, a]) || []);
    issues.profilesWithInvalidAlias = (billingProfiles || [])
      .filter(p => p.payer_alias_id && !aliasMap.has(p.payer_alias_id))
      .map(p => ({
        id: p.id,
        resident_id: p.resident_id,
        payer_name: p.payer_name,
        payer_alias_id: p.payer_alias_id,
        status: p.status,
      }));

    // ── Issue 4: Profiles with valid alias but no customer ────────────────────
    issues.missingCustomerForProfile = (billingProfiles || [])
      .filter(p => p.payer_alias_id && aliasMap.has(p.payer_alias_id))
      .filter(p => {
        const alias = aliasMap.get(p.payer_alias_id);
        const key = alias?.canonical?.toLowerCase();
        return !key || !aliasToCustomer.has(key);
      })
      .map(p => {
        const alias = aliasMap.get(p.payer_alias_id);
        return {
          id: p.id,
          resident_id: p.resident_id,
          payer_name: p.payer_name,
          payer_alias_id: p.payer_alias_id,
          alias_id: alias?.id,
          alias_canonical: alias?.canonical,
          status: p.status,
        };
      });

    // ── Summary ──────────────────────────────────────────────────────────────
    issues.summary = {
      totalProfiles: billingProfiles?.length ?? 0,
      totalAliases: payerAliases?.length ?? 0,
      totalCustomers: customers?.length ?? 0,
      profilesMissingAliasCount: issues.profilesMissingAlias.length,
      aliasesWithoutCustomerCount: issues.aliasesWithoutCustomer.length,
      profilesWithInvalidAliasCount: issues.profilesWithInvalidAlias.length,
      missingCustomerForProfileCount: issues.missingCustomerForProfile.length,
      totalIssues: 
        issues.profilesMissingAlias.length + 
        issues.aliasesWithoutCustomer.length + 
        issues.profilesWithInvalidAlias.length + 
        issues.missingCustomerForProfile.length,
    };

    console.log(`\n[Audit Summary]`);
    console.log(`  Profiles missing alias: ${issues.summary.profilesMissingAliasCount}`);
    console.log(`  Aliases without customer: ${issues.summary.aliasesWithoutCustomerCount}`);
    console.log(`  Profiles with invalid alias ID: ${issues.summary.profilesWithInvalidAliasCount}`);
    console.log(`  Profiles missing customer for valid alias: ${issues.summary.missingCustomerForProfileCount}`);
    console.log(`  TOTAL ISSUES: ${issues.summary.totalIssues}`);

    return Response.json(issues);

  } catch (error) {
    console.error(`[Audit] Fatal error: ${error.message}`);
    return Response.json({ error: error.message }, { status: 500 });
  }
});