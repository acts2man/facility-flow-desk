import { describe, it, expect } from "vitest";
import {
  formatRate,
  formatRateHistoryTimestamp,
  rateChangeKind,
  rateTypeLabel,
  toRateNumber,
} from "../rateHistoryFormat";

// The Rate History panel reads get_billing_rate_history() over PostgREST.
// Two properties of that payload have burned this codebase before and are the
// reason these helpers exist:
//   1. timestamptz comes back with a NEGATIVE offset ("…-07:00"), not a "Z".
//      Any "append Z unless it ends in Z / contains +" guard corrupts it.
//   2. numeric comes back as a STRING ("5459.80"), so direction must be
//      compared numerically, never lexically.
describe("formatRateHistoryTimestamp", () => {
  it("renders a Pacific-offset timestamp in Pacific wall-clock time", () => {
    expect(formatRateHistoryTimestamp("2026-07-30T09:12:00-07:00")).toBe("Jul 30, 2026 9:12 AM");
  });

  it("handles the PST (winter) offset", () => {
    expect(formatRateHistoryTimestamp("2026-01-15T23:45:00-08:00")).toBe("Jan 15, 2026 11:45 PM");
  });

  it("converts a UTC instant to Pacific rather than printing it raw", () => {
    // 16:12 UTC is 09:12 PDT — same instant as the first case.
    expect(formatRateHistoryTimestamp("2026-07-30T16:12:00+00:00")).toBe("Jul 30, 2026 9:12 AM");
    // Late-evening UTC belongs to the PREVIOUS Pacific day.
    expect(formatRateHistoryTimestamp("2026-07-31T04:59:00Z")).toBe("Jul 30, 2026 9:59 PM");
  });

  it("accepts the raw Postgres text form (space separator, bare-hour offset)", () => {
    expect(formatRateHistoryTimestamp("2026-07-21 08:51:54.752991-07")).toBe("Jul 21, 2026 8:51 AM");
  });

  it("returns an em dash for missing or unparseable values", () => {
    expect(formatRateHistoryTimestamp(null)).toBe("—");
    expect(formatRateHistoryTimestamp("")).toBe("—");
    expect(formatRateHistoryTimestamp("not a date")).toBe("—");
  });
});

describe("toRateNumber / formatRate", () => {
  it("parses numeric-as-string", () => {
    expect(toRateNumber("5459.80")).toBe(5459.8);
    expect(toRateNumber(6500)).toBe(6500);
  });

  it("treats null/empty as absent, not zero", () => {
    expect(toRateNumber(null)).toBeNull();
    expect(toRateNumber("")).toBeNull();
    expect(toRateNumber(undefined)).toBeNull();
    expect(formatRate(null)).toBe("—");
  });

  it("always formats to 2 decimals", () => {
    expect(formatRate("5459.8")).toBe("$5,459.80");
    expect(formatRate(6500)).toBe("$6,500.00");
    expect(formatRate("0")).toBe("$0.00");
  });
});

describe("rateTypeLabel", () => {
  it("maps the two known rate types", () => {
    expect(rateTypeLabel("monthly")).toBe("/mo");
    expect(rateTypeLabel("daily")).toBe("/day");
  });

  it("passes an unknown type through instead of hiding it", () => {
    expect(rateTypeLabel("weekly")).toBe("weekly");
    expect(rateTypeLabel(null)).toBe("—");
  });
});

describe("rateChangeKind", () => {
  it("calls an insert a 'set'", () => {
    expect(rateChangeKind({ action: "insert", old_rate: null, new_rate: "6500.00" })).toBe("set");
  });

  it("calls an update from nothing a 'set' too", () => {
    expect(rateChangeKind({ action: "update", old_rate: null, new_rate: "6500.00" })).toBe("set");
  });

  it("compares numerically, not lexically", () => {
    // "5459.80" < "5459.7" as strings — the trap this guards.
    expect(rateChangeKind({ action: "update", old_rate: "5459.70", new_rate: "5459.80" })).toBe("up");
    expect(rateChangeKind({ action: "update", old_rate: "5459.80", new_rate: "5459.70" })).toBe("down");
  });

  it("is flat when the rate did not move", () => {
    expect(rateChangeKind({ action: "update", old_rate: "6500.00", new_rate: "6500" })).toBe("flat");
  });

  it("is 'none' when no rate was recorded at all", () => {
    expect(rateChangeKind({ action: "insert", old_rate: null, new_rate: null })).toBe("none");
  });
});
