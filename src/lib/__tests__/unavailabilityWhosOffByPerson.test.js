import { describe, it, expect } from "vitest";
import {
  STATUS, resolveWhosOffView, buildWhosOff, buildWhosOffByPerson,
  findOverlappingRequestIds, backLabel, formatRequestDates,
  readWhosOffViewPref, writeWhosOffViewPref, WHOS_OFF_VIEW_KEY,
} from "../unavailability";

const TODAY = "2026-11-11";
const mk = (id, s, e, extra = {}) => ({
  id, staff_id: `staff-${id}`, starts_on: s, ends_on: e || s,
  status: STATUS.ACKNOWLEDGED, staffName: `P${id}`, ...extra,
});
const view = (o = {}) => resolveWhosOffView({ mode: "next14", from: "", to: "", ...o }, TODAY);
const ids = (d) => d.items.map((i) => i.row.id);

const rows = [
  mk("long", "2026-11-11", "2026-12-03"),
  mk("single", "2026-11-14"),
  mk("early", "2026-11-12", "2026-11-13"),
  mk("ended", "2026-11-09", "2026-11-10"),
  mk("late", "2026-11-25"),
  mk("sub", "2026-11-12", "2026-11-12", { status: STATUS.SUBMITTED }),
];

describe("By person rows", () => {
  const data = buildWhosOffByPerson(rows, view(), TODAY);
  it("one row per request, not per day", () => {
    expect(ids(data).filter((i) => i === "long")).toHaveLength(1);
    expect(data.items).toHaveLength(3);
  });
  it("shows full dates", () => {
    const by = Object.fromEntries(data.items.map((i) => [i.row.id, i]));
    expect(by.long.datesLabel).toBe("Nov 11 - Dec 3");
    expect(by.single.datesLabel).toBe("Nov 14");
  });
  it("back label: day after the last day, with days left", () => {
    const by = Object.fromEntries(data.items.map((i) => [i.row.id, i]));
    expect(by.long.backLabel).toBe("Back Dec 4 · 23 days left");
    expect(by.single.backLabel).toBe("Back Nov 15 · 1 day off");
    expect(backLabel(mk("x", "2026-11-09", "2026-11-10"), TODAY)).toBe("Returned Nov 11");
    expect(backLabel(mk("y", "2026-11-10", "2026-11-12"), TODAY)).toBe("Back Nov 13 · 2 days left");
  });
  it("sorted by start, then end, then name", () => {
    expect(ids(data)).toEqual(["long", "early", "single"]);
    const tie = buildWhosOffByPerson([
      mk("b", "2026-11-12", "2026-11-14", { staffName: "Zed" }),
      mk("a", "2026-11-12", "2026-11-13", { staffName: "Yan" }),
      mk("c", "2026-11-12", "2026-11-14", { staffName: "Amy" }),
    ], view(), TODAY);
    expect(ids(tie)).toEqual(["a", "c", "b"]);
  });
  it("default view is a flat list with no month banners", () => expect(data.months).toEqual([]));
  it("year only shown outside this year", () => {
    expect(formatRequestDates(mk("z", "2026-12-30", "2027-01-02"), TODAY)).toBe("Dec 30, 2026 - Jan 2, 2027");
  });
});

describe("By person matches By day on range, overlap rule and count", () => {
  const cases = {
    default: view(),
    all: view({ mode: "all" }),
    custom: view({ from: "2026-11-15", to: "2026-11-15" }),
    pastRange: view({ from: "2026-11-09", to: "2026-11-10" }),
    single: view({ from: "2026-11-14" }),
  };
  Object.entries(cases).forEach(([name, v]) => {
    it(`same requests and count: ${name}`, () => {
      const byDay = buildWhosOff(rows, v, TODAY);
      const byPerson = buildWhosOffByPerson(rows, v, TODAY);
      const dayIds = new Set(byDay.days.flatMap((d) => d.rows.map((r) => r.id)));
      expect(new Set(ids(byPerson))).toEqual(dayIds);
      expect(byPerson.count).toBe(byDay.count);
      expect(byPerson.label).toBe(byDay.label);
    });
  });
  it("Nov 25 request is out of default, in 'all'", () => {
    expect(ids(buildWhosOffByPerson(rows, view(), TODAY))).not.toContain("late");
    expect(ids(buildWhosOffByPerson(rows, view({ mode: "all" }), TODAY))).toContain("late");
  });
  it("Nov 15 range includes the long request; Nov 14-15 style request too", () => {
    const withPair = [...rows, mk("pair", "2026-11-14", "2026-11-15")];
    const d = buildWhosOffByPerson(withPair, view({ from: "2026-11-15", to: "2026-11-15" }), TODAY);
    expect(ids(d)).toEqual(["long", "pair"]);
  });
  it("non-default range groups by start month; empty months left out", () => {
    const d = buildWhosOffByPerson(rows, view({ mode: "all" }), TODAY);
    expect(d.months.map((m) => m.label)).toEqual(["NOV 2026"]);
    const spans = buildWhosOffByPerson([...rows, mk("dec", "2026-12-05", "2026-12-06")], view({ mode: "all" }), TODAY);
    expect(spans.months.map((m) => [m.label, m.items.length])).toEqual([["NOV 2026", 4], ["DEC 2026", 1]]);
    // a request starting Nov 30 and ending Dec 2 sits under NOV
    const cross = buildWhosOffByPerson([mk("x", "2026-11-30", "2026-12-02")], view({ mode: "all" }), TODAY);
    expect(cross.months.map((m) => m.label)).toEqual(["NOV 2026"]);
  });
  it("nobody matches → no items", () => {
    const d = buildWhosOffByPerson(rows, view({ from: "2027-01-01", to: "2027-01-02" }), TODAY);
    expect(d.items).toEqual([]);
    expect(d.months).toEqual([]);
  });
});

describe("overlap warning", () => {
  it("same person, overlapping → both tagged", () => {
    const a = mk("a", "2026-11-11", "2026-11-14", { staff_id: "s1" });
    const b = mk("b", "2026-11-14", "2026-11-16", { staff_id: "s1" });
    expect([...findOverlappingRequestIds([a, b])].sort()).toEqual(["a", "b"]);
  });
  it("same person, not overlapping → no tag", () => {
    const a = mk("a", "2026-11-11", "2026-11-13", { staff_id: "s1" });
    const b = mk("b", "2026-11-14", "2026-11-16", { staff_id: "s1" });
    expect(findOverlappingRequestIds([a, b]).size).toBe(0);
  });
  it("different people with the same dates → no tag", () => {
    expect(findOverlappingRequestIds([mk("a", "2026-11-11", "2026-11-14"), mk("b", "2026-11-11", "2026-11-14")]).size).toBe(0);
  });
  it("falls back to the exact name when there is no staff id", () => {
    const a = { id: "a", starts_on: "2026-11-11", ends_on: "2026-11-12", status: STATUS.ACKNOWLEDGED, staffName: "Ann Lee" };
    const b = { ...a, id: "b", starts_on: "2026-11-12", ends_on: "2026-11-13" };
    const c = { ...a, id: "c", staffName: "ann lee" };
    expect([...findOverlappingRequestIds([a, b])].sort()).toEqual(["a", "b"]);
    expect(findOverlappingRequestIds([a, c]).size).toBe(0);
  });
  it("ignores requests that are not Acknowledged", () => {
    const a = mk("a", "2026-11-11", "2026-11-14", { staff_id: "s1" });
    const b = mk("b", "2026-11-12", "2026-11-13", { staff_id: "s1", status: STATUS.SUBMITTED });
    expect(findOverlappingRequestIds([a, b]).size).toBe(0);
  });
});

describe("saved view choice", () => {
  const memory = (init = {}) => {
    const m = { ...init };
    return { getItem: (k) => (k in m ? m[k] : null), setItem: (k, v) => { m[k] = String(v); }, m };
  };
  it("restores the saved choice", () => {
    const st = memory();
    writeWhosOffViewPref("person", st);
    expect(st.m[WHOS_OFF_VIEW_KEY]).toBe("person");
    expect(readWhosOffViewPref(st)).toBe("person");
    writeWhosOffViewPref("day", st);
    expect(readWhosOffViewPref(st)).toBe("day");
  });
  it("empty or junk storage → By day", () => {
    expect(readWhosOffViewPref(memory())).toBe("day");
    expect(readWhosOffViewPref(memory({ [WHOS_OFF_VIEW_KEY]: "banana" }))).toBe("day");
    expect(readWhosOffViewPref(null)).toBe("day");
  });
  it("blocked storage never throws and falls back to By day", () => {
    const blocked = {
      getItem() { throw new Error("SecurityError"); },
      setItem() { throw new Error("QuotaExceeded"); },
    };
    expect(readWhosOffViewPref(blocked)).toBe("day");
    expect(() => writeWhosOffViewPref("person", blocked)).not.toThrow();
  });
  it("ignores an invalid value on write", () => {
    const st = memory();
    writeWhosOffViewPref("grid", st);
    expect(st.m[WHOS_OFF_VIEW_KEY]).toBeUndefined();
  });
});
