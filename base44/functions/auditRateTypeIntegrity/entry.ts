import { createClientFromRequest } from 'npm:@base44/sdk@0.8.25';

const DAILY_CANONICALS = new Set(["mastercare_recuperative", "calaim"]);

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me();
    if (!user || user.role !== "admin") {
      return Response.json({ error: "Admin only" }, { status: 403 });
    }

    // 1. Active, non-deleted profiles
    const profiles = await base44.asServiceRole.entities.BillingProfile.filter({
      status: "active",
      is_soft_deleted: false
    });

    // 2. All payer aliases
    const aliases = await base44.asServiceRole.entities.PayerAlias.list();
    const aliasById = {};
    for (const a of aliases) aliasById[a.id] = a;

    // 3. All residents (bulk)
    const allResidents = await base44.asServiceRole.entities.Resident.list("", 5000);
    const residentMap = {};
    for (const r of allResidents) residentMap[r.id] = r;

    // 4. All LLCs
    const llcs = await base44.asServiceRole.entities.LLC.list();
    const llcMap = {};
    for (const l of llcs) llcMap[l.id] = l;

    // 5. Evaluate
    const groupA = [], groupB = [], noCanonical = [], noRateType = [];

    for (const p of profiles) {
      let canonical = null, payerLabel = null;

      if (p.payer_alias_id && aliasById[p.payer_alias_id]) {
        const a = aliasById[p.payer_alias_id];
        canonical = (a.canonical || "").toLowerCase().trim();
        payerLabel = a.alias || a.canonical;
      } else if (p.payer_type) {
        canonical = p.payer_type.toLowerCase().replace(/[^a-z0-9_]/g, "_");
        payerLabel = p.payer_type + " (payer_type fallback, no alias)";
      }

      if (!canonical) {
        noCanonical.push({ profile_id: p.id, resident_id: p.resident_id, payer_name: p.payer_name });
        continue;
      }

      const correctRateType = DAILY_CANONICALS.has(canonical) ? "daily" : "monthly";
      const current = (p.rate_type || "").toLowerCase();

      if (!current) {
        noRateType.push({ profile_id: p.id, canonical, resident_id: p.resident_id });
        continue;
      }

      if (current === correctRateType) continue;

      const res = residentMap[p.resident_id];
      const row = {
        resident: res ? `${res.first_name} ${res.last_name}` : `(id:${p.resident_id})`,
        llc: p.llc_id ? (llcMap[p.llc_id]?.name || p.llc_id) : "(no LLC on profile)",
        payer: payerLabel,
        canonical,
        rate_amount: p.rate_amount,
        current_rate_type: current,
        correct_rate_type: correctRateType,
        profile_id: p.id
      };

      if (current === "daily") groupA.push(row); // over-bill
      else groupB.push(row);                      // under-bill
    }

    return Response.json({
      env: "BASE44_PRODUCTION (read-only, no changes)",
      total_active_profiles_scanned: profiles.length,
      mismatches_total: groupA.length + groupB.length,
      group_A_over_bill_risk_daily_should_be_monthly: groupA,
      group_B_under_bill_risk_monthly_should_be_daily: groupB,
      profiles_missing_canonical: noCanonical,
      profiles_missing_rate_type: noRateType
    });

  } catch (error) {
    return Response.json({ error: error.message }, { status: 500 });
  }
});