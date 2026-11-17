import { describe, it, expect } from "vitest";
import {
  STATUS, resolveWhosOffView, buildWhosOff, buildWhosOffList,
  findOverlappingRequestIds, backLabel, formatRequestDates,
  readWhosOffViewPref, writeWhosOffViewPref, WHOS_OFF_VIEW_KEY,
  buildWhosOffTimeline, whosOffEffectiveView, viewDayCount, TIMELINE_MAX_DAYS,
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

describe("List rows", () => {
  const data = buildWhosOffList(rows, view(), TODAY);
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
    const tie = buildWhosOffList([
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

describe("List matches By day on range, overlap rule and count", () => {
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
      const byPerson = buildWhosOffList(rows, v, TODAY);
      const dayIds = new Set(byDay.days.flatMap((d) => d.rows.map((r) => r.id)));
      expect(new Set(ids(byPerson))).toEqual(dayIds);
      expect(byPerson.count).toBe(byDay.count);
      expect(byPerson.label).toBe(byDay.label);
    });
  });
  it("Nov 25 request is out of default, in 'all'", () => {
    expect(ids(buildWhosOffList(rows, view(), TODAY))).not.toContain("late");
    expect(ids(buildWhosOffList(rows, view({ mode: "all" }), TODAY))).toContain("late");
  });
  it("Nov 15 range includes the long request; Nov 14-15 style request too", () => {
    const withPair = [...rows, mk("pair", "2026-11-14", "2026-11-15")];
    const d = buildWhosOffList(withPair, view({ from: "2026-11-15", to: "2026-11-15" }), TODAY);
    expect(ids(d)).toEqual(["long", "pair"]);
  });
  it("non-default range groups by start month; empty months left out", () => {
    const d = buildWhosOffList(rows, view({ mode: "all" }), TODAY);
    expect(d.months.map((m) => m.label)).toEqual(["NOV 2026"]);
    const spans = buildWhosOffList([...rows, mk("dec", "2026-12-05", "2026-12-06")], view({ mode: "all" }), TODAY);
    expect(spans.months.map((m) => [m.label, m.items.length])).toEqual([["NOV 2026", 4], ["DEC 2026", 1]]);
    // a request starting Nov 30 and ending Dec 2 sits under NOV
    const cross = buildWhosOffList([mk("x", "2026-11-30", "2026-12-02")], view({ mode: "all" }), TODAY);
    expect(cross.months.map((m) => m.label)).toEqual(["NOV 2026"]);
  });
  it("nobody matches → no items", () => {
    const d = buildWhosOffList(rows, view({ from: "2027-01-01", to: "2027-01-02" }), TODAY);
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

describe("Timeline", () => {
  const data = buildWhosOffTimeline(rows, view(), TODAY);
  const tl = (id) => data.items.find((i) => i.row.id === id);
  it("one row per request, same requests/count/label/sort as List", () => {
    const list = buildWhosOffList(rows, view(), TODAY);
    expect(data.items.map((i) => i.row.id)).toEqual(ids(list));
    expect(data.items.filter((i) => i.row.id === "long")).toHaveLength(1);
    expect(data.count).toBe(list.count);
    expect(data.label).toBe(list.label);
  });
  it("one column per day of the default 14-day range, today highlighted", () => {
    expect(data.days).toHaveLength(14);
    expect(data.days[0]).toMatchObject({ date: "2026-11-11", weekday: "W", dayNum: 11, month: "Nov", isToday: true, isWeekend: false });
    expect(data.days[13].date).toBe("2026-11-24");
    expect(data.days.filter((d) => d.isToday)).toHaveLength(1);
  });
  it("weekend columns are flagged; month label only where the month changes", () => {
    expect(data.days.filter((d) => d.isWeekend).map((d) => d.date)).toEqual(["2026-11-14", "2026-11-15", "2026-11-21", "2026-11-22"]);
    const span = buildWhosOffTimeline(rows, view({ from: "2026-11-28", to: "2026-12-03" }), TODAY);
    expect(span.days.map((d) => d.month)).toEqual(["Nov", "", "", "Dec", "", ""]);
  });
  it("long Nov 11 - Dec 3 bar is clipped to the window and continues", () => {
    expect(tl("long")).toMatchObject({ startCol: 0, endCol: 13, continuesBefore: false, continuesAfter: true, datesLabel: "Nov 11 - Dec 3" });
  });
  it("single day Nov 14 shows 'Nov 14' on one column", () => {
    expect(tl("single")).toMatchObject({ startCol: 3, endCol: 3, datesLabel: "Nov 14", continuesBefore: false, continuesAfter: false });
  });
  it("a request that began before the window continues on the left", () => {
    const d = buildWhosOffTimeline([mk("b", "2026-11-05", "2026-11-13")], view(), TODAY);
    expect(d.items[0]).toMatchObject({ startCol: 0, endCol: 2, continuesBefore: true, continuesAfter: false });
  });
  it("sorted by start date, then end, then name", () => {
    expect(data.items.map((i) => i.row.id)).toEqual(["long", "early", "single"]);
  });
  it("excludes anything not Acknowledged or outside the range", () => {
    const all = data.items.map((i) => i.row.id);
    expect(all).not.toContain("sub");
    expect(all).not.toContain("ended");
    expect(all).not.toContain("late");
  });
  it("custom Nov 15 - Nov 15 range: one column, Nov 14-15 request included", () => {
    const withPair = [...rows, mk("pair", "2026-11-14", "2026-11-15")];
    const d = buildWhosOffTimeline(withPair, view({ from: "2026-11-15", to: "2026-11-15" }), TODAY);
    expect(d.days).toHaveLength(1);
    expect(d.items.map((i) => i.row.id)).toEqual(["long", "pair"]);
    expect(d.items[1]).toMatchObject({ startCol: 0, endCol: 0, continuesBefore: true });
  });
});

describe("Timeline falls back to List over 31 days", () => {
  it("range length", () => {
    expect(viewDayCount(view())).toBe(14);
    expect(viewDayCount(view({ mode: "all" }))).toBe(Infinity);
    expect(viewDayCount(view({ from: "2026-11-01", to: "2026-12-01" }))).toBe(31);
    expect(viewDayCount(view({ from: "2026-11-01", to: "2026-12-02" }))).toBe(32);
  });
  it("31 days or fewer keeps Timeline; over 31 uses List", () => {
    expect(TIMELINE_MAX_DAYS).toBe(31);
    expect(whosOffEffectiveView("timeline", view())).toEqual({ view: "timeline", fellBack: false });
    expect(whosOffEffectiveView("timeline", view({ from: "2026-11-01", to: "2026-12-01" }))).toEqual({ view: "timeline", fellBack: false });
    expect(whosOffEffectiveView("timeline", view({ from: "2026-11-01", to: "2026-12-02" }))).toEqual({ view: "list", fellBack: true });
    expect(whosOffEffectiveView("timeline", view({ mode: "all" }))).toEqual({ view: "list", fellBack: true });
  });
  it("This month (30 days) and Next month (31 days) stay Timeline", () => {
    expect(whosOffEffectiveView("timeline", view({ from: "2026-11-01", to: "2026-11-30" })).view).toBe("timeline");
    expect(whosOffEffectiveView("timeline", view({ from: "2026-12-01", to: "2026-12-31" })).view).toBe("timeline");
  });
  it("List and By day are never changed", () => {
    expect(whosOffEffectiveView("list", view({ mode: "all" }))).toEqual({ view: "list", fellBack: false });
    expect(whosOffEffectiveView("day", view({ mode: "all" }))).toEqual({ view: "day", fellBack: false });
  });
  it("falling back does not touch the saved choice", () => {
    const m = {};
    const st = { getItem: (k) => (k in m ? m[k] : null), setItem: (k, v) => { m[k] = String(v); } };
    writeWhosOffViewPref("timeline", st);
    whosOffEffectiveView(readWhosOffViewPref(st), view({ mode: "all" }));
    expect(readWhosOffViewPref(st)).toBe("timeline");
  });
});

describe("By day is unchanged", () => {
  it("still lists all 14 days with 'Nobody off' rows in the default view", () => {
    const d = buildWhosOff(rows.filter((r) => r.id !== "long"), view(), TODAY);
    expect(d.days).toHaveLength(14);
    expect(d.days.find((x) => x.date === "2026-11-20").rows).toEqual([]);
    expect(d.label).toBe("Showing the next 14 days: Nov 11 - Nov 24");
    expect(d.count).toBe(2);
    // and a long request is listed under every day it covers, as before
    expect(buildWhosOff(rows, view(), TODAY).days.filter((x) => x.rows.some((r) => r.id === "long"))).toHaveLength(14);
  });
});

describe("saved view choice", () => {
  const memory = (init = {}) => {
    const m = { ...init };
    return { getItem: (k) => (k in m ? m[k] : null), setItem: (k, v) => { m[k] = String(v); }, m };
  };
  it("restores each saved choice", () => {
    const st = memory();
    ["list", "day", "timeline"].forEach((v) => {
      writeWhosOffViewPref(v, st);
      expect(st.m[WHOS_OFF_VIEW_KEY]).toBe(v);
      expect(readWhosOffViewPref(st)).toBe(v);
    });
  });
  it("empty or junk storage → Timeline", () => {
    expect(readWhosOffViewPref(memory())).toBe("timeline");
    expect(readWhosOffViewPref(memory({ [WHOS_OFF_VIEW_KEY]: "banana" }))).toBe("timeline");
    expect(readWhosOffViewPref(memory({ [WHOS_OFF_VIEW_KEY]: "person" }))).toBe("timeline");
    expect(readWhosOffViewPref(null)).toBe("timeline");
  });
  it("blocked storage never throws and falls back to Timeline", () => {
    const blocked = {
      getItem() { throw new Error("SecurityError"); },
      setItem() { throw new Error("QuotaExceeded"); },
    };
    expect(readWhosOffViewPref(blocked)).toBe("timeline");
    expect(() => writeWhosOffViewPref("list", blocked)).not.toThrow();
  });
  it("ignores an invalid value on write", () => {
    const st = memory();
    writeWhosOffViewPref("grid", st);
    writeWhosOffViewPref("person", st);
    expect(st.m[WHOS_OFF_VIEW_KEY]).toBeUndefined();
  });
});
