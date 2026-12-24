import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { buildPayoutStatements, pickablePayPeriods, defaultPayPeriodId } from "@/lib/payoutStatementModel";

// Pay periods every other Friday, past and far future, like live pay_period.
const periods = [
  { id: "p1", period_start: "2026-11-14", period_end: "2026-11-27", pay_date: "2026-12-04" },
  { id: "p2", period_start: "2026-11-28", period_end: "2026-12-11", pay_date: "2026-12-18" },
  { id: "p3", period_start: "2026-12-12", period_end: "2026-12-25", pay_date: "2027-01-01" },
  { id: "p4", period_start: "2026-12-26", period_end: "2027-01-08", pay_date: "2027-01-15" },
  { id: "p9", period_start: "2027-10-16", period_end: "2027-10-29", pay_date: "2027-11-05" },
];
const today = "2026-12-23";

describe("single pay period picker", () => {
  it("leaves out periods that have not started, newest first", () => {
    expect(pickablePayPeriods(periods, today).map((p) => p.id)).toEqual(["p3", "p2", "p1"]);
  });

  it("starts on the newest period whose pay date has come", () => {
    expect(defaultPayPeriodId(periods, today)).toBe("p2");
    expect(defaultPayPeriodId(periods, "2026-12-18")).toBe("p2");
    expect(defaultPayPeriodId(periods, "2026-12-17")).toBe("p1");
  });

  it("falls back to the newest started period, then null", () => {
    expect(defaultPayPeriodId(periods.slice(2), today)).toBe("p3");
    expect(defaultPayPeriodId([], today)).toBeNull();
    expect(defaultPayPeriodId(undefined, today)).toBeNull();
  });

  it("a past period returns its payout; the far-future period returns none", () => {
    const payments = [
      { id: "a", llc_id: "LLC-T", pay_date: "2026-12-18", period_start: "2026-11-28", period_end: "2026-12-11", net_amount: "2660.00", loan_deduction: "0.00", status: "recorded", taxable_1099: true },
      { id: "b", llc_id: "LLC-T", pay_date: "2026-12-01", period_start: "2026-11-14", period_end: "2026-11-27", net_amount: "2470.00", loan_deduction: "0.00", status: "recorded", taxable_1099: true },
    ];
    const llcs = [{ llc_id: "LLC-T", name: "Test Care LLC", ein: "00-0000000", statement_template_id: "pst-01" }];
    const run = (id) => buildPayoutStatements({
      person: { name: "Test Person", role: "caregiver" }, payments, llcs, payPeriods: periods, timecards: [],
      range: { mode: "period", payPeriodId: id }, today, includeScheduled: false, duplicateDecisions: {},
    });
    const past = run("p2");
    expect(past.error).toBeFalsy();
    expect(past.statements).toHaveLength(1);
    expect(past.statements[0].rows).toHaveLength(1);
    expect(run("p9").statements).toHaveLength(0);
  });

  it("the page lists pickable periods and passes every period to the model", () => {
    const src = readFileSync("src/pages/PayoutStatements.jsx", "utf8");
    expect(src).toMatch(/const periodsDesc = pickablePayPeriods\(ppQ\.data, today\)/);
    expect(src).toMatch(/payPeriods: ppQ\.data,/);
    expect(src).toMatch(/defaultPayPeriodId\(ppQ\.data, today\)/);
  });
});
