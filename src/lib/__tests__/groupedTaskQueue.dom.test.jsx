// @vitest-environment jsdom
// My Queue screen (GroupedTaskQueue): the real component in jsdom, rows drawn by a stand-in renderCard. Date is pinned to
// Wednesday 2026-12-09 (Pacific) so Overdue / Due this week are deterministic.
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import React from "react";
import { createRoot } from "react-dom/client";
import { act } from "react-dom/test-utils";
import GroupedTaskQueue from "@/components/tasks/GroupedTaskQueue";
import { queueViewKey } from "@/lib/taskQueueGrouping";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

let host, root, opened;
const mk = (id, over = {}) => ({ id, title: `T-${id}`, status: "pending", priority: "normal", due_date: null, created_at: "2026-11-01", ...over });
const card = (t) => <div data-testid="card" data-id={t.id}>{t.title}</div>;

function mount(props = {}) {
  act(() => {
    root.render(
      <GroupedTaskQueue tasks={[]} finishedTasks={[]} userId="u1" renderCard={card} onOpen={(id) => opened.push(id)} {...props} />,
    );
  });
}
const $ = (sel) => host.querySelector(sel);
const $$ = (sel) => [...host.querySelectorAll(sel)];
const click = (el) => act(() => { el.dispatchEvent(new MouseEvent("click", { bubbles: true })); });
const byText = (sel, text) => $$(sel).find((e) => e.textContent.trim() === text || e.textContent.trim().startsWith(text));
const ids = (scope = host) => [...scope.querySelectorAll("[data-testid=card]")].map((e) => e.dataset.id);
const type = (el, value) => act(() => {
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
  set.call(el, value);
  el.dispatchEvent(new Event("input", { bubbles: true }));
});

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-09T20:00:00Z"));
  localStorage.clear();
  opened = [];
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.useRealTimers();
});

const sample = () => [
  mk("lowA", { priority: "low", due_date: "2026-12-20" }),
  mk("normB", { due_date: "2026-12-12" }),
  mk("normNone"),
  mk("highC", { priority: "high", due_date: "2026-12-11" }),
  mk("overLowOld", { priority: "low", due_date: "2026-12-01" }),
  mk("overHighNew", { priority: "high", due_date: "2026-12-08" }),
];

describe("sections", () => {
  it("shows Overdue, High, Normal, Low in that order with counts; overdue oldest first", () => {
    mount({ tasks: sample() });
    const heads = $$("section[data-testid^=section-]").map((s) => s.getAttribute("data-testid"));
    expect(heads).toEqual(["section-overdue", "section-high", "section-normal", "section-low"]);
    expect($("[data-testid=count-overdue]").textContent).toBe("(2)");
    expect($("[data-testid=count-high]").textContent).toBe("(1)");
    expect(ids($("[data-testid=section-overdue]"))).toEqual(["overLowOld", "overHighNew"]);
    expect($("[data-testid=section-normal]").textContent).toMatch(/Normal/);
    expect($("[data-testid=section-low]").textContent).toMatch(/Low/);
  });
  it("sorts a section by due date with no date last", () => {
    mount({ tasks: sample() });
    expect(ids($("[data-testid=section-normal]"))).toEqual(["normB", "normNone"]);
  });
  it("Normal folds after five with 'Show N more'; Overdue and High start expanded", () => {
    const normals = Array.from({ length: 8 }, (_, i) => mk(`n${i}`, { due_date: `2026-12-${String(10 + i).padStart(2, "0")}` }));
    const highs = Array.from({ length: 7 }, (_, i) => mk(`h${i}`, { priority: "high", due_date: `2026-12-${String(10 + i).padStart(2, "0")}` }));
    const overs = Array.from({ length: 6 }, (_, i) => mk(`o${i}`, { due_date: `2026-12-0${i + 1}` }));
    mount({ tasks: [...normals, ...highs, ...overs] });
    expect(ids($("[data-testid=section-normal]"))).toHaveLength(5);
    expect($("[data-testid=count-normal]").textContent).toBe("(8)");
    expect(ids($("[data-testid=section-high]"))).toHaveLength(7);
    expect(ids($("[data-testid=section-overdue]"))).toHaveLength(6);
    click(byText("button", "Show 3 more"));
    expect(ids($("[data-testid=section-normal]"))).toHaveLength(8);
    expect(byText("button", "Show 3 more")).toBeUndefined();
    click(byText("[data-testid=section-normal] button", "Show fewer"));
    expect(ids($("[data-testid=section-normal]"))).toHaveLength(5);
  });
  it("a section header folds the whole section", () => {
    mount({ tasks: sample() });
    const head = $("[data-testid=section-high] button[aria-expanded]");
    expect(head.getAttribute("aria-expanded")).toBe("true");
    click(head);
    expect(ids($("[data-testid=section-high]"))).toEqual([]);
    expect($("[data-testid=count-high]").textContent).toBe("(1)");
  });
  it("opens a section that holds the focused task even if it would be folded", () => {
    const normals = Array.from({ length: 8 }, (_, i) => mk(`n${i}`, { due_date: `2026-12-${String(10 + i).padStart(2, "0")}` }));
    mount({ tasks: normals, focusTaskId: "n7" });
    expect(ids($("[data-testid=section-normal]"))).toContain("n7");
  });
});

describe("Next up", () => {
  it("shows the top three in section order at the very top", () => {
    mount({ tasks: sample() });
    const strip = $("section[aria-label='Next up']");
    expect(strip).toBeTruthy();
    expect(host.querySelector("[data-testid=queue-body]").children.length).toBeGreaterThan(1);
    const titles = [...strip.querySelectorAll("button")].map((b) => b.querySelector("span.truncate").textContent);
    expect(titles).toEqual(["T-overLowOld", "T-overHighNew", "T-highC"]);
    click(strip.querySelectorAll("button")[0]);
    expect(opened).toEqual(["overLowOld"]);
  });
  it("is above every section", () => {
    mount({ tasks: sample() });
    const order = [...$("[data-testid=queue-body]").children].map((c) => c.getAttribute("data-testid") || c.getAttribute("aria-label") || c.tagName);
    expect(order.indexOf("Next up")).toBeLessThan(order.indexOf("section-overdue"));
  });
});

describe("filters and search", () => {
  const rows = () => [
    mk("w1", { task_type: "walkthrough_item", due_date: "2026-12-10" }),
    mk("w2", { task_type: "walkthrough_item", due_date: "2026-12-30" }),
    mk("m1", { task_type: "mar_check_item", due_date: "2026-12-11", title: "MAR check: refill" }),
    mk("p1", { task_type: "task", due_date: "2026-12-12", title: "Call the plumber" }),
    mk("late", { due_date: "2026-12-01" }),
  ];
  const chip = (label) => byText("[aria-label=Filters] button", label);
  it("offers Due this week, From walkthrough and MAR, and no Repairs chip", () => {
    mount({ tasks: rows() });
    expect($$("[aria-label=Filters] button").map((b) => b.textContent)).toEqual(["Due this week", "From walkthrough", "MAR"]);
  });
  it("From walkthrough / MAR filter by task type", () => {
    mount({ tasks: rows() });
    click(chip("From walkthrough"));
    expect(ids().sort()).toEqual(["w1", "w2"]);
    click(chip("MAR"));
    expect(ids().sort()).toEqual(["m1", "w1", "w2"]);
    click(chip("From walkthrough"));
    click(chip("MAR"));
    expect(ids()).toHaveLength(5);
  });
  it("Due this week keeps today through Sunday only", () => {
    mount({ tasks: rows() });
    click(chip("Due this week"));
    expect(ids().sort()).toEqual(["m1", "p1", "w1"]);
    expect(chip("Due this week").getAttribute("aria-pressed")).toBe("true");
  });
  it("search narrows by title and shows a clear message with a way out", () => {
    mount({ tasks: rows() });
    type($("input[type=search]"), "plumber");
    expect(ids()).toEqual(["p1"]);
    type($("input[type=search]"), "zzzz");
    expect(ids()).toEqual([]);
    expect($("[data-testid=queue-body]").textContent).toMatch(/No tasks match these filters/);
    click(byText("button", "Clear filters"));
    expect(ids()).toHaveLength(5);
  });
});

describe("finished tasks", () => {
  const finished = [mk("d1", { status: "approved" }), mk("c1", { status: "cancelled" })];
  it("hidden by default; 'Show finished' brings them back, read-only, below the open work", () => {
    mount({ tasks: sample(), finishedTasks: finished });
    expect($("[data-testid=section-finished]")).toBeNull();
    expect(host.textContent).toMatch(/Show finished \(2\)/);
    click($("label input[type=checkbox]"));
    const sec = $("[data-testid=section-finished]");
    expect(sec.textContent).toMatch(/T-d1/);
    expect(sec.textContent).toMatch(/Done/);
    expect(sec.textContent).toMatch(/Cancelled/);
    expect(sec.querySelectorAll("[data-testid=card]")).toHaveLength(0); // never drawn as an actionable queue card
    expect($("[data-testid=count-finished]").textContent).toBe("(2)");
    click(byText("section[data-testid=section-finished] button", "T-d1"));
    expect(opened).toEqual(["d1"]);
  });
  it("search applies to finished rows too", () => {
    mount({ tasks: sample(), finishedTasks: finished });
    click($("label input[type=checkbox]"));
    type($("input[type=search]"), "c1");
    expect($("[data-testid=count-finished]").textContent).toBe("(1)");
  });
});

describe("Grouped / Flat", () => {
  const layout = (label) => byText("[aria-label='Queue layout'] button", label);
  it("is Grouped by default for everyone", () => {
    mount({ tasks: sample() });
    expect(layout("Grouped").getAttribute("aria-pressed")).toBe("true");
    expect($("[data-testid=section-overdue]")).toBeTruthy();
  });
  it("Flat is one plain list in the order it was handed, with no sections or Next up", () => {
    mount({ tasks: sample() });
    click(layout("Flat"));
    expect($("[data-testid=flat-list]")).toBeTruthy();
    expect($("section[aria-label='Next up']")).toBeNull();
    expect($("[data-testid=section-overdue]")).toBeNull();
    expect(ids()).toEqual(sample().map((t) => t.id));
  });
  it("remembers the choice per user, across a remount", () => {
    mount({ tasks: sample() });
    click(layout("Flat"));
    expect(localStorage.getItem(queueViewKey("u1"))).toBe("flat");
    act(() => root.unmount());
    root = createRoot(host);
    mount({ tasks: sample() });
    expect(layout("Flat").getAttribute("aria-pressed")).toBe("true");
    act(() => root.unmount());
    root = createRoot(host);
    mount({ tasks: sample(), userId: "u2" });
    expect(layout("Grouped").getAttribute("aria-pressed")).toBe("true");
  });
  it("still works when storage throws", () => {
    const spy = vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => { throw new Error("blocked"); });
    const spy2 = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("blocked"); });
    try {
      mount({ tasks: sample() });
      expect(layout("Grouped").getAttribute("aria-pressed")).toBe("true");
      click(layout("Flat"));
      expect($("[data-testid=flat-list]")).toBeTruthy();
    } finally {
      spy.mockRestore();
      spy2.mockRestore();
    }
  });
});
