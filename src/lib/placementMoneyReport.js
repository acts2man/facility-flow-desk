// Placements & Payouts report (Placement Reports). Pure helpers: every rule
// about what counts lives in public.placement_report_summary(); this file only
// totals the rows it returned and shapes the export. Money fields are null for
// seats that cannot run payouts, and every total stays null for them.

const n = (v) => (v == null ? 0 : Number(v));

/** Totals across the placement rows and outside placements. Null amounts when money is hidden. */
export function moneyTotals(summary) {
  if (!summary?.money_visible) return null;
  const rows = summary.placements || [];
  const outside = summary.outside_placements || [];
  const sum = (key) => rows.reduce((t, r) => t + n(r[key]), 0);
  const feeEarned = sum("fee_earned") + outside.reduce((t, o) => t + n(o.fee), 0);
  const feeCollected = sum("fee_collected") + outside.reduce((t, o) => t + n(o.collected), 0);
  const payoutsOwed = sum("agent_owed") + sum("company_owed");
  const payoutsPaid = sum("agent_paid") + sum("company_paid");
  return {
    feeEarned: round(feeEarned),
    feeCollected: round(feeCollected),
    agentOwed: round(sum("agent_owed")),
    agentPaid: round(sum("agent_paid")),
    companyOwed: round(sum("company_owed")),
    companyPaid: round(sum("company_paid")),
    payoutsOwed: round(payoutsOwed),
    payoutsPaid: round(payoutsPaid),
    net: round(feeEarned - payoutsOwed),
    notPriced: rows.filter((r) => r.fee_not_priced || r.company_not_priced || r.agent_not_priced).length,
    noPayoutRecord: rows.filter((r) => !r.has_payout_record).length,
  };
}

function round(x) {
  return Math.round(x * 100) / 100;
}

export function money(v) {
  if (v == null) return "—";
  return Number(v).toLocaleString("en-US", { style: "currency", currency: "USD" });
}

export function placementExport(summary) {
  const show = !!summary?.money_visible;
  const headers = ["Resident", "Agent", "Source", "Move-in", "Outside company"];
  if (show) headers.push("Placement fee", "Fee collected", "Agent payouts", "Agent paid", "Outside company payout", "Outside company paid");
  const rows = (summary?.placements || []).map((r) => {
    const base = [r.name, r.agent, r.source || "", r.move_in || "", r.outside_company || ""];
    if (show) base.push(n(r.fee_earned), n(r.fee_collected), n(r.agent_owed), n(r.agent_paid), n(r.company_owed), n(r.company_paid));
    return base;
  });
  return { headers, rows };
}

export const placementSummaryQueryKey = (from, to) => ["placement-report-summary", from, to];
