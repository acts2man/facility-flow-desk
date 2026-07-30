import { describe, it, expect } from "vitest";
import { daysNotice, apptDaysNotice, PRESCHEDULE_MIN_DAYS } from "@/lib/transportationPrescheduling";

describe("daysNotice", () => {
  it("returns whole days between booking and appointment", () => {
    expect(daysNotice("2026-08-01", "2026-08-10")).toBe(9);
    expect(daysNotice("2026-08-01", "2026-08-07")).toBe(PRESCHEDULE_MIN_DAYS);
    expect(daysNotice("2026-08-01", "2026-08-01")).toBe(0);
  });

  it("spans month and year boundaries", () => {
    expect(daysNotice("2026-12-28", "2027-01-04")).toBe(7);
    expect(daysNotice("2026-02-26", "2026-03-04")).toBe(6);
  });

  it("crosses a DST transition without drifting", () => {
    // US DST ends Nov 1 2026 — a naive local-time subtraction yields 6.04 days.
    expect(daysNotice("2026-10-29", "2026-11-04")).toBe(6);
  });

  it("goes negative when booked after the appointment", () => {
    expect(daysNotice("2026-08-10", "2026-08-08")).toBe(-2);
  });

  it("returns null when either date is missing or unparseable", () => {
    expect(daysNotice("", "2026-08-10")).toBeNull();
    expect(daysNotice("2026-08-01", "")).toBeNull();
    expect(daysNotice(null, null)).toBeNull();
    expect(daysNotice("not-a-date", "2026-08-10")).toBeNull();
  });
});

describe("apptDaysNotice", () => {
  it("prefers the database's generated days_notice column", () => {
    expect(apptDaysNotice({ days_notice: 12, scheduled_on: "2026-08-01", appointment_date: "2026-08-10" })).toBe(12);
    expect(apptDaysNotice({ days_notice: 0, scheduled_on: "2026-08-01", appointment_date: "2026-08-10" })).toBe(0);
  });

  it("falls back to computing from the two dates", () => {
    expect(apptDaysNotice({ scheduled_on: "2026-08-01", appointment_date: "2026-08-10" })).toBe(9);
    expect(apptDaysNotice({ days_notice: null, scheduled_on: "2026-08-01", appointment_date: "2026-08-10" })).toBe(9);
  });

  it("returns null with no dates and no generated value", () => {
    expect(apptDaysNotice({ appointment_date: "2026-08-10" })).toBeNull();
    expect(apptDaysNotice(null)).toBeNull();
  });
});
