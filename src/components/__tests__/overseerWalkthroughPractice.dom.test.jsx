// @vitest-environment jsdom
// Phone rule: Practice stores nothing on the phone (no draft written, none read, none deleted); a real walkthrough still keeps its draft.
// Through the real WalkthroughForm; only the API, the access hook and the photo control are replaced.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import React from "react";
import { createRoot } from "react-dom/client";
import { act } from "react-dom/test-utils";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
// Added when #1387 was rebased onto main: main's WalkthroughForm reads the signed-in login (useAuth) and the phone width (useIsMobile -> matchMedia).
window.matchMedia = window.matchMedia || ((q) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} }));
vi.mock("@/lib/AuthContext", () => ({ useAuth: () => ({ user: { id: "user-test-1" }, actualUser: { id: "user-test-1" } }) }));

const ITEMS = [{ id: "i-plain", code: "P01", section: "physical_plant", section_label: "Physical plant", sort: 1, label: "Plain item", per_resident: false, photo_requirement: "optional" }];
vi.mock("@/lib/overseerPortalApi", () => ({
  walkthroughItemsList: vi.fn(async () => ({ ok: true, items: ITEMS })),
  walkthroughStart: vi.fn(async () => ({ ok: true, walkthrough: { id: "wt-1", arrival_at: "2026-12-07T16:00:00Z" } })),
  stampArrival: vi.fn(async () => ({ ok: true })),
  stampDeparture: vi.fn(async () => ({ ok: true })),
  submitWalkthrough: vi.fn(async () => ({ ok: true })),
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
  await act(async () => { root.render(<WalkthroughForm facilityId="f1" {...props} />); });
  await act(async () => { await vi.advanceTimersByTimeAsync(0); });
  await click(button("Start"));
  await click(button("Met", document.querySelector('[data-item-id="i-plain"]')));
}

beforeEach(() => { window.localStorage.clear(); vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] }); host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host); });
afterEach(async () => { await act(async () => { root.unmount(); }); host.remove(); vi.useRealTimers(); });

describe("Practice stores nothing on the phone", () => {
  it("answering in Practice writes no draft", async () => {
    await mountAndAnswer({ isPractice: true });
    expect(window.localStorage.length).toBe(0);
  });
  it("Practice does not read a draft that is already there, and does not delete it", async () => {
    const stale = JSON.stringify({ answers: { "i-plain": { status: "not_met" } } });
    window.localStorage.setItem(draftKey("ck-practice"), stale);
    await mountAndAnswer({ isPractice: true });
    expect(window.localStorage.getItem(draftKey("ck-practice"))).toBe(stale);
    expect(text(document.querySelector('[data-item-id="i-plain"]'))).not.toContain("Not met selected");
    const notMet = button("Not met", document.querySelector('[data-item-id="i-plain"]'));
    expect(notMet.getAttribute("aria-pressed")).toBe("false"); // the stale "not_met" was not loaded
  });
  it("a real walkthrough (not Practice) still keeps its draft", async () => {
    await mountAndAnswer({ isPractice: false });
    // Main keeps one draft per person + home + week (not per request key), so that is where it is looked for.
    const key = draftKey(walkthroughDraftId({ userId: "user-test-1", facilityId: "f1", isPractice: false, weekStart: weekStartOf(todayLA()) }));
    const saved = JSON.parse(window.localStorage.getItem(key));
    expect(saved.answers["i-plain"].status).toBe("met");
  });
});
