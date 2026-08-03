import { describe, it, expect } from "vitest";
import {
  HANDOVER_NOTE_PREFIX,
  hmToMinutes,
  minutesToHm,
  fmt12,
  relativeMinutes,
  windowSpan,
  handoverNoteLine,
  isHandoverNote,
  stripHandoverNote,
  applyHandoverNote,
  breakCountForSpan,
  proposeBreaks,
  validateHandoverTime,
  validateBreaks,
  handoverPlan,
} from "@/lib/partialDayHandover";
import { evaluateShiftHours, siblingCoverage } from "@/lib/schedulingIssues";

// The real incident this feature exists for: Sat Aug 1 2026, Home 10.
// Merelisoni 7:00 AM–5:00 PM, Gabriela 5:00 PM–6:59 AM next day.
const DAY_START = "07:00";
const DAY_END = "06:59";
const HANDOVER = "17:00";

describe("time helpers", () => {
  it("parses and formats wall-clock times", () => {
    expect(hmToMinutes("17:00")).toBe(1020);
    expect(hmToMinutes("06:59:00")).toBe(419);
    expect(hmToMinutes("nonsense")).toBeNull();
    expect(minutesToHm(1020)).toBe("17:00");
    expect(minutesToHm(1500)).toBe("01:00"); // wraps past midnight
    expect(fmt12("17:00")).toBe("5:00 PM");
    expect(fmt12("00:30")).toBe("12:30 AM");
  });

  it("measures forward from the day start across midnight", () => {
    expect(relativeMinutes(DAY_START, "17:00")).toBe(600);
    expect(relativeMinutes(DAY_START, "03:00")).toBe(1200);
    expect(windowSpan(DAY_START, DAY_END)).toBe(1439); // the live-in day
    expect(windowSpan("07:00", "07:00")).toBe(1440); // never zero
  });
});

describe("the audit note", () => {
  it("writes the required prefix, time, and reason", () => {
    const line = handoverNoteLine(HANDOVER, "brought in urgently, nobody else available");
    expect(line).toBe(
      "PARTIAL DAY / HANDOVER at 5:00 PM — brought in urgently, nobody else available",
    );
    expect(line.startsWith(HANDOVER_NOTE_PREFIX)).toBe(true);
    expect(isHandoverNote(line)).toBe(true);
  });

  it("keeps any existing note and never stacks handover lines", () => {
    const first = applyHandoverNote("PTO OVERRIDE: covering a call-out", HANDOVER, "urgent cover");
    expect(first).toBe(
      "PARTIAL DAY / HANDOVER at 5:00 PM — urgent cover\nPTO OVERRIDE: covering a call-out",
    );
    // Re-running the action replaces the handover line, keeps the rest.
    const second = applyHandoverNote(first, "18:30", "corrected time");
    expect(second).toBe(
      "PARTIAL DAY / HANDOVER at 6:30 PM — corrected time\nPTO OVERRIDE: covering a call-out",
    );
    expect(second.split("\n").filter((l) => l.startsWith(HANDOVER_NOTE_PREFIX))).toHaveLength(1);
    expect(stripHandoverNote(second)).toBe("PTO OVERRIDE: covering a call-out");
  });
});

describe("break proposals stay inside the caregiver's real hours", () => {
  it("gives a 10-hour day leg two breaks and a ~14-hour night three", () => {
    expect(breakCountForSpan(600, 3)).toBe(2);
    expect(breakCountForSpan(839, 3)).toBe(3);
    expect(breakCountForSpan(60, 3)).toBe(0); // no room
  });

  it("respects the home's configured break_count", () => {
    expect(proposeBreaks(DAY_START, HANDOVER, 1)).toHaveLength(1);
    expect(proposeBreaks(DAY_START, HANDOVER, 3)).toHaveLength(2);
  });

  it("never shows a 5 PM–7 AM caregiver a morning break", () => {
    const night = proposeBreaks(HANDOVER, DAY_END, 3);
    expect(night.length).toBeGreaterThan(0);
    expect(validateBreaks(night, HANDOVER, DAY_END)).toBeNull();
    // Every proposed break sits inside 5:00 PM → 6:59 AM, measured forward.
    night.forEach((b) => {
      const rel = relativeMinutes(HANDOVER, b.start);
      expect(rel).toBeGreaterThanOrEqual(0);
      expect(rel + 60).toBeLessThanOrEqual(windowSpan(HANDOVER, DAY_END));
    });
    // Specifically: nothing that would read as 9:00 AM.
    expect(night.some((b) => b.start === "09:00")).toBe(false);
  });

  it("proposes day breaks inside the day leg", () => {
    const day = proposeBreaks(DAY_START, HANDOVER, 3);
    expect(validateBreaks(day, DAY_START, HANDOVER)).toBeNull();
    day.forEach((b) => {
      expect(hmToMinutes(b.start)).toBeGreaterThanOrEqual(hmToMinutes(DAY_START));
      expect(hmToMinutes(b.end)).toBeLessThanOrEqual(hmToMinutes(HANDOVER));
    });
  });
});

describe("validation", () => {
  it("rejects a handover at either end of the day", () => {
    expect(validateHandoverTime("07:00", DAY_START, DAY_END)).toMatch(/start of the day/);
    expect(validateHandoverTime("06:59", DAY_START, DAY_END)).toMatch(/end of the day/);
    expect(validateHandoverTime("17:00", DAY_START, DAY_END)).toBeNull();
    expect(validateHandoverTime("03:00", DAY_START, DAY_END)).toBeNull(); // after midnight is fine
  });

  it("rejects a break outside the caregiver's hours", () => {
    // A 9:00 AM break for the caregiver who worked 5 PM–7 AM: the exact bug.
    expect(validateBreaks([{ start: "09:00", end: "10:00" }], HANDOVER, DAY_END))
      .toMatch(/runs past the end of this caregiver's hours/);
    expect(validateBreaks([{ start: "19:00", end: "20:00" }], HANDOVER, DAY_END)).toBeNull();
  });

  it("rejects overlapping and backwards breaks", () => {
    expect(validateBreaks([{ start: "13:00", end: "12:00" }], DAY_START, HANDOVER))
      .toMatch(/ends before it starts/);
    expect(validateBreaks(
      [{ start: "09:00", end: "10:30" }, { start: "10:00", end: "11:00" }],
      DAY_START, HANDOVER,
    )).toMatch(/overlap each other/);
  });
});

describe("the plan — Aug 1, Home 10", () => {
  const plan = handoverPlan({ dayStartHM: DAY_START, dayEndHM: DAY_END, handoverHM: HANDOVER });

  it("divides the day at the handover, with no gap and no overlap", () => {
    expect(plan.first.startHM).toBe("07:00");
    expect(plan.first.endHM).toBe("17:00");
    expect(plan.second.startHM).toBe("17:00");
    expect(plan.second.endHM).toBe("06:59");
    // Contiguous: the second starts exactly where the first ends.
    expect(plan.second.startOffset).toBe(plan.first.endOffset);
    // Together they are the whole day, no more and no less.
    expect(plan.first.spanMinutes + plan.second.spanMinutes).toBe(windowSpan(DAY_START, DAY_END));
  });

  it("labels both legs with their real hours", () => {
    expect(plan.first.label).toBe("7:00 AM–5:00 PM");
    expect(plan.second.label).toBe("5:00 PM–6:59 AM");
  });

  it("returns null rather than a nonsense division", () => {
    expect(handoverPlan({ dayStartHM: DAY_START, dayEndHM: DAY_END, handoverHM: "07:00" })).toBeNull();
  });
});

describe("the board reads a handover as a divided day, not an uncovered home", () => {
  // The two rows exactly as applyPartialDayHandover writes them (Pacific: PDT,
  // UTC-7, on Aug 1 2026).
  const first = {
    id: "a", service_date: "2026-08-01",
    shift_start: "2026-08-01T14:00:00.000Z", // 07:00 PT
    shift_end: "2026-08-02T00:00:00.000Z", // 17:00 PT
  };
  const second = {
    id: "b", service_date: "2026-08-01",
    shift_start: "2026-08-02T00:00:00.000Z", // 17:00 PT
    shift_end: "2026-08-02T13:59:00.000Z", // 06:59 PT next day
  };
  const cell = [first, second];

  it("shows each caregiver's ACTUAL hours on both chips", () => {
    const a = evaluateShiftHours(first, siblingCoverage(first, cell));
    const b = evaluateShiftHours(second, siblingCoverage(second, cell));
    expect(a.spanLabel).toBe("7:00 AM–5:00 PM");
    expect(b.spanLabel).toBe("5:00 PM–6:59 AM");
  });

  it("marks both as a handover and claims no coverage gap", () => {
    const a = evaluateShiftHours(first, siblingCoverage(first, cell));
    const b = evaluateShiftHours(second, siblingCoverage(second, cell));
    expect(a.handover).toBe(true);
    expect(b.handover).toBe(true);
    expect(a.coverageGap).toBeNull();
    expect(b.coverageGap).toBeNull();
  });

  it("still flags a genuinely uncovered early end when nobody takes over", () => {
    const lone = evaluateShiftHours(first, siblingCoverage(first, [first]));
    expect(lone.handover).toBe(false);
    expect(lone.coverageGap).toBe("home uncovered 5:00 PM–6:59 AM next day");
  });

  it("leaves an ordinary single-caregiver day completely unchanged", () => {
    const standard = {
      id: "c", service_date: "2026-08-01",
      shift_start: "2026-08-01T14:00:00.000Z", // 07:00 PT
      shift_end: "2026-08-02T13:59:00.000Z", // 06:59 PT next day
    };
    expect(evaluateShiftHours(standard, siblingCoverage(standard, [standard]))).toBeNull();
    expect(evaluateShiftHours(standard)).toBeNull();
  });

  it("is backwards compatible — called without coverage, results are as before", () => {
    const a = evaluateShiftHours(first);
    expect(a.handover).toBe(false);
    expect(a.coverageGap).toBe("home uncovered 5:00 PM–6:59 AM next day");
    expect(a.chipLabel).toBe("ends 5:00 PM");
  });
});
