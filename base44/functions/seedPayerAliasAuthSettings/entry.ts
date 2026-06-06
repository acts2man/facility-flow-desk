import { createClientFromRequest } from 'npm:@base44/sdk@0.8.25';

// One-time seeder: sets authorization_required, auto_renewal_required, renewal_period_months
// on existing PayerAlias records based on canonical name.
Deno.serve(async (req) => {
  const base44 = createClientFromRequest(req);
  const user = await base44.auth.me().catch(() => null);
  if (!user || user.role !== 'admin') {
    return Response.json({ error: 'Forbidden' }, { status: 403 });
  }

  const aliases = await base44.asServiceRole.entities.PayerAlias.list();

  const AUTH_CONFIG = {
    mastercare_recuperative:  { authorization_required: true,  auto_renewal_required: false, renewal_period_months: 12 },
    mastercare_long_term:     { authorization_required: true,  auto_renewal_required: false, renewal_period_months: 12 },
    kaiser:                   { authorization_required: true,  auto_renewal_required: true,  renewal_period_months: 1  },
    sutter:                   { authorization_required: true,  auto_renewal_required: true,  renewal_period_months: 1  },
    private_pay:              { authorization_required: false, auto_renewal_required: false, renewal_period_months: null },
    alta:                     { authorization_required: false, auto_renewal_required: false, renewal_period_months: null },
    asc:                      { authorization_required: false, auto_renewal_required: false, renewal_period_months: null },
    calaim:                   { authorization_required: false, auto_renewal_required: false, renewal_period_months: null },
    ils:                      { authorization_required: false, auto_renewal_required: false, renewal_period_months: null },
    charity_subsidy:          { authorization_required: false, auto_renewal_required: false, renewal_period_months: null },
  };

  const results = [];
  for (const alias of aliases) {
    const canonical = alias.canonical?.toLowerCase() || '';
    // Match by substring for flexibility (e.g. "private_pay_residents_portion" matches "private_pay")
    const matchKey = Object.keys(AUTH_CONFIG).find(k => canonical.includes(k));
    if (!matchKey) continue;

    const config = AUTH_CONFIG[matchKey];
    await base44.asServiceRole.entities.PayerAlias.update(alias.id, config);
    results.push({ alias: alias.alias, canonical, ...config });
  }

  return Response.json({ success: true, updated: results.length, results });
});