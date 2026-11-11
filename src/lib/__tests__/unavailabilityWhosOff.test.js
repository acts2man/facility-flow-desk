import { describe, it, expect } from "vitest";
import {
  STATUS, resolveWhosOffView, buildWhosOff, addDaysISO, dayHeaderLabel,
} from "../unavailability";

const TODAY = "2026-11-11"; // a Wednesday
const mk = (id, s, e, extra = {}) => ({
  id, starts_on: s, ends_on: e || s, status: STATUS.ACKNOWLEDGED, staffName: `P${id}`, ...extra,
});
const rows = [
  mk("started", "2026-11-10", "2026-11-12"),
  mk("ended", "2026-11-09", "2026-11-10"),
  mk("day14", "2026-11-24"),
  mk("day15", "2026-11-25"),
  mk("dec", "2026-12-03", "2026-12-04"),
  mk("pair", "2026-11-14", "2026-11-15"),
  mk("sub", "2026-11-12", "2026-11-12", { status: STATUS.SUBMITTED }),
  mk("conf", "2026-11-13", "2026-11-13", { status: STATUS.CONFLICT }),
];
const view = (o = {}) => resolveWhosOffView({ mode: "next14", from: "", to: "", ...o }, TODAY);
const ids = (d) => d.rows.map((r) => r.id);
const dayOf = (data, date) => data.days.find((d) => d.date === date);

describe("default view: next 14 days", () => {
  const v = view();
  const data = buildWhosOff(rows, v, TODAY);
  const all = (d) => d.days.flatMap(ids);
  it("covers Nov 11 - Nov 24 and says so", () => {
    expect(v.range).toEqual({ from: "2026-11-11", to: "2026-11-24" });
    expect(data.label).toBe("Showing the next 14 days: Nov 11 - Nov 24");
    expect(data.days).toHaveLength(14);
    expect(data.days[0].date).toBe("2026-11-11");
    expect(data.days[13].date).toBe("2026-11-24");
  });
  it("includes a request already under way", () => {
    expect(ids(dayOf(data, "2026-11-11"))).toContain("started");
    expect(ids(dayOf(data, "2026-11-12"))).toContain("started");
  });
  it("excludes one that ended before today", () => expect(all(data)).not.toContain("ended"));
  it("includes day 14 (Nov 24), excludes Nov 25", () => {
    expect(ids(dayOf(data, "2026-11-24"))).toEqual(["day14"]);
    expect(all(data)).not.toContain("day15");
  });
  it("excludes anything not Acknowledged", () => {
    expect(all(data)).not.toContain("sub");
    expect(all(data)).not.toContain("conf");
  });
  it("a Nov 14-15 request shows under both days", () => {
    expect(ids(dayOf(data, "2026-11-14"))).toContain("pair");
    expect(ids(dayOf(data, "2026-11-15"))).toContain("pair");
  });
  it("keeps empty days so none is missing; count = requests in view", () => {
    expect(dayOf(data, "2026-11-20").rows).toEqual([]);
    expect(data.count).toBe(3); // started, pair, day14
    expect(data.months).toEqual([]);
  });
});

describe("other views", () => {
  it("Show all upcoming includes Nov 25 and Dec, not ones that ended", () => {
    const data = buildWhosOff(rows, view({ mode: "all" }), TODAY);
    const all = data.days.flatMap(ids);
    expect(data.label).toBe("Showing all upcoming");
    expect(all).toEqual(expect.arrayContaining(["day15", "dec", "day14", "started"]));
    expect(all).not.toContain("ended");
    expect(data.days.every((d) => d.rows.length > 0)).toBe(true);
    expect(data.months.map((m) => m.label)).toEqual(["NOV 2026", "DEC 2026"]);
  });
  it("custom Nov 15 - Nov 15 includes the Nov 14-15 request (only that day)", () => {
    const data = buildWhosOff(rows, view({ from: "2026-11-15", to: "2026-11-15" }), TODAY);
    expect(data.label).toBe("Showing Nov 15, 2026");
    expect(data.days.map((d) => d.date)).toEqual(["2026-11-15"]);
    expect(ids(data.days[0])).toEqual(["pair"]);
  });
  it("one picked date acts as a single day", () => {
    const data = buildWhosOff(rows, view({ from: "2026-11-15" }), TODAY);
    expect(data.days.map((d) => d.date)).toEqual(["2026-11-15"]);
  });
  it("a range in the past is honored as typed", () => {
    const data = buildWhosOff(rows, view({ from: "2026-11-09", to: "2026-11-10" }), TODAY);
    expect(data.days.flatMap(ids)).toEqual(expect.arrayContaining(["ended", "started"]));
    expect(data.label).toBe("Showing Nov 9 - Nov 10");
  });
  it("custom range spanning months is grouped under month banners", () => {
    const data = buildWhosOff(rows, view({ from: "2026-11-20", to: "2026-12-05" }), TODAY);
    expect(data.label).toBe("Showing Nov 20 - Dec 5");
    expect(data.months.map((m) => [m.label, m.requestCount])).toEqual([["NOV 2026", 2], ["DEC 2026", 1]]);
  });
  it("Clear (no dates, default mode) goes back to the default 14 days", () => {
    const cleared = buildWhosOff(rows, view({ mode: "next14", from: "", to: "" }), TODAY);
    expect(cleared.days).toHaveLength(14);
    expect(cleared.label).toContain("next 14 days");
  });
});

describe("helpers", () => {
  it("addDaysISO crosses month and year", () => {
    expect(addDaysISO("2026-11-30", 1)).toBe("2026-12-01");
    expect(addDaysISO("2026-12-31", 1)).toBe("2027-01-01");
    expect(addDaysISO("2026-11-11", 13)).toBe("2026-11-24");
  });
  it("day headers", () => {
    expect(dayHeaderLabel("2026-11-11", TODAY)).toBe("TODAY · Wed Nov 11");
    expect(dayHeaderLabel("2026-11-14", TODAY)).toBe("SAT · Nov 14");
  });
});
