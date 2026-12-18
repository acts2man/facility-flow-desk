// @vitest-environment jsdom
// Overseers must not lose work on a phone. The walkthrough draft is kept per person + home + week, keeps the server
// request key (so reopening returns the SAME walkthrough row), is restored when the screen opens again, and is cleared
// on submit. A failed photo upload keeps the photo with Retry / Remove and retries once when signal comes back.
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
import PhotoCapture from "@/components/overseer/PhotoCapture";
import { walkthroughDraftId, weekStartOf, draftKey, draftLookupWeeks } from "@/lib/overseerWalkthroughLogic";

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

describe("draft key: person + home + week", () => {
  it("week = that Monday (Pacific calendar date in, ISO week like the database)", () => {
    expect(weekStartOf("2026-12-03")).toBe("2026-11-30"); // Thursday -> Monday
    expect(weekStartOf("2026-11-30")).toBe("2026-11-30"); // Monday stays
    expect(weekStartOf("2026-12-06")).toBe("2026-11-30"); // Sunday belongs to the week before
    expect(weekStartOf("2027-01-01")).toBe("2026-12-28"); // across a year end
    expect(weekStartOf("not a date")).toBeNull();
    expect(weekStartOf("2026-02-30")).toBeNull();
  });
  it("is the same every time for the same person, home and week, and differs by home or week", () => {
    const a = walkthroughDraftId({ userId: USER, facilityId: FA, isPractice: false, weekStart: "2026-11-30" });
    expect(walkthroughDraftId({ userId: USER, facilityId: FA, isPractice: false, weekStart: weekStartOf("2026-12-05") })).toBe(a);
    expect(walkthroughDraftId({ userId: USER, facilityId: FB, isPractice: false, weekStart: "2026-11-30" })).not.toBe(a);
    expect(walkthroughDraftId({ userId: USER, facilityId: FA, isPractice: false, weekStart: "2026-12-07" })).not.toBe(a);
    expect(walkthroughDraftId({ userId: "someone-else", facilityId: FA, isPractice: false, weekStart: "2026-11-30" })).not.toBe(a);
    expect(walkthroughDraftId({ userId: USER, facilityId: null, isPractice: true, weekStart: "2026-11-30" })).toContain(":practice:");
  });
  it("looks back this week and the two before (the server accepts dates up to 14 days back)", () => {
    expect(draftLookupWeeks("2026-12-03")).toEqual(["2026-11-30", "2026-11-23", "2026-11-16"]);
  });
});

describe("WalkthroughForm keeps answers on the phone", () => {
  it("(a)+(b) restores answers after the screen is closed and reopened, with the SAME request key and draft key", async () => {
    await mount(<WalkthroughForm sectionsStartOpen facilityId={FA} />);
    await click(byText("Start"));
    expect(state.startCalls).toHaveLength(1);
    const firstKey = state.startCalls[0].clientKey;
    expect(window.localStorage.getItem(keyFor(FA))).not.toBeNull();

    await click(byText("Met"));
    expect(byText("Met").getAttribute("aria-pressed")).toBe("true");
    expect(container.querySelector('[data-testid="saved-on-phone"]')?.textContent).toMatch(/^Saved on this phone/);
    const saved = JSON.parse(window.localStorage.getItem(keyFor(FA)));
    expect(saved).toMatchObject({ clientKey: firstKey, wtId: "w1", date: "2026-12-03", answers: { i1: { status: "met" } } });

    await unmount(); // tab killed before the debounced send ran
    expect(state.saveCalls).toHaveLength(0);

    await mount(<WalkthroughForm sectionsStartOpen facilityId={FA} />);
    // Reopened on its own, with the stored key: the server returns the same row, no second walkthrough.
    expect(state.startCalls).toHaveLength(2);
    expect(state.startCalls[1].clientKey).toBe(firstKey);
    expect(state.startCalls[1].date).toBe("2026-12-03");
    expect(byText("Met").getAttribute("aria-pressed")).toBe("true");
    // The restored answer is sent to the server again (it never got there).
    expect(state.saveCalls).toHaveLength(1);
    expect(state.saveCalls[0]).toMatchObject({ id: "w1", patch: [{ item_id: "i1", status: "met" }] });
    await unmount();
  });

  it("(b) a different home, or a later week, does not pick up the draft", async () => {
    await mount(<WalkthroughForm sectionsStartOpen facilityId={FA} />);
    await click(byText("Start"));
    await click(byText("Met"));
    await unmount();

    await mount(<WalkthroughForm sectionsStartOpen facilityId={FB} />);
    expect(byText("Start")).toBeTruthy();
    expect(byText("Continue saved walkthrough")).toBeUndefined();
    expect(state.startCalls).toHaveLength(1); // nothing resumed
    await unmount();

    state.today = "2026-12-28"; // four weeks later: outside the look-back
    await mount(<WalkthroughForm sectionsStartOpen facilityId={FA} />);
    expect(byText("Start")).toBeTruthy();
    expect(state.startCalls).toHaveLength(1);
    await unmount();

    state.today = "2026-12-10"; // next week: still found (dates up to 14 days back are allowed)
    await mount(<WalkthroughForm sectionsStartOpen facilityId={FA} />);
    expect(state.startCalls).toHaveLength(2);
    expect(byText("Met").getAttribute("aria-pressed")).toBe("true");
    await unmount();
  });

  it("keeps the arrival and departure photo paths in the draft", async () => {
    state.wt = { ...state.wt, arrival_at: null };
    state.uploadResults = [{ ok: true, path: "w1/arrival.jpg" }];
    await mount(<WalkthroughForm sectionsStartOpen facilityId={FA} />);
    await click(byText("Start"));
    const input = container.querySelector('input[type="file"]');
    const file = new File(["x"], "a.jpg", { type: "image/jpeg" });
    Object.defineProperty(input, "files", { value: [file], configurable: true });
    await act(async () => { input.dispatchEvent(new Event("change", { bubbles: true })); });
    await settle();
    expect(JSON.parse(window.localStorage.getItem(keyFor(FA))).arrivalPhoto).toEqual(["w1/arrival.jpg"]);
    await unmount();
    await mount(<WalkthroughForm sectionsStartOpen facilityId={FA} />);
    expect(container.textContent).toContain("Arrival photo");
    expect(container.textContent).toContain("Photo saved"); // the restored path is shown
    await unmount();
  });

  it("(c) Submit clears the draft", async () => {
    state.wt = { ...state.wt, departure_at: "2026-12-03T18:00:00Z" };
    await mount(<WalkthroughForm sectionsStartOpen facilityId={FA} />);
    await click(byText("Start"));
    expect(window.localStorage.getItem(keyFor(FA))).not.toBeNull();
    expect(container.textContent).toContain("Review");
    await click(byText("Submit"));
    expect(state.submitCalls).toEqual(["w1"]);
    expect(container.textContent).toContain("Walkthrough submitted");
    expect(window.localStorage.getItem(keyFor(FA))).toBeNull();
    await unmount();
  });

  it("a draft whose walkthrough was already submitted elsewhere is cleared, not reopened", async () => {
    await mount(<WalkthroughForm sectionsStartOpen facilityId={FA} />);
    await click(byText("Start"));
    await click(byText("Met"));
    await unmount();
    state.wt = { ...state.wt, status: "submitted" };
    await mount(<WalkthroughForm sectionsStartOpen facilityId={FA} />);
    expect(container.textContent).toContain("already submitted");
    expect(window.localStorage.getItem(keyFor(FA))).toBeNull();
    await unmount();
  });
});

describe("(e) PhotoCapture keeps a failed photo", () => {
  it("shows Upload failed, Retry uploads the same file again, Remove drops it", async () => {
    const onChange = vi.fn();
    await mount(<PhotoCapture walkthroughId="w1" paths={[]} onChange={onChange} multiple={false} />);
    const input = container.querySelector('input[type="file"]');
    const file = new File(["x"], "p.jpg", { type: "image/jpeg" });
    Object.defineProperty(input, "files", { value: [file], configurable: true });
    await act(async () => { input.dispatchEvent(new Event("change", { bubbles: true })); });
    await settle();
    expect(state.uploadCalls).toHaveLength(1);
    expect(container.textContent).toContain("Upload failed");
    expect(onChange).not.toHaveBeenCalled();

    state.uploadResults = [{ ok: true, path: "w1/p.jpg" }];
    await click(byText("Retry"));
    expect(state.uploadCalls).toHaveLength(2);
    expect(state.uploadCalls[1].file).toBe(file);
    expect(onChange).toHaveBeenCalledWith(["w1/p.jpg"]);
    expect(container.textContent).not.toContain("Upload failed");
    await unmount();

    // Remove
    await mount(<PhotoCapture walkthroughId="w1" paths={[]} onChange={onChange} multiple={false} />);
    const input2 = container.querySelector('input[type="file"]');
    Object.defineProperty(input2, "files", { value: [file], configurable: true });
    await act(async () => { input2.dispatchEvent(new Event("change", { bubbles: true })); });
    await settle();
    expect(container.textContent).toContain("Upload failed");
    await click(byText("Remove"));
    expect(container.textContent).not.toContain("Upload failed");
    await unmount();
  });

  it("retries once by itself when the browser says it is online again", async () => {
    const onChange = vi.fn();
    await mount(<PhotoCapture walkthroughId="w1" paths={[]} onChange={onChange} multiple={false} />);
    const input = container.querySelector('input[type="file"]');
    const file = new File(["x"], "p.jpg", { type: "image/jpeg" });
    Object.defineProperty(input, "files", { value: [file], configurable: true });
    await act(async () => { input.dispatchEvent(new Event("change", { bubbles: true })); });
    await settle();
    expect(state.uploadCalls).toHaveLength(1);

    await act(async () => { window.dispatchEvent(new Event("online")); });
    await settle();
    expect(state.uploadCalls).toHaveLength(2); // automatic retry (fails again)
    expect(state.uploadCalls[1].file).toBe(file);
    expect(container.textContent).toContain("Upload failed");

    await act(async () => { window.dispatchEvent(new Event("online")); });
    await settle();
    expect(state.uploadCalls).toHaveLength(2); // only once
    await unmount();
  });
});
