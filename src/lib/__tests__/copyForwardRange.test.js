import { describe, it, expect } from "vitest";
import {
  COPY_RANGE,
  DEFAULT_COPY_RANGE,
  copyForwardWindows,
  inclusiveDays,
  formatDayISO,
  formatDayList,
  groupConflictsByStaff,
  describeSkippedConflicts,
} from "@/lib/copyForwardRange";

// The live period from the report: Aug 22 – Sep 4, previous period Aug 8 – Aug 21.
const PERIOD = { period_start: "2026-08-22", period_end: "2026-09-04" };

describe("copyForwardWindows", () => {
  it("defaults to the whole pay period — today's behaviour, unchanged", () => {
    expect(DEFAULT_COPY_RANGE).toBe(COPY_RANGE.PERIOD);
    expect(copyForwardWindows(PERIOD)).toMatchObject({
      span: 14,
      sourceStart: "2026-08-08",
      sourceEnd: "2026-08-21",
      targetStart: "2026-08-22",
      targetEnd: "2026-09-04",
    });
  });

  it("'week' copies the most recent 7 days of the source period into the first 7 of the board period", () => {
    expect(copyForwardWindows(PERIOD, COPY_RANGE.WEEK)).toMatchObject({
      span: 7,
      sourceStart: "2026-08-15",
      sourceEnd: "2026-08-21",
      targetStart: "2026-08-22",
      targetEnd: "2026-08-28",
    });
  });

  it("both ranges keep an offset equal to their own span, so shifts land on the right day", () => {
    const wk = copyForwardWindows(PERIOD, COPY_RANGE.WEEK);
    const pd = copyForwardWindows(PERIOD, COPY_RANGE.PERIOD);
    expect(inclusiveDays(wk.sourceStart, wk.sourceEnd)).toBe(7);
    expect(inclusiveDays(wk.targetStart, wk.targetEnd)).toBe(7);
    expect(inclusiveDays(pd.sourceStart, pd.sourceEnd)).toBe(14);
    expect(inclusiveDays(pd.targetStart, pd.targetEnd)).toBe(14);
  });

  it("the target never leaves the period on the board — a short period clamps the week option", () => {
    const short = { period_start: "2026-08-22", period_end: "2026-08-26" }; // 5 days
    const wk = copyForwardWindows(short, COPY_RANGE.WEEK);
    expect(wk.span).toBe(5);
    expect(wk.targetEnd).toBe("2026-08-26");
    expect(wk.targetEnd <= short.period_end).toBe(true);
  });

  it("crosses a month and a year boundary without slipping a day", () => {
    const nyPeriod = { period_start: "2027-01-02", period_end: "2027-01-15" };
    expect(copyForwardWindows(nyPeriod, COPY_RANGE.WEEK)).toMatchObject({
      sourceStart: "2026-12-26",
      sourceEnd: "2027-01-01",
      targetStart: "2027-01-02",
      targetEnd: "2027-01-08",
    });
  });

  it("returns null before the period has loaded", () => {
    expect(copyForwardWindows(null)).toBeNull();
    expect(copyForwardWindows({ period_start: "2026-08-22" })).toBeNull();
  });
});

describe("day formatting", () => {
  it("renders a YYYY-MM-DD as its own calendar day (never the day before)", () => {
    expect(formatDayISO("2026-08-22")).toBe("Aug 22");
    expect(formatDayISO("2027-01-01")).toBe("Jan 1");
  });

  it("names the month once per run and again when the run crosses one", () => {
    expect(formatDayList(["2026-08-24", "2026-08-22", "2026-08-23"])).toBe("Aug 22, 23, 24");
    expect(formatDayList(["2026-08-31", "2026-09-01"])).toBe("Aug 31, Sep 1");
    expect(formatDayList([])).toBe("");
  });
});

describe("skipped-conflict report", () => {
  const nameFor = (c) => ({ st1: "Siteri Senitirau", st2: "Kirk Campbell" }[c.staff_id]);
  // The verification case: six conflicting shifts, two caregivers, three days each.
  const conflicts = [
    { staff_id: "st1", service_date: "2026-08-22", reason: "not_available" },
    { staff_id: "st1", service_date: "2026-08-23", reason: "not_available" },
    { staff_id: "st1", service_date: "2026-08-24", reason: "not_available" },
    { staff_id: "st2", service_date: "2026-08-22", reason: "personal" },
    { staff_id: "st2", service_date: "2026-08-23", reason: "personal" },
    { staff_id: "st2", service_date: "2026-08-24", reason: "personal" },
  ];

  it("groups six shifts into one named line per caregiver", () => {
    const groups = groupConflictsByStaff(conflicts, nameFor);
    expect(groups).toHaveLength(2);
    expect(groups.map((g) => g.name)).toEqual(["Kirk Campbell", "Siteri Senitirau"]); // alphabetical
    expect(groups.find((g) => g.name === "Siteri Senitirau").dates)
      .toEqual(["2026-08-22", "2026-08-23", "2026-08-24"]);
  });

  it("names who was left off, which days, and why", () => {
    expect(describeSkippedConflicts(conflicts, nameFor, (r) => r)).toEqual([
      "Kirk Campbell — Aug 22, 23, 24 — acknowledged unavailable (personal)",
      "Siteri Senitirau — Aug 22, 23, 24 — acknowledged unavailable (not_available)",
    ]);
  });

  it("falls back to the raw spreadsheet name for an unlinked row", () => {
    const lines = describeSkippedConflicts(
      [{ staff_id: null, source_name: "S. Senitirau", service_date: "2026-08-22", reason: null }],
      () => null,
    );
    expect(lines).toEqual(["S. Senitirau — Aug 22 — acknowledged unavailable"]);
  });

  it("is empty when nothing was skipped", () => {
    expect(describeSkippedConflicts([], nameFor)).toEqual([]);
  });
});
