import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { lapseDay30Date, lapseDayNumber, formatLapseDate, lapseClockText, LAPSE_PAUSE_DAYS } from "@/lib/coverageLapse";

const read = (p) => fs.readFileSync(path.resolve(__dirname, "../../..", p), "utf8");
const sql = read("supabase/migrations/20261216051500_coverage_lapse_notice_tasks.sql");
const code = sql.split("\n").filter((l) => !l.trim().startsWith("--")).join("\n");

describe("coverage lapse clock", () => {
  it("day 30 is notice + 30 days, across a month end", () => {
    expect(lapseDay30Date("2026-12-16")).toBe("2027-01-15");
    expect(lapseDay30Date("2027-02-01")).toBe("2027-03-03");
    expect(lapseDay30Date("")).toBeNull();
    expect(lapseDay30Date(null)).toBeNull();
  });

  it("counts days from the notice and never goes negative", () => {
    expect(lapseDayNumber("2026-12-01", "2026-12-16")).toBe(15);
    expect(lapseDayNumber("2026-12-20", "2026-12-16")).toBe(0);
    expect(lapseDayNumber(null, "2026-12-16")).toBeNull();
  });

  it("formats a date without a timezone shift", () => {
    expect(formatLapseDate("2026-12-16")).toBe("Dec 16, 2026");
  });

  it("banner text covers no notice, counting, day 30 and paused", () => {
    expect(lapseClockText({ notice_received_date: null })).toMatch(/Notice date missing/);
    expect(lapseClockText({ notice_received_date: "2026-12-01" }, "2026-12-16")).toMatch(/Day 15 of 30.*Dec 31, 2026/);
    expect(lapseClockText({ notice_received_date: "2026-11-01" }, "2026-12-16")).toMatch(/Accounting has the task/);
    expect(lapseClockText({ paused_billing: true, billing_paused_at: "2026-12-10T18:00:00Z" })).toMatch(/paused on Dec 10, 2026/);
  });

  it("the 30 matches the database rule", () => {
    expect(LAPSE_PAUSE_DAYS).toBe(30);
    expect(code).toMatch(/l\.notice_received_date \+ 30/);
  });
});

describe("coverage lapse migration guard rails", () => {
  it("never pauses billing except through the clicked RPC", () => {
    const syncFn = code.slice(code.indexOf("function public.coverage_lapse_sync"), code.indexOf("function public.coverage_lapse_daily_sweep"));
    expect(syncFn).not.toMatch(/update public\.billing_profile/);
    const pause = code.slice(code.indexOf("function public.coverage_lapse_pause_billing"));
    expect(pause).toMatch(/if not public\.can_pause_lapse_billing\(\) then/);
    expect(pause).toMatch(/if p_dry_run then/);
    expect(code.match(/update public\.billing_profile/g)).toHaveLength(1);
  });

  it("only accounting and executives may pause, by primary role", () => {
    expect(code).toMatch(/batch_c_seat\(array\['accounting_manager', 'executive_director', 'app_manager'\]/);
  });

  it("new definer functions are locked from anon", () => {
    for (const fn of ["coverage_lapse_sync", "coverage_lapse_daily_sweep", "coverage_lapse_pause_billing", "can_pause_lapse_billing"]) {
      expect(code).toMatch(new RegExp(`revoke all on function public\\.${fn}\\([^)]*\\) from public, anon`));
    }
  });

  it("the dialog no longer writes billing profiles", () => {
    const dlg = read("src/components/insurance/CoverageLapseDialog.jsx");
    expect(dlg).not.toMatch(/BillingProfile\.update/);
    expect(dlg).toMatch(/paused_billing: false/);
  });
});
