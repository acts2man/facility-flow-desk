import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { moneyTotals, placementExport } from "@/lib/placementMoneyReport";

const sql = readFileSync("supabase/migrations/20261229161300_placement_report_summary_agents_fix.sql", "utf8");

describe("placement_report_summary migration", () => {
  it("is read-only, gated, and hides money from non-payout seats", () => {
    expect(sql).toMatch(/can_view_placement_reports\(\)/);
    expect(sql).toMatch(/v_money := coalesce\(public\.can_run_payout\(\), false\)/);
    expect(sql).toMatch(/revoke all on function public\.placement_report_summary\(date, date\) from anon/);
    expect(sql).not.toMatch(/\b(insert into|update public\.|delete from)\b/i);
    // the agent table must not read the placement CTE from an earlier statement (42P01 on live)
    expect(sql).not.toMatch(/from pl where move_in/);
  });
});

describe("moneyTotals", () => {
  it("returns null when money is hidden", () => {
    expect(moneyTotals({ money_visible: false, placements: [{ fee_earned: null }] })).toBeNull();
  });
  it("adds fees (incl. outside placements) and subtracts payouts", () => {
    const t = moneyTotals({
      money_visible: true,
      placements: [
        { has_payout_record: true, fee_earned: 2000, fee_collected: 0, agent_owed: 300, agent_paid: 0, company_owed: 0, company_paid: 0, company_not_priced: true },
        { has_payout_record: true, fee_earned: 1750, fee_collected: 1750, agent_owed: 500, agent_paid: 500, company_owed: 0, company_paid: 0 },
        { has_payout_record: false, fee_earned: 0, agent_owed: 0, company_owed: 0 },
      ],
      outside_placements: [{ fee: 8500, collected: 0 }],
    });
    expect(t.feeEarned).toBe(12250);
    expect(t.feeCollected).toBe(1750);
    expect(t.payoutsOwed).toBe(800);
    expect(t.agentPaid).toBe(500);
    expect(t.net).toBe(11450);
    expect(t.notPriced).toBe(1);
    expect(t.noPayoutRecord).toBe(1);
  });
});

describe("placementExport", () => {
  it("leaves money columns out when hidden", () => {
    const out = placementExport({ money_visible: false, placements: [{ name: "A B", agent: "X" }] });
    expect(out.headers).toHaveLength(5);
    expect(out.rows[0]).toHaveLength(5);
  });
});
