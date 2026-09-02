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
  agingRows,
  agingPastDueTotals,
  AGING_DISPLAY_ORDER,
  periodRange,
  UNATTRIBUTED,
} from "@/lib/collectionsPerformance";

/**
 * A trimmed copy of a real `get_collections_performance()` payload, so the
 * shaping is tested against what Postgres actually returns rather than against
 * an invented shape.
 */
const PAYLOAD = {
  total_recovered: 3483930.48,
  active_cases: 142,
  closed_cases: 190,
  // PAST DUE ONLY — the RPC no longer counts the 'current' bucket here. The old
  // figure was $792,916.88; the 24 not-yet-due cases worth $138,539.14 that made
  // up the difference are reported separately below.
  outstanding_balance: 654377.74,
  not_yet_due_balance: 138539.14,
  not_yet_due_cases: 24,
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
    { person: "Desiree Morales", efforts: 141, cases_touched: 98, calls: 69, emails: 44, promises: 3 },
    { person: "Unattributed", efforts: 42, cases_touched: 40, calls: 18, emails: 14, promises: 1 },
  ],
  past_cadence: [
    { track: "MasterCare", cases: 36, balance: 298858.26 },
    { track: "Private Pay", cases: 37, balance: 98138.71 },
  ],
  // Returned worst-first by the RPC, and NOT in the order the screen renders —
  // the ordering is the client's job, so the fixture deliberately arrives shuffled.
  aging: [
    { bucket: "120+", cases: 41, balance: 402118.55 },
    { bucket: "current", cases: 24, balance: 138539.14 },
    { bucket: "0-30", cases: 30, balance: 92004.11 },
    { bucket: "61-90", cases: 18, balance: 61250.4 },
    { bucket: "31-60", cases: 22, balance: 74882.19 },
    { bucket: "91-120", cases: 7, balance: 24122.49 },
  ],
};

describe("normalizePerformance", () => {
  it("passes a real payload through intact", () => {
    const p = normalizePerformance(PAYLOAD);
    expect(p.active_cases).toBe(142);
    expect(p.outstanding_balance).toBeCloseTo(654377.74, 2);
    expect(p.leaderboard).toHaveLength(2);
    expect(p.past_cadence[0]).toEqual({ track: "MasterCare", cases: 36, balance: 298858.26 });
    expect(p.aging).toHaveLength(6);
  });

  it("keeps past-due and not-yet-due money as two separate figures", () => {
    // The whole point of the RPC change: outstanding_balance is past due only.
    // Adding the not-yet-due side back in reproduces the old $792,916.88 that
    // overstated collectible AR by 21%, so nothing here may combine them.
    const p = normalizePerformance(PAYLOAD);
    expect(p.outstanding_balance).toBeCloseTo(654377.74, 2);
    expect(p.not_yet_due_balance).toBeCloseTo(138539.14, 2);
    expect(p.not_yet_due_cases).toBe(24);
    expect(p.outstanding_balance + p.not_yet_due_balance).toBeCloseTo(792916.88, 2);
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
    expect(p.weekly_recovery).toEqual([]);
    expect(p.leaderboard).toEqual([]);
  });

  it("coerces numerics that arrive as strings", () => {
    const p = normalizePerformance({
      total_recovered: "1234.50",
      outstanding_balance: "0",
      not_yet_due_balance: "138539.14",
      not_yet_due_cases: "24",
      leaderboard: [{ person: "A", efforts: "7", cases_touched: "5", calls: "4", emails: "3", promises: "1" }],
      past_cadence: [{ track: "MasterCare", cases: "2", balance: "10.25" }],
      aging: [{ bucket: "0-30", cases: "3", balance: "45.75" }],
    });
    expect(p.total_recovered).toBe(1234.5);
    expect(p.outstanding_balance).toBe(0);
    expect(p.not_yet_due_balance).toBe(138539.14);
    expect(p.not_yet_due_cases).toBe(24);
    expect(p.leaderboard[0].efforts).toBe(7);
    expect(p.past_cadence[0].balance).toBe(10.25);
    expect(p.aging[0]).toEqual({ bucket: "0-30", cases: 3, balance: 45.75 });
  });

  it("defaults the new aging keys on a payload that predates them", () => {
    // A cached response from before the RPC change must render as zeros, not
    // as undefined figures on the tile.
    const p = normalizePerformance({ outstanding_balance: 500 });
    expect(p.not_yet_due_balance).toBe(0);
    expect(p.not_yet_due_cases).toBe(0);
    expect(p.aging).toEqual([]);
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

describe("agingRows", () => {
  it("orders the buckets youngest debt first, with 'current' last", () => {
    const rows = agingRows(normalizePerformance(PAYLOAD));
    expect(rows.map((r) => r.bucket)).toEqual(["0-30", "31-60", "61-90", "91-120", "120+", "current"]);
  });

  it("orders past-due buckets by AGING_DISPLAY_ORDER, not by the RPC's order", () => {
    // The fixture arrives worst-first; the display order is the reverse, and it
    // is derived from PAST_DUE_BUCKETS so the two cannot drift apart.
    expect(AGING_DISPLAY_ORDER).toEqual(["0-30", "31-60", "61-90", "91-120", "120+"]);
    const rows = agingRows(normalizePerformance(PAYLOAD));
    expect(rows.filter((r) => !r.isCurrent).map((r) => r.bucket)).toEqual(AGING_DISPLAY_ORDER);
  });

  it("flags the 'current' row so it can be rendered apart from the past-due ladder", () => {
    const rows = agingRows(normalizePerformance(PAYLOAD));
    expect(rows.filter((r) => r.isCurrent)).toHaveLength(1);
    const current = rows.at(-1);
    expect(current).toMatchObject({ bucket: "current", label: "Current", cases: 24, isCurrent: true });
    expect(current.balance).toBeCloseTo(138539.14, 2);
  });

  it("carries the shared aging label for each bucket", () => {
    const rows = agingRows(normalizePerformance(PAYLOAD));
    expect(rows.map((r) => r.label)).toEqual(["0-30", "31-60", "61-90", "91-120", "120+", "Current"]);
  });

  it("keeps 'current' last even when it is the only bucket the RPC returned", () => {
    const rows = agingRows(normalizePerformance({ aging: [{ bucket: "current", cases: 24, balance: 138539.14 }] }));
    expect(rows).toHaveLength(1);
    expect(rows[0].isCurrent).toBe(true);
  });

  it("does not invent zero rows for buckets the RPC omitted", () => {
    // An absent bucket means the RPC reported nothing there; padding the table
    // with $0 rows would claim knowledge the payload never carried.
    const rows = agingRows(normalizePerformance({ aging: [{ bucket: "120+", cases: 3, balance: 900 }] }));
    expect(rows.map((r) => r.bucket)).toEqual(["120+"]);
  });

  it("sorts an unrecognized bucket after the known ones but before 'current'", () => {
    const rows = agingRows(
      normalizePerformance({
        aging: [
          { bucket: "current", cases: 1, balance: 10 },
          { bucket: "180+", cases: 2, balance: 20 },
          { bucket: "0-30", cases: 3, balance: 30 },
        ],
      })
    );
    expect(rows.map((r) => r.bucket)).toEqual(["0-30", "180+", "current"]);
    expect(rows[1].isCurrent).toBe(false);
  });

  it("labels a row the RPC returned with no bucket rather than rendering blank", () => {
    const rows = agingRows(normalizePerformance({ aging: [{ cases: 2, balance: 5 }] }));
    expect(rows[0]).toMatchObject({ bucket: "unbucketed", label: "Unbucketed", isCurrent: false });
  });

  it("is empty for a missing or malformed aging array", () => {
    expect(agingRows(null)).toEqual([]);
    expect(agingRows({})).toEqual([]);
    expect(agingRows({ aging: "nope" })).toEqual([]);
  });
});

describe("agingPastDueTotals", () => {
  it("totals the past-due buckets and reconciles with outstanding_balance", () => {
    const p = normalizePerformance(PAYLOAD);
    const totals = agingPastDueTotals(p);
    expect(totals.cases).toBe(118);
    expect(totals.balance).toBeCloseTo(p.outstanding_balance, 2);
  });

  it("excludes 'current' — the not-yet-due money is never folded into past due", () => {
    const p = normalizePerformance(PAYLOAD);
    const totals = agingPastDueTotals(p);
    expect(totals.cases).toBe(p.active_cases - p.not_yet_due_cases);
    expect(totals.balance).not.toBeCloseTo(p.outstanding_balance + p.not_yet_due_balance, 2);
  });

  it("is zeroed when everything open is still current", () => {
    const totals = agingPastDueTotals(
      normalizePerformance({ aging: [{ bucket: "current", cases: 24, balance: 138539.14 }] })
    );
    expect(totals).toEqual({ cases: 0, balance: 0 });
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
