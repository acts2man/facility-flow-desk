import { describe, it, expect } from "vitest";
import { isPastNotice, groupByMonth, monthHeader } from "../unavailability";

const TODAY = "2026-11-11";
const r = (id, s, e, name = "A") => ({ id, starts_on: s, ends_on: e || s, staffName: name });

describe("past / upcoming", () => {
  it("ends today is not past; ended yesterday is", () => {
    expect(isPastNotice(r(1, "2026-11-11"), TODAY)).toBe(false);
    expect(isPastNotice(r(2, "2026-11-09", "2026-11-11"), TODAY)).toBe(false);
    expect(isPastNotice(r(3, "2026-11-10"), TODAY)).toBe(true);
    expect(isPastNotice(r(4, "2026-08-16", "2026-08-18"), TODAY)).toBe(true);
  });
  it("monthHeader", () => expect(monthHeader("2026-11-30")).toBe("NOV 2026"));
});

describe("groupByMonth", () => {
  const rows = [
    r(1, "2026-12-05", "2026-12-07"), r(2, "2026-11-16"), r(3, "2026-11-15"),
    r(4, "2026-11-14", "2026-11-15"), r(5, "2026-11-14"), r(6, "2026-11-30", "2026-12-02"),
  ];
  it("upcoming: nearest first, start then end then name", () => {
    const g = groupByMonth(rows);
    expect(g.map((x) => x.label)).toEqual(["NOV 2026", "DEC 2026"]);
    expect(g[0].rows.map((x) => x.id)).toEqual([5, 4, 3, 2, 6]);
    expect(g[1].rows.map((x) => x.id)).toEqual([1]);
  });
  it("past: newest first", () => {
    const g = groupByMonth([r(1, "2026-08-11"), r(2, "2026-08-16", "2026-08-18"), r(3, "2026-07-01")], { newestFirst: true });
    expect(g.map((x) => x.label)).toEqual(["AUG 2026", "JUL 2026"]);
    expect(g[0].rows.map((x) => x.id)).toEqual([2, 1]);
  });
});
