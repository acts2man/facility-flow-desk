import { describe, it, expect } from "vitest";
import {
  normalizeFilterRange, overlapsRange, thisMonthRange, nextMonthRange,
} from "../unavailability";

const row = (s, e) => ({ starts_on: s, ends_on: e || s });
const f = (from, to) => normalizeFilterRange(from, to);

describe("normalizeFilterRange", () => {
  it("blank = no filter; one date = single day; reversed = swapped", () => {
    expect(f("", "")).toBeNull();
    expect(f("2026-11-14", "")).toEqual({ from: "2026-11-14", to: "2026-11-14" });
    expect(f("", "2026-11-15")).toEqual({ from: "2026-11-15", to: "2026-11-15" });
    expect(f("2026-11-20", "2026-11-10")).toEqual({ from: "2026-11-10", to: "2026-11-20" });
  });
});

describe("overlap rule", () => {
  const r = row("2026-11-14", "2026-11-15");
  it("Nov 14 filter includes Nov 14-15", () => expect(overlapsRange(r, f("2026-11-14", "2026-11-14"))).toBe(true));
  it("Nov 15 filter includes Nov 14-15", () => expect(overlapsRange(r, f("2026-11-15", "2026-11-15"))).toBe(true));
  it("Nov 16 filter excludes Nov 14-15", () => expect(overlapsRange(r, f("2026-11-16", "2026-11-16"))).toBe(false));
  it("Nov 13 filter excludes Nov 14-15", () => expect(overlapsRange(r, f("2026-11-13", "2026-11-13"))).toBe(false));
  it("Nov 30 - Dec 2 includes Nov 29-30 and Dec 2-3", () => {
    const range = f("2026-11-30", "2026-12-02");
    expect(overlapsRange(row("2026-11-29", "2026-11-30"), range)).toBe(true);
    expect(overlapsRange(row("2026-12-02", "2026-12-03"), range)).toBe(true);
    expect(overlapsRange(row("2026-11-28", "2026-11-29"), range)).toBe(false);
    expect(overlapsRange(row("2026-12-03"), range)).toBe(false);
  });
  it("single-date request uses it as start and end; no filter matches all", () => {
    expect(overlapsRange(row("2026-11-14"), f("2026-11-14", ""))).toBe(true);
    expect(overlapsRange(row("2026-11-14"), null)).toBe(true);
  });
});

describe("quick ranges with today = 2026-11-11", () => {
  it("This month / Next month", () => {
    expect(thisMonthRange("2026-11-11")).toEqual({ from: "2026-11-01", to: "2026-11-30" });
    expect(nextMonthRange("2026-11-11")).toEqual({ from: "2026-12-01", to: "2026-12-31" });
  });
  it("rolls over the year and handles short months", () => {
    expect(nextMonthRange("2026-12-15")).toEqual({ from: "2027-01-01", to: "2027-01-31" });
    expect(thisMonthRange("2028-02-10")).toEqual({ from: "2028-02-01", to: "2028-02-29" });
  });
  it("This month catches a Nov 30 - Dec 2 request; Next month does too", () => {
    const r = row("2026-11-30", "2026-12-02");
    expect(overlapsRange(r, thisMonthRange("2026-11-11"))).toBe(true);
    expect(overlapsRange(r, nextMonthRange("2026-11-11"))).toBe(true);
  });
});
