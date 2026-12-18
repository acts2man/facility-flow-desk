// @vitest-environment jsdom
// #1420 fixes. (1) A draft belongs to the walkthrough it was saved under: if that walkthrough was cancelled and a new one starts, the old answers
// are NOT sent to, or shown in, the new one (main's behaviour). (2) A draft from before per-person rows (a person answer with no row_id) is
// dropped on load, never shown unlabeled and never converted.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import React from "react";
import { createRoot } from "react-dom/client";
import { act } from "react-dom/test-utils";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
// jsdom has no matchMedia; useIsMobile needs one (jsdom's default width, 1024px, is desktop).
window.matchMedia = window.matchMedia || ((q) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} }));

const FA = "11111111-1111-4111-8111-111111111111";
const FB = "22222222-2222-4222-8222-222222222222";
const USER = "99999999-9999-4999-8999-999999999999";

const state = vi.hoisted(() => ({
  today: "2026-12-03",
  access: { portal_open: true },
  wt: null,
  startCalls: [],
  saveCalls: [],
  submitCalls: [],
  uploadResults: [],
  uploadCalls: [],
}));

vi.mock("@/api/base44Client", () => ({ base44: { entities: { Room: { filter: async () => [] } } } }));
vi.mock("@/lib/AuthContext", () => ({ useAuth: () => ({ user: { id: USER }, actualUser: { id: USER } }) }));
vi.mock("@/hooks/useOverseerAccess", () => ({ useOverseerAccess: () => ({ loading: false, access: state.access }) }));
vi.mock("@/lib/dateLA", async (orig) => ({ ...(await orig()), todayLA: () => state.today }));
vi.mock("@/lib/overseerPortalApi", () => {
  let n = 0;
  return {
    newClientKey: () => `key-${++n}`,
    walkthroughItemsList: async () => ({
      ok: true,
      items: [{ id: "i1", section: "s1", section_label: "Kitchen", label: "Floors clean", sort: 1, photo_requirement: "optional" }],
    }),
    walkthroughStart: async (facilityId, date, clientKey) => {
      state.startCalls.push({ facilityId, date, clientKey });
      return { ok: true, walkthrough: { ...state.wt } };
    },
    stampArrival: async () => ({ ok: true, arrival_at: "2026-12-03T17:00:00Z" }),
    stampDeparture: async () => ({ ok: true, departure_at: "2026-12-03T18:00:00Z" }),
    saveAnswers: async (id, patch) => { state.saveCalls.push({ id, patch }); return { ok: true }; },
    setWalkthroughFixPlan: async () => ({ ok: true, saved: 0, extras: 0 }), submitWalkthrough: async (id) => { state.submitCalls.push(id); return { ok: true, tasks_created: 0, urgent_alerts: 0 }; },
    uploadWalkthroughPhoto: async (walkthroughId, file) => {
      state.uploadCalls.push({ walkthroughId, file });
      return state.uploadResults.shift() || { ok: false, error: "Network error" };
    },
    photoUrl: async () => ({ ok: false }),
    visitGet: async () => ({ ok: true, practice: false, visit: { enforce: true, over: false, closed: false, no_checkout: false } }),
    visitSetOverReason: async () => ({ ok: true }),
  };
});

import WalkthroughForm from "@/components/overseer/WalkthroughForm";
import { walkthroughDraftId, weekStartOf, draftKey, loadDraft, findWalkthroughDraft, hasUnlabeledPersonRows } from "@/lib/overseerWalkthroughLogic";

let container, root;
async function mount(el) {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => { root.render(el); });
  await settle();
}
async function unmount() {
  await act(async () => { root.unmount(); });
  container.remove();
}
async function settle() {
  for (let i = 0; i < 5; i += 1) await act(async () => { await Promise.resolve(); });
}
const byText = (txt) => [...container.querySelectorAll("button")].find((b) => b.textContent.trim() === txt);
async function click(btn) { await act(async () => { btn.dispatchEvent(new MouseEvent("click", { bubbles: true })); }); await settle(); }
const keyFor = (facilityId, isPractice = false, today = state.today) =>
  draftKey(walkthroughDraftId({ userId: USER, facilityId, isPractice, weekStart: weekStartOf(today) }));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  window.localStorage.clear();
  Object.assign(state, {
    today: "2026-12-03", access: { portal_open: true },
    wt: { id: "w1", status: "draft", facility_id: FA, arrival_at: "2026-12-03T17:00:00Z", departure_at: null },
    startCalls: [], saveCalls: [], submitCalls: [], uploadResults: [], uploadCalls: [],
  });
});
afterEach(() => { vi.useRealTimers(); });


describe("(1) a cancelled walkthrough's answers do not carry into the next walkthrough", () => {
  it("draft saved for A, A cancelled, B starts: B gets none of A's answers", async () => {
    await mount(<WalkthroughForm sectionsStartOpen facilityId={FA} />);
    await click(byText("Start"));
    await click(byText("Met"));
    expect(JSON.parse(window.localStorage.getItem(keyFor(FA))).answers.i1.status).toBe("met");
    await unmount(); // closed before anything was sent
    expect(state.saveCalls).toHaveLength(0);

    // Reopen: the server says A was cancelled.
    state.wt = { id: "wA", status: "cancelled", facility_id: FA };
    await mount(<WalkthroughForm sectionsStartOpen facilityId={FA} />);
    expect(container.textContent).toContain("cancelled");
    expect(window.localStorage.getItem(keyFor(FA))).toBeNull();

    // Start B (a new row, new request key).
    state.wt = { id: "wB", status: "draft", facility_id: FA, arrival_at: "2026-12-03T17:00:00Z", departure_at: null };
    await click(byText("Start"));
    await act(async () => { vi.advanceTimersByTime(5000); });
    await settle();
    // Nothing of A reached B, and nothing of A is on the screen.
    expect(state.saveCalls.filter((c) => c.id === "wB")).toEqual([]);
    expect(state.saveCalls).toHaveLength(0);
    expect(byText("Met").getAttribute("aria-pressed")).not.toBe("true");
    // B has its own request key.
    const keys = state.startCalls.map((c) => c.clientKey);
    expect(keys.at(-1)).not.toBe(keys[0]);
    await unmount();
  });

  it("the SAME walkthrough still gets its restored answers sent (the fix is not 'never resend')", async () => {
    await mount(<WalkthroughForm sectionsStartOpen facilityId={FA} />);
    await click(byText("Start"));
    await click(byText("Met"));
    await unmount();
    await mount(<WalkthroughForm sectionsStartOpen facilityId={FA} />);
    expect(state.saveCalls).toHaveLength(1);
    expect(state.saveCalls[0]).toMatchObject({ id: "w1", patch: [{ item_id: "i1", status: "met" }] });
    await unmount();
  });
});

describe("(1b) the server returns a DIFFERENT walkthrough id (not cancelled): the draft is cleared, not relabelled", () => {
  it("id differs, reopen, reopen again: nothing is sent and the old answer never comes back", async () => {
    await mount(<WalkthroughForm sectionsStartOpen facilityId={FA} />);
    await click(byText("Start"));
    await click(byText("Met")); // draft saved under w1, never sent
    expect(JSON.parse(window.localStorage.getItem(keyFor(FA))).wtId).toBe("w1");
    await unmount();
    expect(state.saveCalls).toHaveLength(0);

    // First reopen: the same request key now answers with another walkthrough (w2), still open.
    state.wt = { id: "w2", status: "draft", facility_id: FA, arrival_at: "2026-12-03T17:00:00Z", departure_at: null };
    await mount(<WalkthroughForm sectionsStartOpen facilityId={FA} />);
    await act(async () => { vi.advanceTimersByTime(5000); });
    await settle();
    expect(state.saveCalls).toEqual([]);
    expect(byText("Met").getAttribute("aria-pressed")).not.toBe("true");
    // The stored draft no longer carries the old answer (cleared, not relabelled with w2).
    const stored = window.localStorage.getItem(keyFor(FA));
    expect(stored === null || !("i1" in (JSON.parse(stored).answers || {}))).toBe(true);
    await unmount();

    // Second reopen: this is where the old answer used to be sent, because the draft now said "w2".
    await mount(<WalkthroughForm sectionsStartOpen facilityId={FA} />);
    await act(async () => { vi.advanceTimersByTime(5000); });
    await settle();
    expect(state.saveCalls).toEqual([]);
    expect(byText("Met").getAttribute("aria-pressed")).not.toBe("true");
    await unmount();
  });
});

describe("(2) old-shape drafts (person answers with no row_id) are dropped on load", () => {
  const oldDraft = (answers) => ({ v: 1, clientKey: "old-key", wtId: "w1", date: "2026-12-03", answers, savedAt: 1 });

  it("hasUnlabeledPersonRows: a person answer with no row_id is old-shape; with a row_id, or an ordinary answer, is fine", () => {
    expect(hasUnlabeledPersonRows(oldDraft({ i2: { status: "met", resident_label: "Mary" } }))).toBe(true);
    expect(hasUnlabeledPersonRows(oldDraft({ "i2#r1": { item_id: "i2", status: "met", resident_label: "Mary" } }))).toBe(true); // row key, row_id missing
    expect(hasUnlabeledPersonRows(oldDraft({ "i2#r1": { item_id: "i2", row_id: "r1", status: "met", resident_label: "Mary" } }))).toBe(false);
    expect(hasUnlabeledPersonRows(oldDraft({ i1: { status: "met", note: "ok" } }))).toBe(false);
    expect(hasUnlabeledPersonRows(oldDraft({}))).toBe(false);
    expect(hasUnlabeledPersonRows(null)).toBe(false);
  });

  it("loadDraft returns null and removes an old-shape draft; findWalkthroughDraft therefore finds none", () => {
    const id = walkthroughDraftId({ userId: USER, facilityId: FA, isPractice: false, weekStart: weekStartOf(state.today) });
    window.localStorage.setItem(draftKey(id), JSON.stringify(oldDraft({ i2: { status: "met", resident_label: "Mary" } })));
    expect(findWalkthroughDraft(window.localStorage, { userId: USER, facilityId: FA, isPractice: false, todayYmd: state.today })).toBeNull();
    expect(window.localStorage.getItem(draftKey(id))).toBeNull();
    // a current-shape draft is untouched
    window.localStorage.setItem(draftKey(id), JSON.stringify(oldDraft({ i1: { status: "met" }, "i2#r1": { item_id: "i2", row_id: "r1", resident_label: "Mary", status: "met" } })));
    expect(loadDraft(window.localStorage, id)?.answers?.i1?.status).toBe("met");
  });

  it("on screen: an old-shape draft is not restored, not shown, and the walkthrough is not resumed under its old key", async () => {
    window.localStorage.setItem(keyFor(FA), JSON.stringify(oldDraft({ i1: { status: "met" }, i2: { status: "met", resident_label: "Mary Unlabeled" } })));
    await mount(<WalkthroughForm sectionsStartOpen facilityId={FA} />);
    expect(state.startCalls).toHaveLength(0); // not resumed
    expect(container.textContent).not.toContain("Mary Unlabeled");
    expect(window.localStorage.getItem(keyFor(FA))).toBeNull();
    expect(state.saveCalls).toHaveLength(0);
    await click(byText("Start")); // a fresh start gets a NEW key
    expect(state.startCalls).toHaveLength(1);
    expect(state.startCalls[0].clientKey).not.toBe("old-key");
    expect(byText("Met").getAttribute("aria-pressed")).not.toBe("true");
    await unmount();
  });
});
