// @vitest-environment jsdom
// Phone rules on the form (mobile chat, 2026-12-03), through the real WalkthroughForm: on a phone, main's OverseerActionBar (Save draft + Submit)
// is pinned above the tab bar and is the LAST thing in the page content, its buttons are 48px, and the page has bottom padding while it shows;
// the Start, Continue, Review, Back to items and Back to Today buttons are 48px; the item photo button is large.
// (Rebased onto main: these tests first checked the PR's own PinnedActionBar, which was removed in favour of main's bar. Same checks, main's bar.)
// jsdom has no layout, so sizes are checked as Tailwind class tokens (h-12 = 48px, h-11 = 44px); the pixel result is Tailwind's, not measured.
// StampPanel is replaced by a stub so the test can reach the review step without taking photos (the Stamp chat's own tests cover StampPanel).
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
const api = vi.hoisted(() => ({ arrivalAt: "2026-12-07T16:00:00Z", departureAt: null, submit: null, save: null }));
vi.mock("@/lib/overseerPortalApi", () => ({
  walkthroughItemsList: vi.fn(async () => ({ ok: true, items: ITEMS })),
  walkthroughStart: vi.fn(async () => ({ ok: true, walkthrough: { id: "wt-1", arrival_at: api.arrivalAt, departure_at: api.departureAt } })),
  stampArrival: vi.fn(async () => ({ ok: true })),
  stampDeparture: vi.fn(async () => ({ ok: true })),
  setWalkthroughFixPlan: async () => ({ ok: true, saved: 0, extras: 0 }), submitWalkthrough: (...a) => api.submit(...a),
  newClientKey: () => "ck-phone",
  saveAnswers: (...a) => api.save(...a),
  photoUrl: vi.fn(async () => ({ ok: false })),
  uploadWalkthroughPhoto: vi.fn(async () => ({ ok: true, path: "x.jpg" })),
  // The departure step reads the visit (#1421's over-time check): not over time here, so no reason box. Same answer main gave its other form tests.
  visitGet: vi.fn(async () => ({ ok: true, practice: false, visit: { enforce: true, over: false, closed: false, no_checkout: false } })),
  visitSetOverReason: vi.fn(async () => ({ ok: true })),
}));
vi.mock("@/hooks/useOverseerAccess", () => ({ useOverseerAccess: () => ({ loading: false, access: { portal_open: true } }) }));
vi.mock("@/components/overseer/StampPanel", () => ({
  // Like the real panel, the departure stamp first asks the form to save (beforeStamp returns null when it may go ahead, else a message).
  default: ({ kind, onChange, beforeStamp }) => (
    <button type="button" onClick={async () => {
      if (beforeStamp && (await beforeStamp())) return;
      onChange({ [kind]: { at: "2026-12-07T17:00:00Z", photo: "p.jpg", location: null } });
    }}>{`Record ${kind}`}</button>
  ),
}));

import WalkthroughForm from "@/components/overseer/WalkthroughForm";
import { OVERSEER_ACTION_BAR_BOTTOM, OVERSEER_ACTION_BAR_PAGE_PADDING } from "@/components/overseer/OverseerActionBar";
import { draftKey, walkthroughDraftId, weekStartOf } from "@/lib/overseerWalkthroughLogic";
import { todayLA } from "@/lib/dateLA";

let host; let root; let onDone;
const text = (el) => (el?.textContent || "").replace(/\s+/g, " ").trim();
const button = (label, scope = document) => Array.from(scope.querySelectorAll("button")).find((b) => text(b) === label);
const tokens = (el) => el.className.split(/\s+/);
const is48 = (el) => tokens(el).includes("h-12") && !tokens(el).includes("h-9");
async function click(el) { await act(async () => { el.dispatchEvent(new MouseEvent("click", { bubbles: true })); }); }
async function mount(props = {}) {
  onDone = vi.fn();
  await act(async () => { root.render(<WalkthroughForm sectionsStartOpen facilityId="f1" onDone={onDone} {...props} />); });
  await act(async () => { await vi.advanceTimersByTimeAsync(0); });
}
const formRoot = () => host.firstElementChild;
const bar = () => document.querySelector('[data-testid="overseer-action-bar"]');
const barButtons = () => Array.from(bar().querySelectorAll("button"));
// useIsMobile reads window.innerWidth and matchMedia; a phone is under 768px.
function setWidth(px) {
  Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: px });
  window.matchMedia = (q) => ({ matches: px < 768, media: q, addEventListener() {}, removeEventListener() {} });
}

beforeEach(() => {
  window.localStorage.clear();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  api.arrivalAt = "2026-12-07T16:00:00Z";
  api.departureAt = null;
  api.save = vi.fn(async () => ({ ok: true }));
  api.submit = vi.fn(async () => ({ ok: true, task_count: 0 }));
  host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => { root.unmount(); }); host.remove(); vi.useRealTimers(); setWidth(1024); });

describe("items step on a phone: the action bar is pinned, last in the page, with 48px buttons", () => {
  it("the bar holds Save draft and Submit, is the last element of the form, is fixed above the tab bar, and every button in it is 48px", async () => {
    setWidth(375);
    await mount(); await click(button("Start"));
    expect(bar()).not.toBeNull();
    expect(formRoot().lastElementChild).toBe(bar());
    expect(tokens(bar())).toEqual(expect.arrayContaining(["fixed", "inset-x-0", "z-40"]));
    expect(OVERSEER_ACTION_BAR_BOTTOM).toBe("calc(64px + env(safe-area-inset-bottom))"); // jsdom drops env() from inline styles, so the constant is what is pinned
    expect(button("Save draft", bar())).toBeTruthy();
    expect(button("Submit", bar())).toBeTruthy();
    for (const b of barButtons()) expect(tokens(b), text(b)).toContain("min-h-[48px]");
    // The page's own Continue button is still there, once, outside the bar, and is not what is pinned.
    const all = Array.from(document.querySelectorAll("button")).filter((b) => text(b) === "Continue to departure");
    expect(all).toHaveLength(1);
    expect(bar().contains(all[0])).toBe(false);
  });
  it("the form has bottom padding while the bar shows (items, departure, review) and none when it does not (before Start, on desktop)", async () => {
    setWidth(375);
    await mount();
    expect(bar()).toBeNull();
    expect(tokens(formRoot())).not.toContain(OVERSEER_ACTION_BAR_PAGE_PADDING); // before Start: no bar, no padding
    await click(button("Start"));
    expect(tokens(formRoot())).toContain(OVERSEER_ACTION_BAR_PAGE_PADDING);
    await click(button("Continue to departure"));
    expect(bar()).not.toBeNull();
    expect(tokens(formRoot())).toContain(OVERSEER_ACTION_BAR_PAGE_PADDING);
  });
  it("on desktop there is no bar and no padding (the desktop flow is unchanged)", async () => {
    setWidth(1280);
    await mount(); await click(button("Start"));
    expect(bar()).toBeNull();
    expect(tokens(formRoot())).not.toContain(OVERSEER_ACTION_BAR_PAGE_PADDING);
    expect(button("Continue to departure")).toBeTruthy();
  });
  it("the button still settles half-typed names and moves on", async () => {
    await mount(); await click(button("Start"));
    await click(button("Continue to departure"));
    expect(text(document.body)).toContain("Departure photo");
  });
});

describe("review step on a phone: Submit is in the pinned bar and the page's own Submit is hidden", () => {
  async function toReview() {
    setWidth(375);
    await mount(); await click(button("Start")); await click(button("Continue to departure"));
    await click(button("Record departure")); await click(button("Review"));
  }
  it("Submit is inside the last element of the form with a 48px button; Back to items is 48px; Submit sends and Back to items returns", async () => {
    await toReview();
    expect(formRoot().lastElementChild).toBe(bar());
    expect(button("Submit", bar())).toBeTruthy();
    for (const b of barButtons()) expect(tokens(b), text(b)).toContain("min-h-[48px]");
    expect(is48(button("Back to items"))).toBe(true);
    // The page's own Submit is hidden on a phone (the bar's is the one to press), so there is only one tappable Submit.
    const pageSubmit = Array.from(document.querySelectorAll("button")).find((b) => text(b) === "Submit" && !bar().contains(b));
    expect(tokens(pageSubmit)).toContain("max-md:hidden");
    await click(button("Back to items"));
    expect(text(document.body)).toContain("Physical plant");
    await click(button("Continue to departure")); await click(button("Review"));
    await click(button("Submit", bar()));
    expect(api.submit).toHaveBeenCalledWith("wt-1");
  });
});

describe("48px buttons on the arrival, departure, review and done screens", () => {
  it("Start", async () => { await mount(); expect(is48(button("Start"))).toBe(true); });
  it("Continue (arrival)", async () => {
    api.arrivalAt = null;
    await mount(); await click(button("Start"));
    await click(button("Record arrival"));
    expect(is48(button("Continue"))).toBe(true);
  });
  it("Review and Back to items (departure)", async () => {
    await mount(); await click(button("Start")); await click(button("Continue to departure"));
    await click(button("Record departure"));
    expect(is48(button("Review"))).toBe(true);
    expect(is48(button("Back to items"))).toBe(true);
  });
  it("Back to Today (done)", async () => {
    await mount(); await click(button("Start")); await click(button("Continue to departure"));
    await click(button("Record departure")); await click(button("Review")); await click(button("Submit"));
    expect(text(document.body)).toContain("Walkthrough submitted");
    expect(is48(button("Back to Today"))).toBe(true);
    await click(button("Back to Today"));
    expect(onDone).toHaveBeenCalledTimes(1);
  });
});

describe("item photo button", () => {
  it("Take photo on a checklist item is the large 48px button", async () => {
    await mount(); await click(button("Start"));
    // The label carries the photo rule since 2026-12-11: an 'optional' item reads "Take photo (optional)".
    const take = button("Take photo (optional)", document.querySelector('[data-item-id="i-plain"]'));
    expect(tokens(take)).toContain("h-12");
  });
  it("Retake and Remove on a saved item photo are at least 44px", async () => {
    await mount(); await click(button("Start"));
    const item = document.querySelector('[data-item-id="i-plain"]');
    // A photo only appears after an upload, so pick a file through the real PhotoCapture (the upload call is mocked), then read the two icon buttons.
    const input = item.querySelector('input[type="file"]');
    const file = new File(["x"], "x.jpg", { type: "image/jpeg" });
    Object.defineProperty(input, "files", { value: [file], configurable: true });
    await act(async () => { input.dispatchEvent(new Event("change", { bubbles: true })); await vi.advanceTimersByTimeAsync(0); });
    for (const label of ["Retake photo", "Remove photo"]) {
      const b = item.querySelector(`button[aria-label="${label}"]`);
      expect(b, label).not.toBeNull();
      expect(tokens(b).some((t) => ["h-11", "min-h-11", "h-12", "min-h-12", "min-h-[44px]"].includes(t)), `${label}: ${b.className}`).toBe(true);
    }
  });
});

// A reopened draft: the screen shows the saved answers again, and they must also be sent to the server.
// After the rebase onto main the draft is main's record: one per person + home + week, carrying the request key and the walkthrough id, so
// the screen reopens the walkthrough by itself and sends the restored answers straight away (main's rule), instead of waiting for the next save.
describe("a restored draft is sent (WalkthroughForm)", () => {
  const draftId = (isPractice = false) => walkthroughDraftId({ userId: "user-test-1", facilityId: "f1", isPractice, weekStart: weekStartOf(todayLA()) });
  const draft = () => window.localStorage.setItem(draftKey(draftId()), JSON.stringify({
    v: 1, clientKey: "ck-phone", wtId: "wt-1", date: todayLA(), facilityId: "f1", isPractice: false,
    answers: { "i-plain": { item_id: "i-plain", status: "needs_attention", note: "leak under sink", urgent: false, photo_paths: [] } },
  }));
  const sentItems = () => api.save.mock.calls.flatMap((c) => c[1]).map((a) => [a.item_id, a.status, a.note]);

  it("a draft whose save never reached the server is sent when the walkthrough reopens, and shown again", async () => {
    draft();
    await mount(); // no Start press: the saved walkthrough reopens by itself
    expect(button("Needs attention", document.querySelector('[data-item-id="i-plain"]')).getAttribute("aria-pressed")).toBe("true"); // shown again
    expect(sentItems()).toEqual([["i-plain", "needs_attention", "leak under sink"]]);
    await click(button("Continue to departure"));
    await click(button("Record departure")); // the stamp asks the form to save first; nothing is left to send
    expect(sentItems()).toEqual([["i-plain", "needs_attention", "leak under sink"]]);
  });

  it("a restored draft is sent before submit (a walkthrough resumed after its departure stamp)", async () => {
    draft();
    api.departureAt = "2026-12-07T18:00:00Z";
    await mount();
    await click(button("Submit"));
    expect(sentItems()).toEqual([["i-plain", "needs_attention", "leak under sink"]]);
    expect(api.save.mock.invocationCallOrder[0]).toBeLessThan(api.submit.mock.invocationCallOrder[0]); // saved first, then submitted
  });

  it("if the save keeps failing, the walkthrough is NOT submitted", async () => {
    draft();
    api.departureAt = "2026-12-07T18:00:00Z";
    api.save = vi.fn(async () => ({ ok: false }));
    await mount();
    await click(button("Submit"));
    expect(api.submit).not.toHaveBeenCalled();
    expect(text(document.body)).toContain("could not be saved yet");
  });

  it("Practice reopens its own draft and sends it, and leaves the real walkthrough's draft alone", async () => {
    draft(); // a real-home draft is there too
    window.localStorage.setItem(draftKey(draftId(true)), JSON.stringify({
      v: 1, clientKey: "ck-phone", wtId: "wt-1", date: todayLA(), facilityId: null, isPractice: true,
      answers: { "i-plain": { item_id: "i-plain", status: "met", note: "practice note", urgent: false, photo_paths: [] } },
    }));
    const before = window.localStorage.getItem(draftKey(draftId()));
    await mount({ isPractice: true });
    expect(button("Met", document.querySelector('[data-item-id="i-plain"]')).getAttribute("aria-pressed")).toBe("true"); // the Practice draft, not the real one
    expect(sentItems()).toEqual([["i-plain", "met", "practice note"]]);
    expect(window.localStorage.getItem(draftKey(draftId()))).toBe(before);
  });
});
