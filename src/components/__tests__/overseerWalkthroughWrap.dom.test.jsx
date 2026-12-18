// @vitest-environment jsdom
// The end of a walkthrough (owner decisions 2026-12-18), through the real WalkthroughForm: after the departure photo a walkthrough with findings
// goes to the Summary (who fixes each one), then the caregiver list (own due dates, own lines), then Review. Submit saves the plan
// (walkthrough_set_fix_plan) BEFORE walkthrough_submit, and the done screen offers the printed caregiver list, soonest due first.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import React from "react";
import { createRoot } from "react-dom/client";
import { act } from "react-dom/test-utils";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
window.matchMedia = window.matchMedia || ((q) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} }));
vi.mock("@/api/base44Client", () => ({ base44: { entities: { Room: { filter: async () => [] } } } }));
vi.mock("@/lib/AuthContext", () => ({ useAuth: () => ({ user: { id: "user-test-1" }, actualUser: { id: "user-test-1" } }) }));

const ITEMS = [
  { id: "i-clean", code: "K01", section: "kitchen", section_label: "Kitchen", sort: 1, label: "Counters clean", category: "cleaning", per_resident: false, photo_requirement: "optional" },
  { id: "i-file", code: "F01", section: "files", section_label: "Files", sort: 2, label: "CPR cards current", category: "files", per_resident: false, photo_requirement: "optional" },
  { id: "i-ok", code: "K02", section: "kitchen", section_label: "Kitchen", sort: 3, label: "Fridge cold", category: "cleaning", per_resident: false, photo_requirement: "optional" },
];
const api = vi.hoisted(() => ({ calls: [], plan: null }));
vi.mock("@/lib/overseerPortalApi", () => ({
  walkthroughItemsList: vi.fn(async () => ({ ok: true, items: ITEMS })),
  walkthroughStart: vi.fn(async () => ({ ok: true, walkthrough: { id: "wt-1", arrival_at: "2026-12-07T16:00:00Z", departure_at: "2026-12-07T17:00:00Z" } })),
  stampArrival: vi.fn(async () => ({ ok: true })),
  stampDeparture: vi.fn(async () => ({ ok: true })),
  setWalkthroughFixPlan: async (...a) => { api.calls.push(["plan", a]); return api.plan || { ok: true, saved: 2, extras: 1 }; },
  submitWalkthrough: async (...a) => { api.calls.push(["submit", a]); return { ok: true, tasks_created: 3, urgent_alerts: 0 }; },
  newClientKey: () => "ck-wrap",
  saveAnswers: async () => ({ ok: true }),
  photoUrl: vi.fn(async () => ({ ok: false })),
  uploadWalkthroughPhoto: vi.fn(async () => ({ ok: true, path: "x.jpg" })),
  visitGet: vi.fn(async () => ({ ok: true, practice: false, visit: { enforce: true, over: false, closed: false, no_checkout: false } })),
  visitSetOverReason: vi.fn(async () => ({ ok: true })),
}));
vi.mock("@/hooks/useOverseerAccess", () => ({ useOverseerAccess: () => ({ loading: false, access: { portal_open: true } }) }));
vi.mock("@/components/overseer/StampPanel", () => ({ default: ({ kind }) => <button type="button">{`Record ${kind}`}</button> }));

import WalkthroughForm from "@/components/overseer/WalkthroughForm";
import { draftKey, walkthroughDraftId, weekStartOf } from "@/lib/overseerWalkthroughLogic";
import { todayLA } from "@/lib/dateLA";
import { addDays, defaultDue, nextWeekday } from "@/lib/walkthroughWrap";

let host; let root;
const text = (el) => (el?.textContent || "").replace(/\s+/g, " ").trim();
const button = (label, scope = document) => Array.from(scope.querySelectorAll("button")).find((b) => text(b) === label);
const q = (sel) => document.querySelector(sel);
async function click(el) { await act(async () => { el.dispatchEvent(new MouseEvent("click", { bubbles: true })); }); }
async function type(el, value) {
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set;
  await act(async () => { setter.call(el, value); el.dispatchEvent(new Event("input", { bubbles: true })); });
}
async function mount() {
  await act(async () => { root.render(<WalkthroughForm sectionsStartOpen facilityId="f1" onDone={() => {}} />); });
  await act(async () => { await vi.advanceTimersByTimeAsync(0); });
}
function draft(answers) {
  const id = walkthroughDraftId({ userId: "user-test-1", facilityId: "f1", isPractice: false, weekStart: weekStartOf(todayLA()) });
  window.localStorage.setItem(draftKey(id), JSON.stringify({ v: 1, clientKey: "ck-wrap", wtId: "wt-1", date: todayLA(), facilityId: "f1", isPractice: false, answers }));
}
const ans = (id, status, note = "") => ({ item_id: id, status, note, urgent: false, photo_paths: [] });

beforeEach(() => {
  window.localStorage.clear();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  api.calls = []; api.plan = null;
  host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => { root.unmount(); }); host.remove(); vi.useRealTimers(); });

describe("walkthrough wrap-up: Summary, caregiver list, plan before submit, print", () => {
  it("the departure step leads to the Summary; picks start by kind (cleaning = Caregiver, files = I'll fix it); met items are not listed", async () => {
    draft({ "i-clean": ans("i-clean", "not_met", "sticky"), "i-file": ans("i-file", "needs_attention", "2 expired"), "i-ok": ans("i-ok", "met") });
    await mount(); // reopens on Review (departure already stamped)
    expect(text(q('[data-testid="review-wrap-line"]'))).toContain("Caregiver list: 1");
    await click(button("Back to caregiver list"));
    await click(button("‹ Summary"));
    const cards = Array.from(document.querySelectorAll('[data-testid="wt-wrap-item"]'));
    expect(cards.map((c) => text(c))).toEqual([expect.stringContaining("Counters clean"), expect.stringContaining("CPR cards current")]);
    const picked = (card) => card.querySelector('[role="radio"][aria-checked="true"]')?.getAttribute("data-fix");
    expect(cards.map(picked)).toEqual(["caregiver", "self"]);
  });

  it("Submit saves the plan first (each line with its date, her own line too), then submits, then offers Print grouped soonest first", async () => {
    draft({ "i-clean": ans("i-clean", "not_met", "sticky"), "i-file": ans("i-file", "needs_attention", "2 expired") });
    await mount();
    await click(button("Back to caregiver list"));
    await click(button("‹ Summary"));
    // CPR cards are not a repair: only Caregiver / I'll fix it are offered (Leadership is for repairs). Move it to Caregiver and back.
    const fileCard = Array.from(document.querySelectorAll('[data-testid="wt-wrap-item"]')).find((c) => text(c).includes("CPR"));
    expect(fileCard.querySelector('[data-fix="leadership"]')).toBeNull();
    await click(fileCard.querySelector('[data-fix="caregiver"]'));
    await click(fileCard.querySelector('[data-fix="self"]'));
    await click(q('[data-testid="wt-wrap-next"]'));
    // Counters: due tomorrow. Plus her own line, on the list's day (Thursday).
    const item = q('[data-testid="wt-cg-item"]');
    await click(item.querySelector('[data-testid="wt-cg-due"]'));
    await click(button("Tomorrow", item));
    await type(q('[data-testid="wt-cg-extra-input"]'), "Wipe patio table");
    await click(q('[data-testid="wt-cg-extra-add"]'));
    await click(q('[data-testid="wt-cg-next"]'));
    await click(button("Submit"));

    expect(api.calls.map((c) => c[0])).toEqual(["plan", "submit"]);
    const today = todayLA();
    const tomorrow = addDays(today, 1);
    const [wtId, plan, extras] = api.calls[0][1];
    expect(wtId).toBe("wt-1");
    expect(plan).toEqual([
      { item_id: "i-clean", resident_label: null, fix_by: "caregiver", due_date: tomorrow },
      { item_id: "i-file", resident_label: null, fix_by: "self", due_date: null },
    ]);
    expect(extras).toEqual([{ text: "Wipe patio table", due_date: defaultDue(today) }]);

    expect(button("Print caregiver list")).toBeTruthy();
    const groups = Array.from(document.querySelectorAll('[data-testid="wt-print-group"]')).map((g) => text(g));
    expect(groups).toHaveLength(defaultDue(today) === tomorrow ? 1 : 2);
    expect(groups[0]).toContain("Counters clean");
    expect(text(q('[data-testid="wt-caregiver-print"]'))).not.toMatch(/overseer/i);
    expect(nextWeekday(today, 4) > today).toBe(true);
  });

  it("a refused plan stops the submit and shows the database's words", async () => {
    api.plan = { ok: false, error: "This walkthrough was already sent." };
    draft({ "i-clean": ans("i-clean", "not_met", "sticky") });
    await mount();
    await click(button("Submit"));
    expect(api.calls.map((c) => c[0])).toEqual(["plan"]);
    expect(text(document.body)).toContain("This walkthrough was already sent.");
  });

  it("with no findings and no lines the plan is not called and Review goes straight back to items", async () => {
    draft({ "i-ok": ans("i-ok", "met") });
    await mount();
    expect(button("Back to items")).toBeTruthy();
    expect(q('[data-testid="review-wrap-line"]')).toBeNull();
    await click(button("Submit"));
    expect(api.calls.map((c) => c[0])).toEqual(["submit"]);
    expect(button("Print caregiver list")).toBeUndefined();
  });
});
