import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { hasRolePayRate, showStaffRowPay, homeRateLabel, formatRate } from "@/lib/staffPayDisplay";

// Role-row shapes of real staff (live data, 2026-10-12 / 2026-11-04).
const EMI = [{ pay_rate: null, pay_rate_type: null }]; // 1 role row, no role rate
const ALIFERETI = [{ pay_rate: 160, pay_rate_type: "daily" }]; // role rate present
const HELLEN = []; // no role rows

describe("staffPayDisplay (default rate + optional home override, 2026-11-04)", () => {
  it("always shows the staff-row rate: it is the default at every home", () => {
    expect(showStaffRowPay(EMI)).toBe(true);
    expect(showStaffRowPay(HELLEN)).toBe(true);
    expect(showStaffRowPay(undefined)).toBe(true);
    expect(showStaffRowPay(ALIFERETI)).toBe(true);
  });

  it("still knows whether any home row carries its own rate", () => {
    expect(hasRolePayRate(ALIFERETI)).toBe(true);
    expect(hasRolePayRate(EMI)).toBe(false);
    expect(hasRolePayRate([{ pay_rate: "" }])).toBe(false);
    expect(hasRolePayRate([{ pay_rate: 0 }])).toBe(true);
  });

  it("labels a home row: own rate, uses default, or no rate", () => {
    const staff = { pay_rate: 160, pay_rate_type: "daily" };
    expect(homeRateLabel({ pay_rate: 200, pay_rate_type: "daily" }, staff))
      .toEqual({ kind: "override", text: "Different rate here: $200 / daily" });
    expect(homeRateLabel({ pay_rate: null }, staff)).toEqual({ kind: "default", text: "Uses default rate" });
    expect(homeRateLabel({ pay_rate: null }, { pay_rate: null })).toEqual({ kind: "missing", text: "No pay rate" });
    expect(formatRate(null, "daily")).toBe(null);
  });
});

describe("StaffDetail wiring", () => {
  const src = fs.readFileSync(path.resolve(process.cwd(), "src/pages/StaffDetail.jsx"), "utf8");

  it("shows the default on the staff row and a per-home label on each role row", () => {
    expect(src).not.toMatch(/roleAssignments\.length === 0/);
    expect(src).toMatch(/showStaffRowPay\(roleAssignments\) && staff\.pay_rate &&/);
    expect(src).toMatch(/Default Pay Rate \(all homes\)/);
    expect(src).toMatch(/homeRateLabel\(ra, staff\)/);
  });

  it("keeps every pay figure behind showPayroll (canViewPayRates)", () => {
    expect(src).toMatch(/const showPayroll = canAccessPayroll\(functionalRole\);/);
    expect(src).toMatch(/\{showPayroll && \(\s*staff\.tax_id_last4 \|\|/);
    expect(src).toMatch(/\{showPayroll && \(\(\) => \{\s*const lbl = homeRateLabel\(ra, staff\);/);
  });

  it("keys the staff and role-row queries on pay-rate visibility", () => {
    // Rows the data layer stripped must not be served from cache after the
    // viewer's pay-rate visibility changes (View As, then stop).
    expect(src).toMatch(/queryKey: \["staff", id, \{ payRates: showPayroll \}\]/);
    expect(src).toMatch(/queryKey: \["staff-role-assignments", id, \{ payRates: showPayroll \}\]/);
  });

  it("opens the edit form from ?edit=pay (the payout screens' Set rate button)", () => {
    expect(src).toMatch(/searchParams\.get\("edit"\) === "pay"/);
  });
});
