// US federal banking-holiday flagging for payout dates. The two live collisions
// in the loaded schedule are asserted by name (2026-06-19 Juneteenth,
// 2027-01-01 New Year's Day), plus the Federal Reserve observance rule that a
// Saturday holiday is NOT a bank holiday while a Sunday one moves to Monday.
import { describe, it, expect } from "vitest";
import {
  federalBankingHolidayName, isFederalBankingHoliday, payScheduleRunningOut,
} from "../federalHolidays";

describe("federalBankingHolidayName", () => {
  it("flags the two pay_date collisions in the loaded schedule", () => {
    expect(federalBankingHolidayName("2026-06-19")).toBe("Juneteenth National Independence Day");
    expect(federalBankingHolidayName("2027-01-01")).toBe("New Year's Day");
    expect(isFederalBankingHoliday("2026-06-19")).toBe(true);
    expect(isFederalBankingHoliday("2027-01-01")).toBe(true);
  });

  it("does not flag ordinary Friday pay_dates", () => {
    for (const d of ["2026-09-11", "2026-09-25", "2026-10-09", "2026-07-31", "2026-08-28"]) {
      expect(federalBankingHolidayName(d)).toBeNull();
    }
  });

  it("moves a Sunday-dated holiday to the observed Monday", () => {
    // 2028-12-25 is a Monday (actual); 2033-12-25 is a Sunday -> observed 12-26.
    expect(federalBankingHolidayName("2033-12-25")).toBeNull();
    expect(federalBankingHolidayName("2033-12-26")).toBe("Christmas Day");
  });

  it("does NOT treat a Saturday-dated holiday (or its Friday) as a bank holiday", () => {
    // 2026-07-04 is a Saturday: banks are open the preceding Friday (07-03).
    expect(federalBankingHolidayName("2026-07-04")).toBeNull();
    expect(federalBankingHolidayName("2026-07-03")).toBeNull();
  });

  it("resolves floating holidays", () => {
    expect(federalBankingHolidayName("2026-05-25")).toBe("Memorial Day");        // last Mon May
    expect(federalBankingHolidayName("2026-09-07")).toBe("Labor Day");           // 1st Mon Sep
    expect(federalBankingHolidayName("2026-11-26")).toBe("Thanksgiving Day");    // 4th Thu Nov
    expect(federalBankingHolidayName("2026-01-19")).toBe("Birthday of Martin Luther King, Jr."); // 3rd Mon Jan
  });

  it("is null-safe", () => {
    expect(federalBankingHolidayName(null)).toBeNull();
    expect(federalBankingHolidayName("")).toBeNull();
  });
});

describe("payScheduleRunningOut", () => {
  it("warns when the last loaded period is within the window or past", () => {
    expect(payScheduleRunningOut("2027-09-24", "2027-09-01")).toBe(true);   // 23 days out
    expect(payScheduleRunningOut("2027-09-24", "2027-10-01")).toBe(true);   // already past
    expect(payScheduleRunningOut("2027-09-24", "2026-09-10")).toBe(false);  // ~a year out
  });
  it("is null-safe", () => {
    expect(payScheduleRunningOut(null, "2026-09-10")).toBe(false);
  });
});
