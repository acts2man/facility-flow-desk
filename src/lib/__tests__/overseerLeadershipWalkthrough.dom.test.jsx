// @vitest-environment jsdom
// Leadership opens a home's Walkthrough tab, taps a past walkthrough and reads it. The overseer sees no new controls.
// The data layer is mocked (no live call is made); what is proven is what the screen does with each answer.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import React from "react";
import { createRoot } from "react-dom/client";
import { act } from "react-dom/test-utils";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
globalThis.React = React;

const FA = "11111111-1111-4111-8111-111111111111";
const W1 = "22222222-2222-4222-8222-222222222222";
const T_OPEN = "33333333-3333-4333-8333-333333333331";
const T_CLOSED = "33333333-3333-4333-8333-333333333332";

const state = vi.hoisted(() => ({
  access: { is_leadership: true },
  listCalls: [], getCalls: [], todayCalls: [], todayOk: true, photoFail: new Set(), photoCalls: [],
}));

vi.mock("@/hooks/useOverseerAccess", () => ({ useOverseerAccess: () => ({ loading: false, access: state.access }) }));
// The walkthrough opens through WalkthroughEntry, which reads the guided-visit switch for an overseer. Off here, so these tests see today's form.
vi.mock("@/hooks/useOverseerRules", () => ({ useOverseerRules: () => ({ rules: { "page_open.visit_guide": "false" }, loading: false }) }));
vi.mock("@/components/overseer/WalkthroughForm", () => ({ default: () => <div data-testid="wt-form">overseer form</div> }));
vi.mock("@/components/overseer/OverseerToday", () => ({ default: () => <div data-testid="today">today</div> }));
vi.mock("@/lib/overseerPortalApi", () => ({
  PHOTO_BUCKET: "walkthrough-photos",
  listForHome: async (f) => { state.listCalls.push(f); return { ok: true, walkthroughs: [
    { id: W1, week_start: "2026-11-30", walkthrough_date: "2026-12-04", status: "submitted", is_practice: false, counts: { met: 1, needs_attention: 1, not_met: 1 } },
  ] }; },
  getWalkthrough: async (id) => { state.getCalls.push(id); return { ok: true,
    walkthrough: { id, status: "submitted", facility_id: FA, is_practice: false, arrival_at: "2026-12-04T17:00:00Z", departure_at: "2026-12-04T18:30:00Z" },
    answers: [
      { id: "a1", item_id: "i1", label: "Floors clean", status: "met", note: null, urgent: false, photo_paths: [] },
      { id: "a2", item_id: "i2", label: "Leaking tap", status: "not_met", note: "Drips all day", urgent: true, photo_paths: [`${W1}/ok.jpg`, `${W1}/bad.jpg`], task_id: T_OPEN, maintenance_route: "refer" },
      { id: "a3", item_id: "i3", label: "Pantry stocked", status: "needs_attention", note: "Low on rice", urgent: false, photo_paths: [], task_id: T_CLOSED },
    ] }; },
  overseerToday: async (f) => { state.todayCalls.push(f); return state.todayOk
    ? { ok: true, tasks: [{ id: T_OPEN, status: "pending", due_date: "2026-12-10" }] } : { ok: false, error: "Not available yet." }; },
}));
vi.mock("@/lib/overseerLeadershipWalkthroughApi", () => ({
  signedPhotoUrl: async (p) => { state.photoCalls.push(p); return state.photoFail.has(p) ? { ok: false } : { ok: true, url: `https://signed.example/${p}` }; },
  loadHomeOverseers: async () => ({ ok: true, names: ["Pat Lee"] }),
}));

import OverseerHomeTabs from "@/components/overseer/OverseerHomeTabs";
import { filterAnswers, nextAnswerFilter } from "@/lib/overseerLeadershipWalkthroughLogic";

function setWidth(px) {
  Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: px });
  window.matchMedia = (q) => ({ matches: px < 768, media: q, addEventListener() {}, removeEventListener() {} });
}
let container, root;
async function settle() { for (let i = 0; i < 8; i += 1) await act(async () => { await Promise.resolve(); }); }
async function mount(el) {
  container = document.createElement("div"); document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => { root.render(el); }); await settle();
}
const buttons = () => [...container.querySelectorAll("button")];
const byText = (re) => buttons().find((b) => re.test(b.textContent));
async function click(btn) { await act(async () => { btn.dispatchEvent(new MouseEvent("click", { bubbles: true })); }); await settle(); }
const tabEl = () => <OverseerHomeTabs facilityId={FA} isPractice={false} careHome={{ id: "c1" }} tab="walkthrough" />;

beforeEach(() => {
  state.access = { is_leadership: true };
  state.listCalls = []; state.getCalls = []; state.todayCalls = []; state.photoCalls = [];
  state.todayOk = true; state.photoFail = new Set([`${W1}/bad.jpg`]);
  setWidth(375);
});
afterEach(async () => { await act(async () => { root.unmount(); }); container.remove(); document.body.innerHTML = ""; setWidth(1024); });

describe("leadership branch", () => {
  it("lists past walkthroughs with counts, and shows no overseer form", async () => {
    await mount(tabEl());
    expect(state.listCalls).toEqual([FA]);
    expect(container.querySelector('[data-testid="wt-form"]')).toBeNull();
    expect(container.textContent).toContain("Dec 4, 2026 - Submitted");
    expect(container.textContent).toContain("Met 1, Needs attention 1, Not met 1");
    expect(state.getCalls).toEqual([]); // nothing opened yet
  });

  it("tapping a row shows overseer, every answer, notes, urgent flag, task open/closed and photos", async () => {
    await mount(tabEl());
    await click(byText(/Dec 4, 2026/));
    expect(state.getCalls).toEqual([W1]);
    expect(state.todayCalls).toEqual([FA]);
    const text = container.textContent;
    expect(text).toContain("Pat Lee");
    expect(text).toContain("Floors clean"); expect(text).toContain("Leaking tap"); expect(text).toContain("Pantry stocked");
    expect(text).toContain("Drips all day"); expect(text).toContain("Low on rice");
    expect(text).toContain("Urgent");
    expect(text).toContain("Forward to leadership");
    const tasks = [...container.querySelectorAll('[data-testid="lw-task"]')].map((n) => n.textContent);
    expect(tasks).toHaveLength(2);
    expect(tasks[0]).toContain("Open"); expect(tasks[0]).toContain("Due 2026-12-10");
    expect(tasks[1]).toContain("Closed");
    expect(container.querySelectorAll('[data-testid="lw-answer"]')).toHaveLength(3);
  });

  it("loads photos through a signed URL and shows a fallback with Try again when one fails", async () => {
    await mount(tabEl());
    await click(byText(/Dec 4, 2026/));
    const imgs = [...container.querySelectorAll("img")];
    expect(imgs).toHaveLength(1);
    expect(imgs[0].getAttribute("src")).toBe(`https://signed.example/${W1}/ok.jpg`);
    expect(container.textContent).toContain("Photo could not be loaded.");
    state.photoFail = new Set(); // the link now works
    await click(byText(/Try again/));
    expect(container.querySelectorAll("img")).toHaveLength(2);
    expect(container.textContent).not.toContain("Photo could not be loaded.");
  });

  it("falls back when the image itself fails to render", async () => {
    await mount(tabEl());
    await click(byText(/Dec 4, 2026/));
    const img = container.querySelector("img");
    await act(async () => { img.dispatchEvent(new Event("error")); }); await settle();
    expect(container.textContent).toContain("Photo could not be loaded.");
  });

  it("says task status could not be loaded instead of calling tasks closed when overseer_today fails", async () => {
    state.todayOk = false;
    await mount(tabEl());
    await click(byText(/Dec 4, 2026/));
    const tasks = [...container.querySelectorAll('[data-testid="lw-task"]')].map((n) => n.textContent);
    expect(tasks).toHaveLength(2);
    for (const t of tasks) { expect(t).toContain("Task status could not be loaded."); expect(t).not.toContain("Closed"); }
  });

  it("phone tap sizes: row and Try again carry the 44px phone height; nothing changes on desktop classes", async () => {
    await mount(tabEl());
    const row = byText(/Dec 4, 2026/);
    expect(row.classList.contains("max-md:min-h-[44px]")).toBe(true);
    await click(row);
    expect(byText(/Try again/).classList.contains("max-md:min-h-[44px]")).toBe(true);
    for (const b of buttons()) expect(b.className).not.toMatch(/(^|\s)min-h-\[44px\]/); // every phone class is max-md:
  });

  it("tapping the row again closes it", async () => {
    await mount(tabEl());
    const row = byText(/Dec 4, 2026/);
    await click(row);
    expect(container.querySelector('[data-testid="lw-detail"]')).not.toBeNull();
    await click(byText(/Dec 4, 2026/));
    expect(container.querySelector('[data-testid="lw-detail"]')).toBeNull();
  });

  it("count chips are buttons: a tap shows only those answers, the same tap again shows all", async () => {
    await mount(tabEl());
    await click(byText(/Dec 4, 2026/));
    const answers = () => [...container.querySelectorAll('[data-testid="lw-answer"]')].map((n) => n.textContent);
    const chip = (k) => container.querySelector(`[data-testid="lw-chip-${k}"]`);
    expect(answers()).toHaveLength(3);
    await click(chip("urgent"));
    expect(chip("urgent").getAttribute("aria-pressed")).toBe("true");
    expect(answers()).toHaveLength(1); expect(answers()[0]).toContain("Leaking tap");
    expect(container.querySelector('[data-testid="lw-filter-note"]').textContent).toContain("Showing 1 of 3 answers.");
    await click(chip("urgent"));
    expect(answers()).toHaveLength(3);
    expect(container.querySelector('[data-testid="lw-filter-note"]')).toBeNull();
    await click(chip("needs_attention"));
    expect(answers()).toHaveLength(1); expect(answers()[0]).toContain("Pantry stocked");
    await click(chip("met"));
    expect(answers()).toHaveLength(1); expect(answers()[0]).toContain("Floors clean");
    await click(chip("tasks"));
    expect(answers()).toHaveLength(2);
    await click(byText(/^Show all$/));
    expect(answers()).toHaveLength(3);
    await click(chip("not_met"));
    expect(answers()).toHaveLength(1);
    await click(chip("all"));
    expect(answers()).toHaveLength(3);
  });

  it("the Today tab and practice mode are untouched", async () => {
    await mount(<OverseerHomeTabs facilityId={FA} isPractice={false} careHome={{}} tab="today" />);
    expect(container.querySelector('[data-testid="today"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="leadership-walkthroughs"]')).toBeNull();
  });
});

describe("overseer branch is unchanged", () => {
  it("an overseer gets the form and her old counts list, with no leadership controls", async () => {
    state.access = { is_overseer: true, is_leadership: false };
    await mount(tabEl());
    expect(container.querySelector('[data-testid="wt-form"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="leadership-walkthroughs"]')).toBeNull();
    expect(container.textContent).toContain("Past walkthroughs");
    expect(container.textContent).toContain("Week of 2026-11-30 - submitted - Met 1, Needs attention 1, Not met 1");
    expect(byText(/Dec 4, 2026/)).toBeUndefined();
    expect(state.getCalls).toEqual([]);
  });

  it("practice mode keeps the form even for a leadership login", async () => {
    await mount(<OverseerHomeTabs facilityId={null} isPractice={true} careHome={undefined} tab="walkthrough" />);
    expect(container.querySelector('[data-testid="wt-form"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="leadership-walkthroughs"]')).toBeNull();
  });

  it("no access answer at all behaves like the overseer path", async () => {
    state.access = null;
    await mount(tabEl());
    expect(container.querySelector('[data-testid="wt-form"]')).not.toBeNull();
  });
});

describe("answer filter rules", () => {
  const list = [
    { id: 1, status: "met", urgent: false, task: { kind: "none" } },
    { id: 2, status: "not_met", urgent: true, task: { kind: "open" } },
    { id: 3, status: "needs_attention", urgent: false, task: { kind: "closed" } },
    { id: 4, status: "na", urgent: false, task: { kind: "none" } },
  ];
  it("filters by status, urgent and task", () => {
    expect(filterAnswers(list, "all").map((a) => a.id)).toEqual([1, 2, 3, 4]);
    expect(filterAnswers(list, "met").map((a) => a.id)).toEqual([1]);
    expect(filterAnswers(list, "not_met").map((a) => a.id)).toEqual([2]);
    expect(filterAnswers(list, "needs_attention").map((a) => a.id)).toEqual([3]);
    expect(filterAnswers(list, "urgent").map((a) => a.id)).toEqual([2]);
    expect(filterAnswers(list, "tasks").map((a) => a.id)).toEqual([2, 3]);
    expect(filterAnswers(list, "bogus")).toHaveLength(4);
    expect(filterAnswers(null, "met")).toEqual([]);
  });
  it("the same chip twice goes back to all; an unknown chip means all", () => {
    expect(nextAnswerFilter("all", "urgent")).toBe("urgent");
    expect(nextAnswerFilter("urgent", "urgent")).toBe("all");
    expect(nextAnswerFilter("urgent", "met")).toBe("met");
    expect(nextAnswerFilter("met", "all")).toBe("all");
    expect(nextAnswerFilter("met", "nope")).toBe("all");
  });
});
