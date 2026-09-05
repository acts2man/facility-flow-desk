import { describe, it, expect } from "vitest";
import {
  incomeSourceLabel,
  formatIncomeAmount,
  formatMonthlyIncome,
  needsReverification,
} from "@/lib/residentIncome";

describe("incomeSourceLabel", () => {
  it("maps a stored value to its human label", () => {
    expect(incomeSourceLabel("ssa")).toBe("SSA / Social Security");
    expect(incomeSourceLabel("va")).toBe("VA Benefits");
  });
  it("passes an unknown value through rather than blanking it", () => {
    expect(incomeSourceLabel("annuity")).toBe("annuity");
  });
  it("is null when nothing is recorded", () => {
    expect(incomeSourceLabel(null)).toBeNull();
    expect(incomeSourceLabel("")).toBeNull();
  });
});

describe("formatIncomeAmount", () => {
  it("drops the cents on a round figure", () => {
    expect(formatIncomeAmount(1214)).toBe("$1,214");
    expect(formatIncomeAmount("1214")).toBe("$1,214");
  });
  it("keeps cents when there are cents", () => {
    expect(formatIncomeAmount(1214.5)).toBe("$1,214.50");
  });
  it("formats a real zero rather than hiding it", () => {
    expect(formatIncomeAmount(0)).toBe("$0");
  });
  it("is null for nothing recorded, so callers render nothing", () => {
    expect(formatIncomeAmount(null)).toBeNull();
    expect(formatIncomeAmount(undefined)).toBeNull();
    expect(formatIncomeAmount("")).toBeNull();
    expect(formatIncomeAmount("not a number")).toBeNull();
  });
});

describe("formatMonthlyIncome", () => {
  it("appends the cadence", () => {
    expect(formatMonthlyIncome(1214)).toBe("$1,214/mo");
  });
  it("stays null when there is no amount", () => {
    expect(formatMonthlyIncome(null)).toBeNull();
  });
});

describe("needsReverification", () => {
  const today = "2026-09-05";

  it("is false for a verification inside 12 months", () => {
    expect(needsReverification("2026-01-15", today)).toBe(false);
  });
  it("is false on the anniversary itself", () => {
    expect(needsReverification("2025-09-05", today)).toBe(false);
  });
  it("is true the day after the anniversary", () => {
    expect(needsReverification("2025-09-04", today)).toBe(true);
  });
  it("is true for an old verification", () => {
    expect(needsReverification("2023-02-01", today)).toBe(true);
  });
  it("tolerates a full timestamp by reading its date part", () => {
    expect(needsReverification("2025-09-04T00:00:00Z", today)).toBe(true);
  });
  it("is false when nothing has been verified — there is nothing to re-check", () => {
    expect(needsReverification(null, today)).toBe(false);
    expect(needsReverification("", today)).toBe(false);
    expect(needsReverification("not a date", today)).toBe(false);
  });
});
