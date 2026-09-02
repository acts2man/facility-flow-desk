import { describe, it, expect } from "vitest";
import {
  addDaysISO,
  diffDaysISO,
  dowOfISO,
  indexCadenceByTrack,
  trackLabel,
  agesByDueDate,
  isWeeklyReportDay,
  dowLabel,
  formatLadder,
} from "@/lib/collectionsCadence";

// The five live rows of public.collections_cadence, verbatim.
const CADENCE_ROWS = [
  { track: "private_pay",  label: "Private Pay",             sort_order: 10, pre_due_days: [7, 3, 1], pre_due_days_manual: [7, 3, 1], post_due_days: [1, 7, 14, 30], repeat_interval_days: 14,   contact_floor_days: 0,  weekly_report_dow: null, age_by_due_date: true,  enabled: true },
  { track: "program_fast", label: "Program payers - fast",   sort_order: 20, pre_due_days: null,      pre_due_days_manual: null,      post_due_days: [14],           repeat_interval_days: 14,   contact_floor_days: 14, weekly_report_dow: null, age_by_due_date: true,  enabled: true },
  { track: "program_slow", label: "Program payers - claims", sort_order: 30, pre_due_days: null,      pre_due_days_manual: null,      post_due_days: [45],           repeat_interval_days: 14,   contact_floor_days: 45, weekly_report_dow: null, age_by_due_date: true,  enabled: true },
  { track: "mastercare",   label: "MasterCare",              sort_order: 40, pre_due_days: null,      pre_due_days_manual: null,      post_due_days: [45],           repeat_interval_days: 14,   contact_floor_days: 45, weekly_report_dow: 5,    age_by_due_date: false, enabled: true },
  { track: "excluded",     label: "Not collected",           sort_order: 90, pre_due_days: null,      pre_due_days_manual: null,      post_due_days: null,           repeat_interval_days: null, contact_floor_days: 0,  weekly_report_dow: null, age_by_due_date: true,  enabled: true },
];

const BY_TRACK = indexCadenceByTrack(CADENCE_ROWS);

describe("ISO date helpers", () => {
  it("adds days across a month boundary without timezone drift", () => {
    expect(addDaysISO("2026-01-31", 1)).toBe("2026-02-01");
    expect(addDaysISO("2026-03-01", -1)).toBe("2026-02-28");
    expect(addDaysISO("2026-12-31", 1)).toBe("2027-01-01");
  });

  it("survives a DST transition (Mar 8 2026, US spring forward)", () => {
    // A local-time implementation returns 23h and truncates to the same day.
    expect(addDaysISO("2026-03-07", 1)).toBe("2026-03-08");
    expect(diffDaysISO("2026-03-09", "2026-03-07")).toBe(2);
  });

  it("diffs in whole days, signed", () => {
    expect(diffDaysISO("2026-09-02", "2026-08-30")).toBe(3);
    expect(diffDaysISO("2026-08-30", "2026-09-02")).toBe(-3);
    expect(diffDaysISO(null, "2026-09-02")).toBeNull();
  });

  it("returns null rather than an Invalid Date for junk", () => {
    expect(addDaysISO("", 1)).toBeNull();
    expect(addDaysISO("not-a-date", 1)).toBeNull();
    expect(dowOfISO("nope")).toBeNull();
  });

  it("reads day-of-week the way weekly_report_dow numbers it (0=Sunday)", () => {
    // 2026-09-04 is a Friday.
    expect(dowOfISO("2026-09-04")).toBe(5);
    expect(dowOfISO("2026-09-06")).toBe(0);
  });
});

describe("indexCadenceByTrack", () => {
  it("keys the enabled rows by track", () => {
    expect(Object.keys(BY_TRACK).sort()).toEqual([
      "excluded", "mastercare", "private_pay", "program_fast", "program_slow",
    ]);
    expect(BY_TRACK.private_pay.post_due_days).toEqual([1, 7, 14, 30]);
  });

  it("drops disabled rows and rows with no track", () => {
    const map = indexCadenceByTrack([
      { track: "private_pay", enabled: false },
      { track: null, enabled: true },
      { track: "mastercare", enabled: true },
    ]);
    expect(Object.keys(map)).toEqual(["mastercare"]);
  });

  it("treats a row with no `enabled` column as enabled", () => {
    expect(Object.keys(indexCadenceByTrack([{ track: "private_pay" }]))).toEqual(["private_pay"]);
  });
});

describe("trackLabel — never render a raw track key", () => {
  it("resolves the cadence label", () => {
    expect(trackLabel("mastercare", BY_TRACK)).toBe("MasterCare");
    expect(trackLabel("program_slow", BY_TRACK)).toBe("Program payers - claims");
  });

  it("falls back to the key when the cadence table is unreadable (RLS)", () => {
    // A non-finance reader gets [] from collections_cadence. An unresolved key
    // still beats a blank cell.
    expect(trackLabel("mastercare", {})).toBe("mastercare");
  });

  it("says so when there is no track at all", () => {
    expect(trackLabel(null, BY_TRACK)).toBe("No track");
    expect(trackLabel("", BY_TRACK)).toBe("No track");
  });
});

describe("agesByDueDate — the aging-badge gate", () => {
  it("is false for MasterCare, true for every other live track", () => {
    expect(agesByDueDate(BY_TRACK.mastercare)).toBe(false);
    expect(agesByDueDate(BY_TRACK.private_pay)).toBe(true);
    expect(agesByDueDate(BY_TRACK.program_slow)).toBe(true);
  });

  it("defaults to true when no cadence row is readable", () => {
    expect(agesByDueDate(null)).toBe(true);
  });
});

describe("isWeeklyReportDay", () => {
  it("is true only on the track's weekly_report_dow", () => {
    expect(isWeeklyReportDay(BY_TRACK.mastercare, "2026-09-04")).toBe(true);  // Friday
    expect(isWeeklyReportDay(BY_TRACK.mastercare, "2026-09-03")).toBe(false); // Thursday
  });

  it("is false for a track with no batch day", () => {
    expect(isWeeklyReportDay(BY_TRACK.private_pay, "2026-09-04")).toBe(false);
    expect(isWeeklyReportDay(null, "2026-09-04")).toBe(false);
  });
});

describe("dowLabel", () => {
  it("names the batch day", () => {
    expect(dowLabel(5)).toBe("Friday");
    expect(dowLabel(0)).toBe("Sunday");
  });

  it("returns null for no day and for junk", () => {
    expect(dowLabel(null)).toBeNull();
    expect(dowLabel(7)).toBeNull();
    expect(dowLabel("x")).toBeNull();
  });
});

describe("formatLadder", () => {
  it("reads a ladder as prose", () => {
    expect(formatLadder([7, 3, 1], "before due")).toBe("7, 3 and 1 days before due");
    expect(formatLadder([1, 7, 14, 30], "past due")).toBe("1, 7, 14 and 30 days past due");
  });

  it("handles a one-rung ladder and a one-day rung", () => {
    expect(formatLadder([14], "past due")).toBe("14 days past due");
    expect(formatLadder([1], "past due")).toBe("1 day past due");
  });

  it("returns null for an absent ladder so the caller can omit the line", () => {
    expect(formatLadder(null)).toBeNull();
    expect(formatLadder([])).toBeNull();
  });
});
