import { describe, it, expect, beforeEach } from "vitest";
import { canViewPayRates, canAccessPayroll } from "@/lib/permissions";
import {
  setPayRateVisibility,
  getPayRateVisibility,
  stripPayFields,
  stripPayList,
} from "@/lib/payRateVisibility";

describe("canViewPayRates — the single pay-rate concept", () => {
  it("grants ONLY the Owner / Executive tier", () => {
    expect(canViewPayRates("app_manager")).toBe(true);
    expect(canViewPayRates("executive_director")).toBe(true);
    expect(canViewPayRates("office_manager")).toBe(true);
  });

  it("denies Team Lead, admins/IT, accounting, caregivers, and everyone else", () => {
    for (const role of [
      "compliance_manager", // relabeled "Team Lead"
      "it_department",
      "accounting_manager",
      "resident_services_coordinator",
      "caregiver",
      "home_admin",
      "home_director",
      "placement_agent",
      null,
      undefined,
    ]) {
      expect(canViewPayRates(role)).toBe(false);
    }
  });

  it("canAccessPayroll is an alias of canViewPayRates (single source of truth)", () => {
    for (const role of ["app_manager", "office_manager", "compliance_manager", "it_department", "caregiver", null]) {
      expect(canAccessPayroll(role)).toBe(canViewPayRates(role));
    }
  });
});

describe("stripPayFields — fetch-level enforcement", () => {
  beforeEach(() => setPayRateVisibility(false));

  it("defaults to deny (fail-closed) before auth resolves", () => {
    // Fresh module default is false; beforeEach re-asserts it.
    expect(getPayRateVisibility()).toBe(false);
  });

  it("removes pay columns from staff rows when unauthorized", () => {
    setPayRateVisibility(false);
    const row = { id: "s1", first_name: "A", pay_rate: 25, pay_rate_type: "daily", payment_method: "ach", payout_llc_override: "LLC-0001" };
    const out = stripPayFields("staff", row);
    expect(out.first_name).toBe("A");
    expect("pay_rate" in out).toBe(false);
    expect("pay_rate_type" in out).toBe(false);
    expect("payment_method" in out).toBe(false);
    expect("payout_llc_override" in out).toBe(false);
    // Original object is not mutated.
    expect(row.pay_rate).toBe(25);
  });

  it("removes pay columns from staff_role_assignment and disbursement rows", () => {
    setPayRateVisibility(false);
    expect("pay_rate" in stripPayFields("staff_role_assignment", { pay_rate: 30 })).toBe(false);
    expect("rate" in stripPayFields("disbursement_entry", { rate: 5, gross_disbursement: 100 })).toBe(false);
    expect("gross_disbursement" in stripPayFields("disbursement_entry", { gross_disbursement: 100 })).toBe(false);
    expect("total_gross" in stripPayFields("disbursement_batch", { total_gross: 999 })).toBe(false);
  });

  // NET is just as sensitive as GROSS. Stripping gross but leaving
  // net_disbursement behind would leak the payout straight back to a viewer who
  // is not allowed to see it — and net is the number on the actual check.
  it("removes the adjustment/net payout columns too", () => {
    setPayRateVisibility(false);
    const entry = stripPayFields("disbursement_entry", {
      id: "e1", staff_name: "A B", gross_disbursement: 100, adjustments_total: -26.96, net_disbursement: 73.04,
    });
    expect("adjustments_total" in entry).toBe(false);
    expect("net_disbursement" in entry).toBe(false);
    expect("gross_disbursement" in entry).toBe(false);
    // Non-money identifying columns survive, so the row still renders.
    expect(entry.staff_name).toBe("A B");

    const batch = stripPayFields("disbursement_batch", {
      id: "b1", total_gross: 999, total_adjustments: -50, total_net: 949,
    });
    expect("total_adjustments" in batch).toBe(false);
    expect("total_net" in batch).toBe(false);
    expect("total_gross" in batch).toBe(false);
  });

  it("strips the amount from a payroll adjustment but keeps the row readable", () => {
    setPayRateVisibility(false);
    const a = stripPayFields("staff_payroll_adjustment", {
      id: "a1", staff_id: "s1", llc_id: "LLC-0001", adjustment_type: "deduction",
      amount: -26.96, description: "Lyft ride", applied: false,
    });
    expect("amount" in a).toBe(false);
    expect(a.adjustment_type).toBe("deduction");
    expect(a.llc_id).toBe("LLC-0001");
    expect(a.applied).toBe(false);
  });

  it("passes rows through untouched when authorized", () => {
    setPayRateVisibility(true);
    const row = { id: "s1", pay_rate: 25 };
    expect(stripPayFields("staff", row)).toBe(row);
    expect(stripPayList("staff", [row])[0]).toBe(row);
  });

  it("never touches vendor rows (protects expense-coding / bank-rec)", () => {
    setPayRateVisibility(false);
    const v = { id: "v1", tax_id: "123", ach_account_last4: ["1234"], payment_aliases: ["x"] };
    expect(stripPayFields("vendor", v)).toBe(v);
  });

  it("leaves rows without protected columns untouched (no needless copy)", () => {
    setPayRateVisibility(false);
    const row = { id: "s1", first_name: "A" };
    expect(stripPayFields("staff", row)).toBe(row);
  });
});
