// @vitest-environment jsdom
// "Nothing may leave an overseer stuck" (Troy, 2026-12-11). A photo that cannot be shrunk under the bucket's 1 MB used to show
// Retry + Remove, and Retry re-shrank the SAME file and failed again, with a required item blocking Submit. Now:
//  (b) that failure shows the plain message, NO Retry, a "Take or choose another photo" button (a file input WITHOUT `capture`, so the
//      phone offers the camera and the library) and Remove;
//  (c) the blocker beside Submit says what to do;
//  and an ordinary network failure still shows Retry / Remove exactly as before.
import { describe, it, expect, vi, afterEach } from "vitest";
import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import { act } from "react-dom/test-utils";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
window.matchMedia = window.matchMedia || ((q) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} }));

const state = vi.hoisted(() => ({ uploads: [], results: [] }));
vi.mock("@/lib/overseerPortalApi", () => ({
  photoUrl: async () => ({ ok: false }),
  uploadWalkthroughPhoto: async (walkthroughId, file) => {
    state.uploads.push({ walkthroughId, file });
    return state.results.shift() || { ok: true, path: `${walkthroughId}/default.jpg` };
  },
}));

import PhotoCapture from "@/components/overseer/PhotoCapture";
import WalkthroughItemRow from "@/components/overseer/WalkthroughItemRow";
import { itemBlocker, firstBlocker, PHOTO_BLOCKER_MESSAGE } from "@/lib/walkthroughAnswers";
import { TOO_BIG_MESSAGE } from "@/lib/photoShrink";

const TOO_BIG = { ok: false, error: TOO_BIG_MESSAGE, needsNewPhoto: true };
let root, host;
afterEach(() => { state.uploads = []; state.results = []; if (root) act(() => root.unmount()); if (host) host.remove(); root = host = null; });
async function mount(el) {
  host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host);
  await act(async () => { root.render(el); });
  await settle();
}
async function settle() { for (let i = 0; i < 5; i += 1) await act(async () => { await Promise.resolve(); }); }
async function choose(input, file) {
  Object.defineProperty(input, "files", { value: [file], configurable: true });
  await act(async () => { input.dispatchEvent(new Event("change", { bubbles: true })); });
  await settle();
}
const byText = (t) => [...host.querySelectorAll("button")].find((b) => b.textContent.includes(t));
const file = (n) => new File(["x"], n, { type: "image/jpeg" });

describe("(b) a photo that cannot be made small enough", () => {
  it("shows the plain message, no Retry, a button that opens a new picker, and Remove", async () => {
    state.results = [TOO_BIG];
    const onChange = vi.fn();
    await mount(<PhotoCapture walkthroughId="w1" paths={[]} onChange={onChange} multiple={false} />);
    await choose(host.querySelector('input[type="file"]'), file("huge.jpg"));
    expect(state.uploads).toHaveLength(1);
    const panel = host.querySelector('[data-testid="photo-needs-another"]');
    expect(panel).toBeTruthy();
    expect(panel.textContent).toContain(TOO_BIG_MESSAGE);
    expect(byText("Retry")).toBeUndefined();
    expect(host.querySelector('[data-testid="photo-upload-failed"]')).toBeNull();
    expect(byText("Take or choose another photo")).toBeTruthy();
    expect(byText("Remove")).toBeTruthy();
    expect(onChange).not.toHaveBeenCalled();
  });

  it("the new-photo input has no `capture` (camera AND library); the normal one still forces the camera", async () => {
    state.results = [TOO_BIG];
    await mount(<PhotoCapture walkthroughId="w1" paths={[]} onChange={() => {}} multiple={false} />);
    await choose(host.querySelector('input[type="file"]'), file("huge.jpg"));
    const another = host.querySelector('[data-testid="photo-another-input"]');
    expect(another).toBeTruthy();
    expect(another.hasAttribute("capture")).toBe(false);
    expect(another.getAttribute("accept")).toBe("image/*");
    expect(host.querySelector('input[type="file"]').getAttribute("capture")).toBe("environment");
  });

  it("the button opens that picker; a different photo uploads (never the same file again) and clears the message", async () => {
    state.results = [TOO_BIG, { ok: true, path: "w1/new.jpg" }];
    const onChange = vi.fn();
    await mount(<PhotoCapture walkthroughId="w1" paths={[]} onChange={onChange} multiple={false} />);
    const first = file("huge.jpg");
    await choose(host.querySelector('input[type="file"]'), first);
    const another = host.querySelector('[data-testid="photo-another-input"]');
    const clicked = vi.fn();
    another.addEventListener("click", clicked);
    await act(async () => { byText("Take or choose another photo").click(); });
    expect(clicked).toHaveBeenCalledTimes(1);
    const second = file("small.jpg");
    await choose(another, second);
    expect(state.uploads).toHaveLength(2);
    expect(state.uploads[1].file).toBe(second);
    expect(state.uploads[1].file).not.toBe(first);
    expect(onChange).toHaveBeenCalledWith(["w1/new.jpg"]);
    expect(host.querySelector('[data-testid="photo-needs-another"]')).toBeNull();
  });

  it("choosing a second photo that is also too big keeps the same message and button (never a dead end)", async () => {
    state.results = [TOO_BIG, TOO_BIG];
    await mount(<PhotoCapture walkthroughId="w1" paths={[]} onChange={() => {}} multiple={false} />);
    await choose(host.querySelector('input[type="file"]'), file("a.jpg"));
    await choose(host.querySelector('[data-testid="photo-another-input"]'), file("b.jpg"));
    expect(state.uploads).toHaveLength(2);
    expect(host.querySelector('[data-testid="photo-needs-another"]').textContent).toContain(TOO_BIG_MESSAGE);
    expect(byText("Take or choose another photo")).toBeTruthy();
  });

  it("a replaced photo keeps its slot: Retake on photo 2 that is too big, then another photo, lands in slot 2", async () => {
    state.results = [TOO_BIG, { ok: true, path: "w1/c.jpg" }];
    const onChange = vi.fn();
    await mount(<PhotoCapture walkthroughId="w1" paths={["w1/a.jpg", "w1/b.jpg"]} onChange={onChange} multiple />);
    const retake = host.querySelectorAll('button[aria-label="Retake photo"]')[1];
    await act(async () => { retake.click(); });
    await choose(host.querySelector('input[type="file"]'), file("huge.jpg"));
    await act(async () => { byText("Take or choose another photo").click(); }); // remembers slot 2
    await choose(host.querySelector('[data-testid="photo-another-input"]'), file("ok.jpg"));
    expect(onChange).toHaveBeenCalledWith(["w1/a.jpg", "w1/c.jpg"]);
  });

  it("Remove drops the message and the button", async () => {
    state.results = [TOO_BIG];
    await mount(<PhotoCapture walkthroughId="w1" paths={[]} onChange={() => {}} multiple={false} />);
    await choose(host.querySelector('input[type="file"]'), file("huge.jpg"));
    await act(async () => { byText("Remove").click(); });
    expect(host.querySelector('[data-testid="photo-needs-another"]')).toBeNull();
    expect(byText("Take photo")).toBeTruthy();
  });

  it("coming back online does NOT re-upload a photo that can never be shrunk", async () => {
    state.results = [TOO_BIG];
    await mount(<PhotoCapture walkthroughId="w1" paths={[]} onChange={() => {}} multiple={false} />);
    await choose(host.querySelector('input[type="file"]'), file("huge.jpg"));
    await act(async () => { window.dispatchEvent(new Event("online")); });
    await settle();
    expect(state.uploads).toHaveLength(1);
  });
});

describe("an ordinary network failure is unchanged", () => {
  it("still shows 'Upload failed' with Retry and Remove, and no new-photo button", async () => {
    state.results = [{ ok: false, error: "Network error" }];
    await mount(<PhotoCapture walkthroughId="w1" paths={[]} onChange={() => {}} multiple={false} />);
    await choose(host.querySelector('input[type="file"]'), file("p.jpg"));
    expect(host.querySelector('[data-testid="photo-upload-failed"]')).toBeTruthy();
    expect(byText("Retry")).toBeTruthy();
    expect(byText("Take or choose another photo")).toBeUndefined();
    expect(host.querySelector('[data-testid="photo-needs-another"]')).toBeNull();
  });
});

describe("(c) the blocker never leaves her guessing", () => {
  const item = { id: "i1", label: "Thermostat photo", section: "s", photo_requirement: "required" };
  it("the line beside Submit says what to do", () => {
    const b = firstBlocker([item], { i1: { status: "met", photo_paths: [] } });
    expect(b.message).toBe(PHOTO_BLOCKER_MESSAGE);
    expect(b.message).toMatch(/Take photo/);
    expect(b.message).toMatch(/Take or choose another photo/);
  });

  function Harness({ initial }) {
    const [answer, setAnswer] = useState(initial);
    return <WalkthroughItemRow item={item} answer={answer} walkthroughId="w1" onChange={(patch) => setAnswer((a) => ({ ...a, ...patch }))} />;
  }
  it("on screen: a required item, answered Met, whose photo failed: the item row shows BOTH the reason and the blocker, and the way out", async () => {
    state.results = [TOO_BIG];
    await mount(<Harness initial={{ status: "met", photo_paths: [] }} />);
    await choose(host.querySelector('input[type="file"]'), file("huge.jpg"));
    expect(host.textContent).toContain(TOO_BIG_MESSAGE);
    expect(host.textContent).toContain(itemBlocker(item, { status: "met", photo_paths: [] }));
    expect(byText("Take or choose another photo")).toBeTruthy();
    // she picks a different photo: the blocker goes away on its own
    state.results = [{ ok: true, path: "w1/ok.jpg" }];
    await choose(host.querySelector('[data-testid="photo-another-input"]'), file("ok.jpg"));
    expect(host.textContent).not.toContain(PHOTO_BLOCKER_MESSAGE);
    expect(host.textContent).not.toContain(TOO_BIG_MESSAGE);
  });
  it("on screen: N/A on a required item shows no blocker and an optional label", async () => {
    await mount(<Harness initial={{ status: "na", photo_paths: [] }} />);
    expect(host.textContent).not.toContain(PHOTO_BLOCKER_MESSAGE);
    expect(host.textContent).toContain("Take photo (optional)");
    expect(host.textContent).not.toContain("Take photo (required)");
  });
});
