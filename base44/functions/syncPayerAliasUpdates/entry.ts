/**
 * syncPayerAliasUpdates
 * Triggered by entity automation when a PayerAlias is updated.
 * Syncs pay_terms, rate_type, and recurring_frequency to all linked BillingProfiles.
 */
import { createClientFromRequest } from 'npm:@base44/sdk@0.8.23';

const TERMS_MAP = { 0: "due_on_receipt", 10: "net_10", 15: "net_15", 30: "net_30", 45: "net_45", 60: "net_60", 90: "net_90" };

function termsFromDays(days) {
  return TERMS_MAP[days] || "net_30";
}

function freqFromSchedule(schedule) {
  if (schedule === "15th_and_last") return "semi_monthly";
  return "monthly";
}

// Mirror of src/lib/payerCanonical.rateTypeForAlias — keep in sync.
// Only MC Recuperative is daily-rate. EVERY other payer (CalAIM, MC Long-Term,
// Kaiser, Sutter, ILS, Alta, Private Pay, Charity) is a flat MONTHLY rate.
// billing_type="usage_based" governs hold/absence adjustments, NOT rate
// granularity; never derive rate_type from it ("usage_based ⇒ daily" overbills).
function rateTypeForAlias(alias) {
  const c = (alias?.canonical || "").toLowerCase();
  return (c === "mastercare_recuperative") ? "daily" : "monthly";
}

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const payload = await req.json();

    const alias = payload?.data;
    if (!alias?.id || !alias?.alias) {
      return Response.json({ skipped: true, reason: "No alias data in payload" });
    }

    // Find all billing profiles linked to this alias by payer_alias_id
    const byId = await base44.asServiceRole.entities.BillingProfile.filter({ payer_alias_id: alias.id });

    // Also find by payer_name match (for profiles not yet linked by ID)
    const aliasNameLower = alias.alias?.toLowerCase().trim();
    const allProfiles = await base44.asServiceRole.entities.BillingProfile.list();
    const byName = allProfiles.filter(p => {
      const name = p.payer_name?.toLowerCase().trim();
      return name === aliasNameLower || (alias.canonical && name?.includes(alias.canonical));
    });

    // Merge, deduplicate
    const seen = new Set();
    const profiles = [...byId, ...byName].filter(p => {
      if (seen.has(p.id)) return false;
      seen.add(p.id);
      return true;
    });

    if (profiles.length === 0) {
      return Response.json({ synced: 0, message: "No matching billing profiles found" });
    }

    const newTerms = alias.payment_terms_days ? termsFromDays(alias.payment_terms_days) : null;
    const newRateType = rateTypeForAlias(alias);
    const newFreq = freqFromSchedule(alias.invoice_schedule);

    let synced = 0;
    for (const profile of profiles) {
      const updates = { payer_alias_id: alias.id };
      if (newTerms) updates.pay_terms = newTerms;
      if (alias.billing_type) updates.rate_type = newRateType;
      // Always sync recurring_frequency from alias (not just when recurring is enabled)
      if (alias.invoice_schedule) updates.recurring_frequency = newFreq;

      await base44.asServiceRole.entities.BillingProfile.update(profile.id, updates);
      synced++;
    }

    return Response.json({ synced, aliasId: alias.id, aliasName: alias.alias });
  } catch (error) {
    return Response.json({ error: error.message }, { status: 500 });
  }
});