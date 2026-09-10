import { describe, it, expect } from "vitest";
import {
  normalizePerformance,
  EMPTY_PERFORMANCE,
  formatDayLabel,
  formatWeekLabel,
  weeklySeries,
  outcomeLabel,
  outcomeSlices,
  pastCadenceTotals,
  periodRange,
  UNATTRIBUTED,
} from "@/lib/collectionsPerformance";

/**
 * A trimmed copy of a real `get_collections_performance()` payload, so the
 * shaping is tested against what Postgres actually returns rather than against
 * an invented shape.
 */
const PAYLOAD = {
  total_recovered: 17897.0,
  recovered_count: 14,
  attribution_days: 21,
  active_cases: 142,
  closed_cases: 190,
  outstanding_balance: 792916.88,
  total_efforts: 192,
  cases_touched: 125,
  weekly_recovery: [
    { week: "2026-08-10", amount: 1312924.2 },
    { week: "2026-08-17", amount: 1131562.73 },
  ],
  outcomes: [
    { outcome: "no_answer", count: 95 },
    { outcome: "payment_promised", count: 4 },
  ],
  leaderboard: [
    { person: "Desiree Morales", efforts: 141, cases_touched: 98, calls: 69, emails: 44, statements: 21, promises: 3 },
    { person: "Unattributed", efforts: 42, cases_touched: 40, calls: 18, emails: 14, statements: 0, promises: 1 },
  ],
  past_cadence: [
    { track: "MasterCare", cases: 36, balance: 298858.26 },
    { track: "Private Pay", cases: 37, balance: 98138.71 },
  ],
  promises: {
    keep_rate: 0.62,
    kept: 8,
    kept_late: 3,
    partial: 2,
    broken: 4,
    broken_amount: 15200.5,
    pending: 5,
  },
};

describe("normalizePerformance", () => {
  it("passes a real payload through intact", () => {
    const p = normalizePerformance(PAYLOAD);
    expect(p.active_cases).toBe(142);
    expect(p.outstanding_balance).toBeCloseTo(792916.88, 2);
    expect(p.leaderboard).toHaveLength(2);
    expect(p.past_cadence[0]).toEqual({ track: "MasterCare", cases: 36, balance: 298858.26 });
  });

  it("carries the recovered count and attribution window", () => {
    const p = normalizePerformance(PAYLOAD);
    expect(p.total_recovered).toBe(17897);
    expect(p.recovered_count).toBe(14);
    expect(p.attribution_days).toBe(21);
  });

  it("carries per-person statements distinct from calls and emails", () => {
    const p = normalizePerformance(PAYLOAD);
    const row = p.leaderboard[0];
    expect(row.statements).toBe(21);
    expect(row.calls).toBe(69);
    expect(row.emails).toBe(44);
    // Statements are never folded into calls or emails.
    expect(row.statements).not.toBe(row.calls);
  });

  it("reads promise outcomes nested under a promises key", () => {
    const p = normalizePerformance(PAYLOAD);
    expect(p.promises).toEqual({
      keep_rate: 0.62, kept: 8, kept_late: 3, partial: 2, broken: 4, broken_amount: 15200.5, pending: 5,
    });
    // kept_late is tracked apart from kept — honoured late is not honoured on time.
    expect(p.promises.kept_late).not.toBe(p.promises.kept);
  });

  it("also reads promise outcomes when the RPC returns them flat at the top level", () => {
    const p = normalizePerformance({ keep_rate: 0.5, kept: 4, kept_late: 1, partial: 0, broken: 2, broken_amount: 900, pending: 3 });
    expect(p.promises).toEqual({
      keep_rate: 0.5, kept: 4, kept_late: 1, partial: 0, broken: 2, broken_amount: 900, pending: 3,
    });
  });

  it("returns the zeroed shape for null / non-object results", () => {
    for (const bad of [null, undefined, "nope", 42, []]) {
      expect(normalizePerformance(bad)).toEqual(EMPTY_PERFORMANCE);
    }
  });

  it("defaults missing keys instead of yielding undefined", () => {
    const p = normalizePerformance({ active_cases: 3 });
    expect(p.active_cases).toBe(3);
    expect(p.total_recovered).toBe(0);
    expect(p.recovered_count).toBe(0);
    expect(p.attribution_days).toBe(0);
    expect(p.weekly_recovery).toEqual([]);
    expect(p.leaderboard).toEqual([]);
    expect(p.promises).toEqual(EMPTY_PERFORMANCE.promises);
  });

  it("coerces numerics that arrive as strings", () => {
    const p = normalizePerformance({
      total_recovered: "1234.50",
      outstanding_balance: "0",
      leaderboard: [{ person: "A", efforts: "7", cases_touched: "5", calls: "4", emails: "3", promises: "1" }],
      past_cadence: [{ track: "MasterCare", cases: "2", balance: "10.25" }],
    });
    expect(p.total_recovered).toBe(1234.5);
    expect(p.outstanding_balance).toBe(0);
    expect(p.leaderboard[0].efforts).toBe(7);
    expect(p.past_cadence[0].balance).toBe(10.25);
  });

  it("keeps the Unattributed bucket — it is real data, not a gap to hide", () => {
    const p = normalizePerformance(PAYLOAD);
    const row = p.leaderboard.find((l) => l.person === UNATTRIBUTED);
    expect(row).toBeDefined();
    expect(row.efforts).toBe(42);
  });

  it("names a leaderboard row with no person as Unattributed", () => {
    const p = normalizePerformance({ leaderboard: [{ person: "", efforts: 2 }] });
    expect(p.leaderboard[0].person).toBe(UNATTRIBUTED);
  });
});

describe("formatDayLabel", () => {
  it("labels an ISO date in UTC, never shifting a day west of Greenwich", () => {
    expect(formatDayLabel("2026-08-10")).toBe("Aug 10");
    expect(formatDayLabel("2026-01-01")).toBe("Jan 1");
    expect(formatDayLabel("2026-12-31", { withYear: true })).toBe("Dec 31, 2026");
  });

  it("returns the input unchanged when it is not a date", () => {
    expect(formatDayLabel("")).toBe("");
    expect(formatDayLabel(null)).toBe("");
    expect(formatDayLabel("not-a-date")).toBe("not-a-date");
  });

  it("formatWeekLabel is the no-year day label", () => {
    expect(formatWeekLabel("2026-08-17")).toBe("Aug 17");
  });
});

describe("weeklySeries", () => {
  it("labels each week and preserves the RPC's order", () => {
    expect(weeklySeries(normalizePerformance(PAYLOAD))).toEqual([
      { week: "Aug 10", amount: 1312924.2 },
      { week: "Aug 17", amount: 1131562.73 },
    ]);
  });

  it("is empty for a missing series", () => {
    expect(weeklySeries(null)).toEqual([]);
    expect(weeklySeries({})).toEqual([]);
  });
});

describe("outcomeLabel / outcomeSlices", () => {
  it("labels the outcomes LogContactDialog actually writes", () => {
    expect(outcomeLabel("payment_promised")).toBe("Payment promised");
    expect(outcomeLabel("spoke_to_rp")).toBe("Spoke to contact");
    expect(outcomeLabel("unrecorded")).toBe("Not recorded");
    expect(outcomeLabel(null)).toBe("Not recorded");
  });

  it("humanizes an outcome value it has never seen", () => {
    expect(outcomeLabel("sent_to_agency")).toBe("Sent to agency");
  });

  it("builds colored slices and drops empty buckets", () => {
    const slices = outcomeSlices(
      normalizePerformance({ outcomes: [{ outcome: "no_answer", count: 95 }, { outcome: "refused", count: 0 }] })
    );
    expect(slices).toHaveLength(1);
    expect(slices[0]).toMatchObject({ key: "no_answer", name: "No answer", value: 95 });
    expect(slices[0].color).toMatch(/^#/);
  });
});

describe("pastCadenceTotals", () => {
  it("totals cases and balance across tracks", () => {
    expect(pastCadenceTotals(normalizePerformance(PAYLOAD))).toEqual({
      cases: 73,
      balance: 298858.26 + 98138.71,
    });
  });

  it("is zeroed when nothing is past cadence", () => {
    expect(pastCadenceTotals({ past_cadence: [] })).toEqual({ cases: 0, balance: 0 });
    expect(pastCadenceTotals(null)).toEqual({ cases: 0, balance: 0 });
  });
});

describe("periodRange", () => {
  // Built from a Pacific 'today' string — never from new Date() getters, which
  // read the browser's timezone and can name the wrong month (CLAUDE.md rule 10).
  it("month to date starts on the 1st of the Pacific month", () => {
    expect(periodRange("mtd", "2026-09-02")).toEqual({ start: "2026-09-01", end: "2026-09-02" });
  });

  it("year to date starts on Jan 1", () => {
    expect(periodRange("ytd", "2026-09-02")).toEqual({ start: "2026-01-01", end: "2026-09-02" });
  });

  it("handles the first day of a month and of a year", () => {
    expect(periodRange("mtd", "2026-01-01")).toEqual({ start: "2026-01-01", end: "2026-01-01" });
    expect(periodRange("ytd", "2026-01-01")).toEqual({ start: "2026-01-01", end: "2026-01-01" });
  });

  it("degenerates safely on a malformed today", () => {
    expect(periodRange("mtd", "")).toEqual({ start: "", end: "" });
  });
});
