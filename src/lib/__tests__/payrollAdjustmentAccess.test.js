// ============================================================================
// Who may record a payroll adjustment, over which homes, and what they may read.
//
// The load-bearing claim under test: an adjustment AMOUNT is an expense, not a
// wage. Widening who can record one must NOT widen who can see a pay rate — so
// every test here pairs a "can adjust" assertion with a "still cannot see pay"
// assertion.
// ============================================================================
import { describe, it, expect, beforeEach } from "vitest";
import {
  canCreatePayrollAdjustment,
  adjustmentSeesAllHomes,
  canAdjustRowForHomes,
  canViewPayRates,
  canAccessPayroll,
  canAccess,
} from "@/lib/permissions";
import {
  setPayRateVisibility,
  setAdjustmentAmountVisibility,
  stripPayFields,
} from "@/lib/payRateVisibility";

const ADJUSTERS = ["app_manager", "executive_director", "office_manager", "home_director", "compliance_manager"];
const NON_ADJUSTERS = [
  "caregiver", "placement_agent", "home_admin", "accounting_manager",
  "resident_services_coordinator", "it_department", null, undefined, "",
];
const NEW_SEATS = ["home_director", "compliance_manager"];
const PAYROLL_PATHS = [
  "/payroll-dashboard", "/payout-preview", "/contractor-disbursement-export", "/contractors",
];

describe("canCreatePayrollAdjustment — who may record an expense", () => {
  it("allows the pay tier plus home-scoped floor management", () => {
    for (const r of ADJUSTERS) expect(canCreatePayrollAdjustment(r)).toBe(true);
  });

  it("excludes everyone else, including caregivers and placement agents", () => {
    for (const r of NON_ADJUSTERS) expect(canCreatePayrollAdjustment(r)).toBe(false);
  });

  it("is strictly WIDER than canViewPayRates — never narrower", () => {
    for (const r of [...ADJUSTERS, ...NON_ADJUSTERS]) {
      if (canViewPayRates(r)) expect(canCreatePayrollAdjustment(r)).toBe(true);
    }
  });

  // The whole point of the separate predicate.
  it("does NOT grant pay-rate or payroll access to the two new seats", () => {
    for (const r of NEW_SEATS) {
      expect(canCreatePayrollAdjustment(r)).toBe(true);
      expect(canViewPayRates(r)).toBe(false);
      expect(canAccessPayroll(r)).toBe(false);
    }
  });

  it("leaves every payroll route closed to the two new seats", () => {
    for (const r of NEW_SEATS) {
      for (const p of PAYROLL_PATHS) {
        expect(canAccess(r, "user", p, [], [])).toBe(false);
      }
    }
  });
});

describe("adjustmentSeesAllHomes — the all-homes tier", () => {
  it("is exactly the pay-rate tier", () => {
    for (const r of [...ADJUSTERS, ...NON_ADJUSTERS]) {
      expect(adjustmentSeesAllHomes(r)).toBe(canViewPayRates(r));
    }
  });

  // The invariant that makes widening safe: nobody reaches every home without
  // also holding canViewPayRates.
  it("never lets a home-scoped seat span the company", () => {
    for (const r of NEW_SEATS) expect(adjustmentSeesAllHomes(r)).toBe(false);
  });
});

describe("canAdjustRowForHomes — per-row home scope", () => {
  const row = { staffId: "s1", facilityId: "home-A" };

  it("unrestricted (null) allows any row", () => {
    expect(canAdjustRowForHomes(row, null, true)).toBe(true);
    expect(canAdjustRowForHomes({ staffId: "s1", facilityId: null }, null, true)).toBe(true);
  });

  it("allows a row at one of the viewer's own homes", () => {
    expect(canAdjustRowForHomes(row, ["home-A", "home-B"], true)).toBe(true);
  });

  it("refuses a caregiver at a home the viewer does not cover", () => {
    expect(canAdjustRowForHomes(row, ["home-B"], true)).toBe(false);
  });

  it("refuses a row with no facility — unattributable, so no standing", () => {
    expect(canAdjustRowForHomes({ staffId: "s1", facilityId: null }, ["home-A"], true)).toBe(false);
  });

  it("fails CLOSED while the home set is still loading (empty array)", () => {
    expect(canAdjustRowForHomes(row, [], true)).toBe(false);
  });

  it("refuses when the viewer lacks the permission, whatever the homes", () => {
    expect(canAdjustRowForHomes(row, null, false)).toBe(false);
    expect(canAdjustRowForHomes(row, ["home-A"], false)).toBe(false);
  });

  it("refuses a row with no caregiver", () => {
    expect(canAdjustRowForHomes({ facilityId: "home-A" }, null, true)).toBe(false);
    expect(canAdjustRowForHomes(null, null, true)).toBe(false);
  });
});

describe("adjustment amount visibility — the fetch-level split", () => {
  // Both flags are process-wide; reset to the fail-closed default each time.
  beforeEach(() => {
    setPayRateVisibility(false);
    setAdjustmentAmountVisibility(false);
  });

  it("strips the amount when the viewer holds neither flag (unchanged default)", () => {
    const out = stripPayFields("staff_payroll_adjustment", { id: "a1", amount: -26.96, llc_id: "LLC-0001" });
    expect("amount" in out).toBe(false);
    expect(out.llc_id).toBe("LLC-0001"); // the row itself stays readable
  });

  // Without this, the dialog's duplicate guard renders every outstanding
  // adjustment as $0.00 for exactly the seats this feature is for.
  it("keeps the amount for an adjustment-capable, non-pay-rate viewer", () => {
    setAdjustmentAmountVisibility(true);
    const out = stripPayFields("staff_payroll_adjustment", { id: "a1", amount: -26.96 });
    expect(out.amount).toBe(-26.96);
  });

  it("the adjustment flag does NOT unstrip rates, gross, net or batch totals", () => {
    setAdjustmentAmountVisibility(true);
    expect("pay_rate" in stripPayFields("staff", { pay_rate: 220 })).toBe(false);
    expect("pay_rate" in stripPayFields("staff_role_assignment", { pay_rate: 220 })).toBe(false);
    const entry = stripPayFields("disbursement_entry", {
      rate: 220, gross_disbursement: 3080, net_disbursement: 3053.04, adjustments_total: -26.96,
    });
    for (const c of ["rate", "gross_disbursement", "net_disbursement", "adjustments_total"]) {
      expect(c in entry).toBe(false);
    }
    const batch = stripPayFields("disbursement_batch", { total_gross: 9, total_net: 9, total_adjustments: 9 });
    for (const c of ["total_gross", "total_net", "total_adjustments"]) expect(c in batch).toBe(false);
  });

  it("the pay-rate flag alone still exposes the amount (pay tier unchanged)", () => {
    setPayRateVisibility(true);
    expect(stripPayFields("staff_payroll_adjustment", { amount: -26.96 }).amount).toBe(-26.96);
  });

  it("wires to the predicate: the two new seats get amounts, a caregiver does not", () => {
    for (const r of NEW_SEATS) {
      setAdjustmentAmountVisibility(canCreatePayrollAdjustment(r));
      expect(stripPayFields("staff_payroll_adjustment", { amount: -26.96 }).amount).toBe(-26.96);
    }
    setAdjustmentAmountVisibility(canCreatePayrollAdjustment("caregiver"));
    expect("amount" in stripPayFields("staff_payroll_adjustment", { amount: -26.96 })).toBe(false);
  });
});
