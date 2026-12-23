import { describe, it, expect, vi } from "vitest";
vi.mock("@/api/base44Client", () => ({ base44: {} }));
import { PAYERS, payerChoiceError, isHomeCovered, ridesToRecover, amountToRecover } from "../transportRides";

describe("home-covered rides (TKT-01086)", () => {
  it("offers the home-covered payer without a driver", () => {
    const p = PAYERS.find((x) => x.value === "home_covered");
    expect(p).toBeTruthy();
    expect(p.needsDriver).toBe(false);
  });
  it("requires a positive charge for home covered", () => {
    expect(payerChoiceError({ payer: "home_covered", hasDriver: false, coveredCharge: "" })).toBeTruthy();
    expect(payerChoiceError({ payer: "home_covered", hasDriver: false, coveredCharge: "0" })).toBeTruthy();
    expect(payerChoiceError({ payer: "home_covered", hasDriver: false, coveredCharge: "45" })).toBeNull();
  });
  it("lists and sums only open, unrecovered home-covered rides", () => {
    const rides = [
      { who_pays: "home_covered", covered_charge: 45.1, status: "completed" },
      { who_pays: "home_covered", covered_charge: 20.2, status: "scheduled" },
      { who_pays: "home_covered", covered_charge: 99, covered_recovered_on: "2026-12-01" },
      { who_pays: "home_covered", covered_charge: 50, status: "cancelled" },
      { who_pays: "llc", covered_charge: null },
    ];
    expect(isHomeCovered(rides[0])).toBe(true);
    expect(isHomeCovered(rides[4])).toBe(false);
    expect(ridesToRecover(rides)).toHaveLength(2);
    expect(amountToRecover(rides)).toBeCloseTo(65.3, 2);
  });
});
