// @vitest-environment jsdom
// Overseer feedback on the walkthrough, 2026-12-22:
//  1. Next opened the next section at the bottom of the page: a section now starts at its header.
//  2. "Upload saved photo" beside "Take photo" on item photos (the camera button stays); arrival / departure proof photos stay camera-only.
//  3. The Needs attention / Not met sheet sat under the phone's tab bar, so Done was hidden and nothing outside it closed it:
//     it is now drawn on document.body above the tab bar, and the dark area, the X and Escape close it.
import { describe, it, expect, vi, afterEach } from "vitest";
import React from "react";
import { createRoot } from "react-dom/client";
import { act } from "react-dom/test-utils";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
window.matchMedia = window.matchMedia || ((q) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} }));

vi.mock("@/lib/overseerPortalApi", () => ({
  photoUrl: async () => ({ ok: false }),
  uploadWalkthroughPhoto: async (walkthroughId) => ({ ok: true, path: `${walkthroughId}/x.jpg` }),
}));

import PhotoCapture from "@/components/overseer/PhotoCapture";
import TickSheet from "@/components/overseer/walkthroughMap/TickSheet";
import SectionView from "@/components/overseer/walkthroughMap/SectionView";

let root, host;
afterEach(() => { if (root) act(() => root.unmount()); if (host) host.remove(); root = host = null; });
async function mount(el) {
  host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host);
  await act(async () => { root.render(el); });
  for (let i = 0; i < 3; i += 1) await act(async () => { await Promise.resolve(); });
}
const click = (el) => act(async () => { el.dispatchEvent(new MouseEvent("click", { bubbles: true })); });

describe("Upload saved photo", () => {
  it("is offered only when the caller allows it, and its picker has no camera-only `capture`", async () => {
    await mount(<PhotoCapture walkthroughId="w1" paths={[]} onChange={() => {}} label="Take photo (optional)" allowUpload />);
    const btn = host.querySelector('[data-testid="photo-upload-saved"]');
    expect(btn).toBeTruthy();
    expect(btn.textContent).toContain("Upload saved photo");
    expect([...host.querySelectorAll("button")].some((b) => b.textContent.includes("Take photo (optional)"))).toBe(true);
    const lib = host.querySelector('[data-testid="photo-library-input"]');
    expect(lib.hasAttribute("capture")).toBe(false);
  });

  it("an uploaded saved photo is added like a taken one", async () => {
    const onChange = vi.fn();
    await mount(<PhotoCapture walkthroughId="w1" paths={[]} onChange={onChange} allowUpload />);
    const lib = host.querySelector('[data-testid="photo-library-input"]');
    Object.defineProperty(lib, "files", { value: [new File(["x"], "saved.jpg", { type: "image/jpeg" })], configurable: true });
    await act(async () => { lib.dispatchEvent(new Event("change", { bubbles: true })); });
    for (let i = 0; i < 3; i += 1) await act(async () => { await Promise.resolve(); });
    expect(onChange).toHaveBeenCalledWith(["w1/x.jpg"]);
  });

  it("stays off by default (arrival / departure proof photos are camera-only)", async () => {
    await mount(<PhotoCapture walkthroughId="w1" paths={[]} onChange={() => {}} multiple={false} label="Take arrival photo" />);
    expect(host.querySelector('[data-testid="photo-upload-saved"]')).toBeNull();
    expect(host.querySelector('[data-testid="photo-library-input"]')).toBeNull();
  });
});

describe("the Needs attention / Not met sheet", () => {
  const item = { id: "i1", section: "whole_home", label: "All resident birthdays are posted on calendar", photo_requirement: "optional" };

  it("is drawn on document.body, outside the page, above the tab bar", async () => {
    await mount(<TickSheet who="Whole home" item={item} answer={{ status: "needs_attention" }} walkthroughId="w1" onPatch={() => {}} onClose={() => {}} />);
    const sheet = document.querySelector('[data-testid="wt-tick-sheet"]');
    expect(sheet).toBeTruthy();
    expect(host.contains(sheet)).toBe(false);
    expect(sheet.parentElement).toBe(document.body);
    expect(sheet.className).toContain("z-[60]");
  });

  it("closes from the dark area, the X and Escape, but not from a tap inside it", async () => {
    const onClose = vi.fn();
    await mount(<TickSheet who="Whole home" item={item} answer={{ status: "needs_attention" }} walkthroughId="w1" onPatch={() => {}} onClose={onClose} />);
    const sheet = document.querySelector('[data-testid="wt-tick-sheet"]');
    await click(sheet.querySelector('[role="dialog"] h2'));
    expect(onClose).not.toHaveBeenCalled();
    await click(sheet);
    expect(onClose).toHaveBeenCalledTimes(1);
    await click(document.querySelector('[data-testid="wt-tick-close"]'));
    expect(onClose).toHaveBeenCalledTimes(2);
    await act(async () => { window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })); });
    expect(onClose).toHaveBeenCalledTimes(3);
  });

  it("offers Upload saved photo for a whole-home item's photo", async () => {
    await mount(<TickSheet who="Whole home" item={item} answer={{ status: "needs_attention" }} walkthroughId="w1" onPatch={() => {}} onClose={() => {}} />);
    expect(document.querySelector('[data-testid="wt-tick-sheet"] [data-testid="photo-upload-saved"]')).toBeTruthy();
  });
});

describe("Next opens the next section at its header", () => {
  it("scrolls the section's top into view when the section changes", async () => {
    const calls = [];
    const orig = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = function scrollIntoView(opts) { calls.push({ el: this, opts }); };
    try {
      const api = { change() {}, residentAnswer() {}, residentAll() {} };
      const sec = (s) => ({ section: s, label: s, items: [{ id: `${s}-1`, section: s, label: "Floors clean", photo_requirement: "optional" }] });
      const view = (s) => <SectionView section={sec(s)} number={1} answers={{}} walkthroughId="w1" api={api} next={null} onBack={() => {}} onNext={() => {}} />;
      await mount(view("kitchen"));
      expect(calls.some((c) => c.el.getAttribute("data-section") === "kitchen" && c.opts?.block === "start")).toBe(true);
      calls.length = 0;
      await act(async () => { root.render(view("dining")); });
      expect(calls.some((c) => c.el.getAttribute("data-section") === "dining" && c.opts?.block === "start")).toBe(true);
    } finally {
      Element.prototype.scrollIntoView = orig;
    }
  });
});
