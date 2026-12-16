// My Queue grouping rules (src/lib/taskQueueGrouping.js): pure functions, no screen.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import {
  groupQueue, nextUp, compareByDue, sectionOf, normalizePriority, weekBounds, isDueThisWeek,
  applyFilters, matchesSearch, finishedForQueue, isFinished, readQueueView, writeQueueView,
  queueViewKey, FILTER_CHIPS, visibleCount, COLLAPSE_AFTER, STARTS_EXPANDED, SECTION_ORDER, SECTION_LABELS,
  WALKTHROUGH_TASK_TYPE, MAR_TASK_TYPE,
} from "@/lib/taskQueueGrouping";

// 2026-12-07 is a Monday; that week ends Sunday 2026-12-13.
const TODAY = "2026-12-07";
const t = (id, over = {}) => ({ id, title: `Task ${id}`, status: "pending", priority: "normal", due_date: null, created_at: `2026-11-0${(id.length % 9) + 1}`, ...over });
const overdueFn = (x) => !!x.due_date && ["pending", "rework"].includes(x.status) && x.due_date < TODAY;

describe("sections", () => {
  it("orders Overdue, High, Normal, Low and labels them High / Normal / Low", () => {
    expect(SECTION_ORDER).toEqual(["overdue", "high", "normal", "low"]);
    expect(SECTION_LABELS).toEqual({ overdue: "Overdue", high: "High", normal: "Normal", low: "Low" });
    const g = groupQueue([t("l", { priority: "low" }), t("n"), t("h", { priority: "high" }), t("o", { due_date: "2026-12-01" })], { isOverdue: overdueFn });
    expect(g.map((s) => s.key)).toEqual(["overdue", "high", "normal", "low"]);
  });
  it("an overdue row goes to Overdue whatever its priority; leaves out empty sections", () => {
    const g = groupQueue([t("a", { priority: "low", due_date: "2026-12-01" }), t("b", { priority: "high", due_date: "2026-12-02" })], { isOverdue: overdueFn });
    expect(g.map((s) => s.key)).toEqual(["overdue"]);
    expect(g[0].tasks.map((x) => x.id)).toEqual(["a", "b"]); // oldest first
  });
  it("an unknown or missing priority is Normal", () => {
    expect(normalizePriority("urgent")).toBe("normal");
    expect(normalizePriority(null)).toBe("normal");
    expect(sectionOf(t("x", { priority: "weird" }), overdueFn)).toBe("normal");
  });
  it("sorts by due date soonest first with no date last", () => {
    const g = groupQueue([t("none"), t("late", { due_date: "2026-12-20" }), t("soon", { due_date: "2026-12-08" })], { isOverdue: overdueFn });
    expect(g[0].tasks.map((x) => x.id)).toEqual(["soon", "late", "none"]);
  });
  it("is deterministic on ties (priority, then created, then id)", () => {
    const a = t("a", { due_date: "2026-12-09", created_at: "2026-11-02" });
    const b = t("b", { due_date: "2026-12-09", created_at: "2026-11-01" });
    expect([a, b].sort(compareByDue).map((x) => x.id)).toEqual(["b", "a"]);
  });
  it("does not mutate its input", () => {
    const input = [t("b", { due_date: "2026-12-09" }), t("a", { due_date: "2026-12-08" })];
    groupQueue(input, { isOverdue: overdueFn });
    expect(input.map((x) => x.id)).toEqual(["b", "a"]);
  });
  it("Next up is the first three in section order", () => {
    const rows = [t("n1", { due_date: "2026-12-30" }), t("h1", { priority: "high", due_date: "2026-12-30" }), t("o1", { due_date: "2026-12-01" }), t("l1", { priority: "low" }), t("n2", { due_date: "2026-12-10" })];
    expect(nextUp(rows, { isOverdue: overdueFn }).map((x) => x.id)).toEqual(["o1", "h1", "n2"]);
  });
  it("folding: Overdue and High start expanded, Normal and Low fold after five", () => {
    expect(COLLAPSE_AFTER).toBe(5);
    expect(STARTS_EXPANDED).toEqual({ overdue: true, high: true, normal: false, low: false });
    expect(visibleCount(8, false)).toBe(5);
    expect(visibleCount(8, true)).toBe(8);
    expect(visibleCount(3, false)).toBe(3);
  });
});

describe("filters", () => {
  it("offers exactly the three chips with a real field (no Repairs)", () => {
    expect(FILTER_CHIPS.map((c) => c.label)).toEqual(["Due this week", "From walkthrough", "MAR"]);
  });
  it("week runs Monday to Sunday", () => {
    expect(weekBounds("2026-12-07")).toEqual({ start: "2026-12-07", end: "2026-12-13" });
    expect(weekBounds("2026-12-13")).toEqual({ start: "2026-12-07", end: "2026-12-13" }); // Sunday
    expect(weekBounds("2026-12-31")).toEqual({ start: "2026-12-28", end: "2027-01-03" }); // across a year end
  });
  it("Due this week = today through Sunday; overdue, later and undated are out", () => {
    const ok = (d) => isDueThisWeek({ due_date: d }, TODAY);
    expect(ok("2026-12-07")).toBe(true);
    expect(ok("2026-12-13")).toBe(true);
    expect(ok("2026-12-06")).toBe(false);
    expect(ok("2026-12-14")).toBe(false);
    expect(ok(null)).toBe(false);
  });
  it("walkthrough and MAR chips read task_type; picking both shows both; Due this week narrows", () => {
    const rows = [
      t("w", { task_type: WALKTHROUGH_TASK_TYPE, due_date: "2026-12-09" }),
      t("w2", { task_type: WALKTHROUGH_TASK_TYPE, due_date: "2026-12-30" }),
      t("m", { task_type: MAR_TASK_TYPE, due_date: "2026-12-09" }),
      t("o", { task_type: "task", due_date: "2026-12-09" }),
    ];
    const ids = (chips) => applyFilters(rows, { chips, today: TODAY }).map((x) => x.id);
    expect(ids(["walkthrough"])).toEqual(["w", "w2"]);
    expect(ids(["mar"])).toEqual(["m"]);
    expect(ids(["walkthrough", "mar"])).toEqual(["w", "w2", "m"]);
    expect(ids(["walkthrough", "due_week"])).toEqual(["w"]);
    expect(ids([])).toEqual(["w", "w2", "m", "o"]);
  });
  it("search looks in title, description and done-when, ignoring case", () => {
    expect(matchesSearch(t("a", { title: "Fix Door" }), "door")).toBe(true);
    expect(matchesSearch(t("a", { description: "Home 12 sink" }), "SINK")).toBe(true);
    expect(matchesSearch(t("a", { acceptance_criteria: "photo of the fix" }), "photo")).toBe(true);
    expect(matchesSearch(t("a"), "zzz")).toBe(false);
    expect(matchesSearch(t("a"), "   ")).toBe(true);
  });
});

describe("finished rows", () => {
  const rows = [
    t("mine-done", { status: "approved", assigned_to: "u1", closed_at: "2026-12-02T10:00:00Z" }),
    t("mine-cancelled", { status: "cancelled", assigned_to: "u1", closed_at: "2026-12-03T10:00:00Z" }),
    t("covered-done", { status: "approved", assigned_to: "u2", closed_at: "2026-12-01T10:00:00Z" }),
    t("other-done", { status: "approved", assigned_to: "u3" }),
    t("mine-open", { assigned_to: "u1" }),
    t("mine-submitted", { status: "submitted", assigned_to: "u1" }),
  ];
  it("approved and cancelled only", () => {
    expect(rows.filter(isFinished).map((x) => x.id)).toEqual(["mine-done", "mine-cancelled", "covered-done", "other-done"]);
  });
  it("only the viewer's own (and covered), newest first; nobody's rows without a user", () => {
    expect(finishedForQueue({ tasks: rows, userId: "u1", coveredIds: new Set(["u2"]) }).map((x) => x.id)).toEqual(["mine-cancelled", "mine-done", "covered-done"]);
    expect(finishedForQueue({ tasks: rows, userId: "u1", coveredIds: new Set() }).map((x) => x.id)).toEqual(["mine-cancelled", "mine-done"]);
    expect(finishedForQueue({ tasks: rows, userId: undefined, coveredIds: new Set(["u1"]) })).toEqual([]);
  });
});

describe("remembered layout", () => {
  const store = () => { const m = new Map(); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, v), m }; };
  it("defaults to grouped for everyone", () => {
    expect(readQueueView("u1", store())).toBe("grouped");
    expect(readQueueView(undefined, store())).toBe("grouped");
  });
  it("remembers each user's choice separately", () => {
    const s = store();
    expect(writeQueueView("u1", "flat", s)).toBe(true);
    expect(readQueueView("u1", s)).toBe("flat");
    expect(readQueueView("u2", s)).toBe("grouped");
    expect(queueViewKey("u1")).not.toBe(queueViewKey("u2"));
  });
  it("ignores a junk stored value and refuses a junk write", () => {
    const s = store();
    s.setItem(queueViewKey("u1"), "tiles");
    expect(readQueueView("u1", s)).toBe("grouped");
    expect(writeQueueView("u1", "tiles", s)).toBe(false);
  });
  it("survives storage that throws (try/catch both ways)", () => {
    const boom = { getItem() { throw new Error("blocked"); }, setItem() { throw new Error("blocked"); } };
    expect(readQueueView("u1", boom)).toBe("grouped");
    expect(writeQueueView("u1", "flat", boom)).toBe(false);
  });
});

describe("no second fetch, no new gate", () => {
  const read = (p) => readFileSync(p, "utf8");
  it("the two new files touch no data layer", () => {
    for (const f of ["src/lib/taskQueueGrouping.js", "src/components/tasks/GroupedTaskQueue.jsx"]) {
      const src = read(f);
      expect(src, f).not.toMatch(/base44|supabase|useQuery|useMutation|listAll|filterAll|fetch\(/);
      expect(src, f).not.toMatch(/useAuth|canAccess|canView/);
    }
  });
  it("Tasks.jsx still has the one task query and mounts the grouped queue on My Queue", () => {
    const src = read("src/pages/Tasks.jsx");
    expect(src.match(/listAll\("Task"/g)).toHaveLength(1);
    expect(src).toMatch(/<GroupedTaskQueue[\s\S]{0,200}tasks=\{myQueue\}/);
    expect(src).toMatch(/finishedForQueue\(\{ tasks, userId: user\?\.id, coveredIds \}\)/);
  });
});
