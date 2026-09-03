import { describe, it, expect } from "vitest";
import {
  CLEAR_SNOOZE,
  SNOOZE_PRESETS,
  addDays,
  filterSnoozed,
  formatSnoozeDate,
  isSnoozed,
  snoozeUntil,
  snoozedCount,
} from "../taskSnooze";

const TODAY = "2026-03-10";

describe("addDays", () => {
  it("adds the preset lengths", () => {
    expect(addDays(TODAY, 3)).toBe("2026-03-13");
    expect(addDays(TODAY, 7)).toBe("2026-03-17");
    expect(addDays(TODAY, 14)).toBe("2026-03-24");
    expect(addDays(TODAY, 30)).toBe("2026-04-09");
  });

  it("rolls month, year and leap-day boundaries", () => {
    expect(addDays("2026-12-30", 3)).toBe("2027-01-02");
    expect(addDays("2028-02-28", 1)).toBe("2028-02-29"); // 2028 is a leap year
    expect(addDays("2026-02-28", 1)).toBe("2026-03-01");
  });

  it("crosses the US DST spring-forward without losing a day", () => {
    // 2026-03-08 is the US DST start; naive local-time arithmetic drifts here.
    expect(addDays("2026-03-07", 3)).toBe("2026-03-10");
  });

  it("returns null for junk", () => {
    expect(addDays("", 3)).toBeNull();
    expect(addDays("not-a-date", 3)).toBeNull();
  });
});

describe("snoozeUntil", () => {
  it("resolves each preset against the given day", () => {
    expect(SNOOZE_PRESETS).toEqual([3, 7, 14, 30]);
    expect(snoozeUntil(7, TODAY)).toBe("2026-03-17");
  });
});

describe("isSnoozed", () => {
  it("is false with no snoozed_until", () => {
    expect(isSnoozed({}, TODAY)).toBe(false);
    expect(isSnoozed({ snoozed_until: null }, TODAY)).toBe(false);
  });

  it("is true only while the date is still in the future", () => {
    expect(isSnoozed({ snoozed_until: "2026-03-11" }, TODAY)).toBe(true);
    // The snooze lapses ON the date — the task is back in the queue that day.
    expect(isSnoozed({ snoozed_until: TODAY }, TODAY)).toBe(false);
    expect(isSnoozed({ snoozed_until: "2026-03-09" }, TODAY)).toBe(false);
  });

  it("tolerates a full timestamp from the database", () => {
    expect(isSnoozed({ snoozed_until: "2026-03-20T00:00:00Z" }, TODAY)).toBe(true);
  });
});

describe("filterSnoozed / snoozedCount", () => {
  const tasks = [
    { id: "a" },
    { id: "b", snoozed_until: "2026-03-20" }, // hidden
    { id: "c", snoozed_until: "2026-03-01" }, // lapsed → visible
    { id: "d", snoozed_until: null },
  ];

  it("drops only the tasks still under a snooze", () => {
    expect(filterSnoozed(tasks, { today: TODAY }).map((t) => t.id)).toEqual(["a", "c", "d"]);
  });

  it("returns everything when the viewer asks to see snoozed tasks", () => {
    expect(filterSnoozed(tasks, { showSnoozed: true, today: TODAY })).toHaveLength(4);
  });

  it("counts what is being hidden", () => {
    expect(snoozedCount(tasks, TODAY)).toBe(1);
    expect(snoozedCount([], TODAY)).toBe(0);
  });

  it("survives a missing list", () => {
    expect(filterSnoozed(undefined, { today: TODAY })).toEqual([]);
    expect(snoozedCount(null, TODAY)).toBe(0);
  });
});

describe("CLEAR_SNOOZE", () => {
  it("is the patch every task mutation spreads to cancel a snooze", () => {
    expect({ status: "submitted", ...CLEAR_SNOOZE }).toEqual({
      status: "submitted",
      snoozed_until: null,
    });
  });
});

describe("formatSnoozeDate", () => {
  it("formats without a timezone shift", () => {
    expect(formatSnoozeDate("2026-03-10")).toBe("Mar 10, 2026");
    expect(formatSnoozeDate("2026-01-01")).toBe("Jan 1, 2026");
  });

  it("is empty for a missing date", () => {
    expect(formatSnoozeDate(null)).toBe("");
  });
});
