import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import { addDays, differenceInDays, format } from "date-fns";
import { calcRecuperativeDays, calcRecuperativeStatus } from "@/lib/recuperative";
import { isPrivatePay, isPrivatePayFull, isCharity } from "@/lib/payerCanonical";
import { TERMINAL_STATUSES } from "@/components/insurance/insuranceWorkflowConstants";

// Average days per month — used to convert between daily and monthly rates.
const DAYS_PER_MONTH = 30.44;

// Rate conversions off a billing_profile. rate_type is "daily" (MC Recup only)
// or "monthly" (everyone else — see payerCanonical.rateTypeForAlias).
function toDaily(profile) {
  const amt = Number(profile?.rate_amount);
  if (!amt) return null;
  return profile.rate_type === "monthly" ? amt / DAYS_PER_MONTH : amt;
}
function toMonthly(profile) {
  const amt = Number(profile?.rate_amount);
  if (!amt) return null;
  return profile.rate_type === "daily" ? amt * DAYS_PER_MONTH : amt;
}

// Insurance-backed = a real third-party payer that is NOT private pay and NOT
// charity (mastercare / kaiser / sutter / calaim / alta / asc / ils / etc.).
// Prefer the canonical alias predicates; fall back to payer_type text when the
// profile has no resolved alias.
const INSURANCE_PAYER_TYPES = /mastercare|kaiser|sutter|government|medical|calaim|alta|asc|ils/i;
function isInsuranceBacked(alias, profile) {
  if (alias) return !isPrivatePay(alias) && !isCharity(alias);
  const pt = profile?.payer_type || "";
  return INSURANCE_PAYER_TYPES.test(pt) && !/private/i.test(pt) && !/charity/i.test(pt);
}

const isActive = (p) => p.status === "active";

/**
 * Pure summary of the three buckets — exported so the report component can
 * recompute headline figures from a SCOPE-FILTERED subset of the bucket rows.
 * Charity (bucket 3) is intentionally kept separate and never folded into the
 * recoverable total.
 */
export function summarizeBuckets(recupGap = [], insuranceLapse = [], charityForgone = []) {
  const sumKnown = (rows, key) => rows.reduce((s, r) => s + (r[key] || 0), 0);
  return {
    recoverable_monthly_at_risk:
      sumKnown(recupGap, "monthly_at_risk") + sumKnown(insuranceLapse, "monthly_at_risk"),
    forgone_subsidy_monthly: sumKnown(charityForgone, "subsidy_value"),
    counts: {
      recup_gap: recupGap.length,
      insurance_lapse: insuranceLapse.length,
      charity: charityForgone.length,
      charity_pending_setup: charityForgone.filter(r => r.pending_setup).length,
    },
  };
}

/**
 * useRevenueAtRisk — single source of truth for the three "lost income /
 * revenue at risk" buckets. Mirrors useFinanceAlerts: useQuery over entities,
 * useMemo buckets, returns arrays + lookup maps. Read-only; computes dollar
 * ESTIMATES at read time (no persisted ledger).
 *
 * Buckets:
 *   - recupGap         : past Day 90 with no active Long-Term profile (recoverable)
 *   - insuranceLapse   : insurance-backed payer whose coverage is out (recoverable)
 *   - charityForgone   : active charity/$0 profiles (forgone subsidy — SEPARATE)
 *
 * Each bucket row carries the full `resident` object so the report component can
 * apply its LLC/facility/resident/search scope filter and recompute headline
 * figures via summarizeBuckets().
 */
export function useRevenueAtRisk() {
  const today = new Date();

  const { data: profiles = [], isLoading: profLoading } = useQuery({
    queryKey: ["billing-profiles", "revenue-at-risk"],
    queryFn: () => base44.entities.BillingProfile.list("-created_date"),
  });
  const { data: payerAliases = [], isLoading: aliasLoading } = useQuery({
    queryKey: ["payer-aliases"],
    queryFn: () => base44.entities.PayerAlias.list(),
  });
  const { data: residents = [], isLoading: resLoading } = useQuery({
    queryKey: ["residents", "all"],
    queryFn: () => base44.entities.Resident.list(),
  });
  const { data: policies = [], isLoading: polLoading } = useQuery({
    queryKey: ["insurance-policies"],
    queryFn: () => base44.entities.InsurancePolicy.list(),
  });
  const { data: workflows = [], isLoading: wfLoading } = useQuery({
    queryKey: ["insurance-workflows", "all"],
    queryFn: () => base44.entities.InsuranceWorkflow.list(),
  });

  const residentMap = useMemo(() => Object.fromEntries(residents.map(r => [r.id, r])), [residents]);
  const aliasMap = useMemo(() => Object.fromEntries(payerAliases.map(a => [a.id, a])), [payerAliases]);

  // Default private-pay rate used to value charity subsidies. There is no
  // facility-level rate field, so use the Private Pay (Full) alias default_rate
  // when available; else null (charity stays a count, not a dollar figure).
  const privatePayDefaultMonthly = useMemo(() => {
    const ppAlias = payerAliases.find(isPrivatePayFull);
    const amt = Number(ppAlias?.default_rate);
    return amt > 0 ? amt : null;
  }, [payerAliases]);

  const profilesByResident = useMemo(() => {
    const m = {};
    for (const p of profiles) {
      if (!m[p.resident_id]) m[p.resident_id] = [];
      m[p.resident_id].push(p);
    }
    return m;
  }, [profiles]);

  const policiesByResident = useMemo(() => {
    const m = {};
    for (const p of policies) {
      if (!m[p.resident_id]) m[p.resident_id] = [];
      m[p.resident_id].push(p);
    }
    return m;
  }, [policies]);

  const workflowsByResident = useMemo(() => {
    const m = {};
    for (const w of workflows) {
      if (!m[w.resident_id]) m[w.resident_id] = [];
      m[w.resident_id].push(w);
    }
    return m;
  }, [workflows]);

  const aliasName = (p) => aliasMap[p.payer_alias_id]?.alias || p.payer_name || "Unknown Payer";

  // ── Bucket 1: Recup → Long-Term gap ──
  const recupGap = useMemo(() => {
    const rows = [];
    for (const resident of residents) {
      const all = profilesByResident[resident.id] || [];
      const recupProfiles = all.filter(p => p.billing_type === "recuperative");
      if (recupProfiles.length === 0) continue;

      // Past Day 90? Use the canonical per-resident status (honors recoup_override).
      const recupProfile = recupProfiles.find(p => p.recoup_override) || recupProfiles[0];
      const status = calcRecuperativeStatus(recupProfile, all);
      if (status !== "exceeded") continue;

      // No active Long-Term profile yet (that's the gap).
      const hasActiveLT = all.some(p => isActive(p) && p.billing_type === "long_term");
      if (hasActiveLT) continue;

      // Day-90 date derived from the canonical day count (do NOT re-derive the
      // earliest-recoup-date math). earliest = today - days; day90 = earliest + 90.
      const days = calcRecuperativeDays(recupProfile, all);
      if (days == null) continue;
      const earliest = addDays(today, -days);
      const day90Date = addDays(earliest, 90);
      const gap_days = Math.max(0, differenceInDays(today, day90Date));

      // LT daily rate: prefer any Long-Term profile's rate; else recup rate proxy.
      const ltProfile = all.find(p => p.billing_type === "long_term");
      let ltDaily = toDaily(ltProfile);
      let rate_source = "unknown";
      if (ltProfile && ltDaily != null) {
        rate_source = "LT profile";
      } else {
        const proxy = toDaily(recupProfile);
        if (proxy != null) { ltDaily = proxy; rate_source = "recup proxy"; }
        else ltDaily = null;
      }

      rows.push({
        resident,
        gap_days,
        day90: format(day90Date, "yyyy-MM-dd"),
        rate_source,
        monthly_at_risk: ltDaily != null ? ltDaily * DAYS_PER_MONTH : null,
        cumulative_lost: ltDaily != null ? gap_days * ltDaily : null,
      });
    }
    return rows.sort((a, b) => (b.cumulative_lost || 0) - (a.cumulative_lost || 0));
  }, [residents, profilesByResident, aliasMap]);

  // ── Bucket 2: Insurance lapsed / coverage out ──
  const insuranceLapse = useMemo(() => {
    const rows = [];
    for (const resident of residents) {
      const all = profilesByResident[resident.id] || [];
      // Only residents on an active insurance-backed payer.
      const insProfile = all.find(
        p => isActive(p) && isInsuranceBacked(aliasMap[p.payer_alias_id], p),
      );
      if (!insProfile) continue;

      const rPolicies = policiesByResident[resident.id] || [];
      const primary = rPolicies.find(p => p.is_primary);
      const rWorkflows = workflowsByResident[resident.id] || [];
      const hasNonTerminalWf = rWorkflows.some(
        w => !TERMINAL_STATUSES.has(w.current_status) && !w.completed_at,
      );

      const todayStr = format(today, "yyyy-MM-dd");
      let reason = null;
      if (primary?.insurance_expiration_date && primary.insurance_expiration_date < todayStr) {
        reason = "expired";
      } else if (!primary) {
        reason = "missing primary";
      } else if (hasNonTerminalWf) {
        reason = "verification needed";
      }
      if (!reason) continue;

      rows.push({
        resident,
        payer: aliasName(insProfile),
        reason,
        expiration_date: primary?.insurance_expiration_date || null,
        monthly_at_risk: toMonthly(insProfile),
      });
    }
    return rows.sort((a, b) => (b.monthly_at_risk || 0) - (a.monthly_at_risk || 0));
  }, [residents, profilesByResident, policiesByResident, workflowsByResident, aliasMap]);

  // ── Bucket 3: Charity / $0 (forgone subsidy) — kept SEPARATE ──
  const charityForgone = useMemo(() => {
    const rows = [];
    for (const resident of residents) {
      const all = profilesByResident[resident.id] || [];
      for (const p of all) {
        if (!isActive(p)) continue;
        const alias = aliasMap[p.payer_alias_id];
        const isCharityProfile = isCharity(alias) || /charity/i.test(aliasName(p));
        if (!isCharityProfile) continue;
        rows.push({
          resident,
          payer: aliasName(p),
          pending_setup: p.billing_setup_complete !== true,
          subsidy_value: privatePayDefaultMonthly,
        });
      }
    }
    return rows.sort((a, b) => Number(b.pending_setup) - Number(a.pending_setup));
  }, [residents, profilesByResident, aliasMap, privatePayDefaultMonthly]);

  const summary = useMemo(
    () => summarizeBuckets(recupGap, insuranceLapse, charityForgone),
    [recupGap, insuranceLapse, charityForgone],
  );

  const loading = profLoading || aliasLoading || resLoading || polLoading || wfLoading;

  return { loading, recupGap, insuranceLapse, charityForgone, summary, residentMap, aliasMap };
}

export default useRevenueAtRisk;
