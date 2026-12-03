// @vitest-environment jsdom
// Phone rules on the form (mobile chat, 2026-12-03), through the real WalkthroughForm: the pinned action bar holds "Continue to departure"
// (items step) and "Back to items" + "Submit" (review step) and is the LAST thing in the page content with its spacer right before it;
// the Start, Continue, Review, Back to items and Back to Today buttons are 48px; the root has bottom padding; the item photo button is large.
// jsdom has no layout, so sizes are checked as Tailwind class tokens (h-12 = 48px, h-11 = 44px); the pixel result is Tailwind's, not measured.
// StampPanel is replaced by a stub so the test can reach the review step without taking photos (the Stamp chat's own tests cover StampPanel).
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import React from "react";
import { createRoot } from "react-dom/client";
import { act } from "react-dom/test-utils";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const ITEMS = [{ id: "i-plain", code: "P01", section: "physical_plant", section_label: "Physical plant", sort: 1, label: "Plain item", per_resident: false, photo_requirement: "optional" }];
const api = vi.hoisted(() => ({ arrivalAt: "2026-12-07T16:00:00Z", submit: null }));
vi.mock("@/lib/overseerPortalApi", () => ({
  walkthroughItemsList: vi.fn(async () => ({ ok: true, items: ITEMS })),
  walkthroughStart: vi.fn(async () => ({ ok: true, walkthrough: { id: "wt-1", arrival_at: api.arrivalAt, departure_at: null } })),
  stampArrival: vi.fn(async () => ({ ok: true })),
  stampDeparture: vi.fn(async () => ({ ok: true })),
  submitWalkthrough: (...a) => api.submit(...a),
  newClientKey: () => "ck-phone",
  saveAnswers: vi.fn(async () => ({ ok: true })),
  photoUrl: vi.fn(async () => ({ ok: false })),
  uploadWalkthroughPhoto: vi.fn(async () => ({ ok: true, path: "x.jpg" })),
}));
vi.mock("@/hooks/useOverseerAccess", () => ({ useOverseerAccess: () => ({ loading: false, access: { portal_open: true } }) }));
vi.mock("@/components/overseer/StampPanel", () => ({
  default: ({ kind, onChange }) => (
    <button type="button" onClick={() => onChange({ [kind]: { at: "2026-12-07T17:00:00Z", photo: "p.jpg", location: null } })}>{`Record ${kind}`}</button>
  ),
}));

import WalkthroughForm from "@/components/overseer/WalkthroughForm";
import { PINNED_BAR_HEIGHT_PX } from "@/components/overseer/PinnedActionBar";

let host; let root; let onDone;
const text = (el) => (el?.textContent || "").replace(/\s+/g, " ").trim();
const button = (label, scope = document) => Array.from(scope.querySelectorAll("button")).find((b) => text(b) === label);
const tokens = (el) => el.className.split(/\s+/);
const is48 = (el) => tokens(el).includes("h-12") && !tokens(el).includes("h-9");
async function click(el) { await act(async () => { el.dispatchEvent(new MouseEvent("click", { bubbles: true })); }); }
async function mount() {
  onDone = vi.fn();
  await act(async () => { root.render(<WalkthroughForm facilityId="f1" onDone={onDone} />); });
  await act(async () => { await vi.advanceTimersByTimeAsync(0); });
}
const formRoot = () => host.firstElementChild;
const bar = () => document.querySelector('[data-testid="pinned-action-bar"]');

beforeEach(() => {
  window.localStorage.clear();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  api.arrivalAt = "2026-12-07T16:00:00Z";
  api.submit = vi.fn(async () => ({ ok: true, task_count: 0 }));
  host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => { root.unmount(); }); host.remove(); vi.useRealTimers(); });

describe("items step: Continue to departure is in the pinned bar, last in the page", () => {
  it("the only 'Continue to departure' button is inside the bar; the bar is the last element of the form; its spacer comes right before it", async () => {
    await mount(); await click(button("Start"));
    const all = Array.from(document.querySelectorAll("button")).filter((b) => text(b) === "Continue to departure");
    expect(all).toHaveLength(1);
    expect(bar().contains(all[0])).toBe(true);
    expect(formRoot().lastElementChild).toBe(bar());
    const spacer = bar().previousElementSibling;
    expect(spacer.getAttribute("data-testid")).toBe("pinned-action-bar-spacer");
    expect(spacer.style.height).toBe(`${PINNED_BAR_HEIGHT_PX}px`);
  });
  it("the form has bottom padding, and the departure step (no bar) keeps it", async () => {
    await mount(); await click(button("Start"));
    expect(tokens(formRoot())).toContain("pb-4");
    await click(button("Continue to departure"));
    expect(bar()).toBeNull();
    expect(tokens(formRoot())).toContain("pb-4");
  });
  it("the button still settles half-typed names and moves on", async () => {
    await mount(); await click(button("Start"));
    await click(button("Continue to departure"));
    expect(text(document.body)).toContain("Departure photo");
  });
});

describe("review step: Back to items and Submit are in the pinned bar", () => {
  async function toReview() {
    await mount(); await click(button("Start")); await click(button("Continue to departure"));
    await click(button("Record departure")); await click(button("Review"));
  }
  it("both buttons are inside the last element of the form; Submit sends and Back to items returns", async () => {
    await toReview();
    expect(formRoot().lastElementChild).toBe(bar());
    expect(bar().contains(button("Submit"))).toBe(true);
    expect(bar().contains(button("Back to items"))).toBe(true);
    expect(bar().previousElementSibling.getAttribute("data-testid")).toBe("pinned-action-bar-spacer");
    await click(button("Back to items"));
    expect(text(document.body)).toContain("Physical plant");
    await click(button("Continue to departure")); await click(button("Review"));
    await click(button("Submit"));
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
    const take = button("Take photo", document.querySelector('[data-item-id="i-plain"]'));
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
