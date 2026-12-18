// @vitest-environment jsdom
// Practice keeps a phone draft exactly like a real walkthrough (main's behaviour, kept when #1387 was rebased; #1387's "Practice stores nothing" rule
// was dropped by the owner). The draft is per person + home + week, and Practice has its own key, so the two never mix.
// Through the real WalkthroughForm; only the API, the access hook and the photo control are replaced.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import React from "react";
import { createRoot } from "react-dom/client";
import { act } from "react-dom/test-utils";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
// Added when #1387 was rebased onto main: main's WalkthroughForm reads the signed-in login (useAuth) and the phone width (useIsMobile -> matchMedia).
window.matchMedia = window.matchMedia || ((q) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} }));
vi.mock("@/api/base44Client", () => ({ base44: { entities: { Room: { filter: async () => [] } } } }));
vi.mock("@/lib/AuthContext", () => ({ useAuth: () => ({ user: { id: "user-test-1" }, actualUser: { id: "user-test-1" } }) }));

const ITEMS = [{ id: "i-plain", code: "P01", section: "physical_plant", section_label: "Physical plant", sort: 1, label: "Plain item", per_resident: false, photo_requirement: "optional" }];
vi.mock("@/lib/overseerPortalApi", () => ({
  walkthroughItemsList: vi.fn(async () => ({ ok: true, items: ITEMS })),
  walkthroughStart: vi.fn(async () => ({ ok: true, walkthrough: { id: "wt-1", arrival_at: "2026-12-07T16:00:00Z" } })),
  stampArrival: vi.fn(async () => ({ ok: true })),
  stampDeparture: vi.fn(async () => ({ ok: true })),
  setWalkthroughFixPlan: async () => ({ ok: true, saved: 0, extras: 0 }), submitWalkthrough: vi.fn(async () => ({ ok: true })),
  newClientKey: () => "ck-practice",
  saveAnswers: vi.fn(async () => ({ ok: true })),
}));
vi.mock("@/hooks/useOverseerAccess", () => ({ useOverseerAccess: () => ({ loading: false, access: { portal_open: true } }) }));
vi.mock("@/components/overseer/PhotoCapture", () => ({ default: () => null }));

import WalkthroughForm from "@/components/overseer/WalkthroughForm";
import { draftKey, walkthroughDraftId, weekStartOf } from "@/lib/overseerWalkthroughLogic";
import { todayLA } from "@/lib/dateLA";

let host; let root;
const text = (el) => (el?.textContent || "").replace(/\s+/g, " ").trim();
const button = (label, scope = document) => Array.from(scope.querySelectorAll("button")).find((b) => text(b) === label);
async function click(el) { await act(async () => { el.dispatchEvent(new MouseEvent("click", { bubbles: true })); }); }
async function mountAndAnswer(props) {
  await act(async () => { root.render(<WalkthroughForm sectionsStartOpen facilityId="f1" {...props} />); });
  await act(async () => { await vi.advanceTimersByTimeAsync(0); });
  await click(button("Start"));
  await click(button("Met", document.querySelector('[data-item-id="i-plain"]')));
}

beforeEach(() => { window.localStorage.clear(); vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] }); host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host); });
afterEach(async () => { await act(async () => { root.unmount(); }); host.remove(); vi.useRealTimers(); });

const keyFor = (isPractice) => draftKey(walkthroughDraftId({ userId: "user-test-1", facilityId: "f1", isPractice, weekStart: weekStartOf(todayLA()) }));

describe("Practice keeps its draft on the phone, like a real walkthrough", () => {
  it("answering in Practice writes a draft under Practice's own key, and nothing under the home's real key", async () => {
    await mountAndAnswer({ isPractice: true });
    expect(keyFor(true)).toContain(":practice:");
    const saved = JSON.parse(window.localStorage.getItem(keyFor(true)));
    expect(saved.answers["i-plain"].status).toBe("met");
    expect(saved.isPractice).toBe(true);
    expect(window.localStorage.getItem(keyFor(false))).toBeNull();
  });
  it("reopening Practice brings its draft back", async () => {
    window.localStorage.setItem(keyFor(true), JSON.stringify({
      v: 1, clientKey: "ck-practice", wtId: "wt-1", date: todayLA(), facilityId: null, isPractice: true,
      answers: { "i-plain": { item_id: "i-plain", status: "not_met" } },
    }));
    await act(async () => { root.render(<WalkthroughForm sectionsStartOpen facilityId="f1" isPractice />); });
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    const notMet = button("Not met", document.querySelector('[data-item-id="i-plain"]'));
    expect(notMet.getAttribute("aria-pressed")).toBe("true"); // restored, no Start press needed
  });
  it("a Practice draft is not picked up by the real walkthrough for the same home, and the real one keeps its own draft", async () => {
    window.localStorage.setItem(keyFor(true), JSON.stringify({ v: 1, clientKey: "ck-practice", answers: { "i-plain": { item_id: "i-plain", status: "not_met" } } }));
    await mountAndAnswer({ isPractice: false });
    expect(button("Not met", document.querySelector('[data-item-id="i-plain"]')).getAttribute("aria-pressed")).toBe("false");
    const saved = JSON.parse(window.localStorage.getItem(keyFor(false)));
    expect(saved.answers["i-plain"].status).toBe("met");
  });
});
