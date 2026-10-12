import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { hasRolePayRate, showStaffRowPay } from "@/lib/staffPayDisplay";

// Role-row shapes of real staff (live data, 2026-10-12).
const EMI = [{ pay_rate: null, pay_rate_type: null }]; // 1 role row, no role rate
const ALITI = [{ pay_rate: null }, { pay_rate: null }]; // 2 role rows, no role rate
const ALIFERETI = [{ pay_rate: 160, pay_rate_type: "daily" }]; // role rate present
const HELLEN = []; // no role rows

describe("staffPayDisplay", () => {
  it("shows the staff-row rate when no role row carries a rate", () => {
    expect(showStaffRowPay(EMI)).toBe(true);
    expect(showStaffRowPay(ALITI)).toBe(true);
    expect(showStaffRowPay(HELLEN)).toBe(true);
    expect(showStaffRowPay(undefined)).toBe(true);
    expect(showStaffRowPay([{ pay_rate: "" }])).toBe(true);
  });

  it("keeps the per-role rates when any role row carries a rate", () => {
    expect(hasRolePayRate(ALIFERETI)).toBe(true);
    expect(showStaffRowPay(ALIFERETI)).toBe(false);
    expect(showStaffRowPay([{ pay_rate: null }, { pay_rate: 0 }])).toBe(false);
  });
});

describe("StaffDetail wiring", () => {
  const src = fs.readFileSync(path.resolve(process.cwd(), "src/pages/StaffDetail.jsx"), "utf8");

  it("gates the staff-row pay on showStaffRowPay, not on roleAssignments.length", () => {
    expect(src).not.toMatch(/roleAssignments\.length === 0/);
    expect(src).toMatch(/showStaffRowPay\(roleAssignments\) && staff\.pay_rate &&/);
  });

  it("keeps every pay figure behind showPayroll (canViewPayRates)", () => {
    expect(src).toMatch(/const showPayroll = canAccessPayroll\(functionalRole\);/);
    expect(src).toMatch(/\{showPayroll && \(\s*staff\.tax_id_last4 \|\|/);
    expect(src).toMatch(/\{showPayroll && \(ra\.pay_rate \|\| ra\.pay_frequency\)/);
  });

  it("keys the staff and role-row queries on pay-rate visibility", () => {
    // Rows the data layer stripped must not be served from cache after the
    // viewer's pay-rate visibility changes (View As, then stop).
    expect(src).toMatch(/queryKey: \["staff", id, \{ payRates: showPayroll \}\]/);
    expect(src).toMatch(/queryKey: \["staff-role-assignments", id, \{ payRates: showPayroll \}\]/);
  });
});
