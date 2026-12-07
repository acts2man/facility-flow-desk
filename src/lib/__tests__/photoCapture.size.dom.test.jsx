// @vitest-environment jsdom
// PhotoCapture `size` prop (Stamp chat, phone rules audit 2026-12-03).
//  * size absent or 'default' renders byte for byte what the component rendered BEFORE the prop existed
//    (fixtures/photoCaptureDefaultBaseline.json, captured from the committed version on the branch at f3846820; regenerate only after an
//    INTENDED change to the default look:  PHOTO_CAPTURE=1 npx vitest run src/lib/__tests__/photoCapture.size.dom.test.jsx ).
//  * size 'large' gives the 48px main button and 44px Retake / Remove.
import { describe, it, expect, vi, afterEach } from "vitest";
import React from "react";
import fs from "node:fs";
import path from "node:path";
import { createRoot } from "react-dom/client";
import { act } from "react-dom/test-utils";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

vi.mock("@/lib/overseerPortalApi", () => ({
  photoUrl: vi.fn(async () => ({ ok: false })),
  uploadWalkthroughPhoto: vi.fn(async () => ({ ok: true, path: "wt-1/photo-1.jpg" })),
}));

import PhotoCapture from "@/components/overseer/PhotoCapture";

const FIXTURE = path.resolve(process.cwd(), "src/lib/__tests__/fixtures/photoCaptureDefaultBaseline.json");
let root, host;
async function render(props) {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => { root.render(<PhotoCapture walkthroughId="wt-1" onChange={() => {}} {...props} />); });
  await act(async () => {});
  const html = host.innerHTML;
  return html;
}
afterEach(() => { if (root) act(() => root.unmount()); if (host) host.remove(); root = host = null; });

// The cases every existing caller produces: the item photos (multiple, label with or without "(required)"), the arrival / departure photo
// (single), and a disabled one.
const CASES = {
  empty_multiple: {},
  empty_required_label: { label: "Take photo (required)" },
  two_photos_multiple: { paths: ["wt-1/a.jpg", "wt-1/b.jpg"] },
  one_photo_single: { paths: ["wt-1/a.jpg"], multiple: false, label: "Take arrival photo" },
  one_photo_single_custom_note: { paths: ["wt-1/a.jpg"], multiple: false, note: "Front door or outside only. No residents or staff in the photo." },
  disabled_with_photo: { paths: ["wt-1/a.jpg"], disabled: true },
};

async function renderAll(extra = {}) {
  const out = {};
  for (const [k, props] of Object.entries(CASES)) {
    out[k] = await render({ ...props, ...extra });
    act(() => root.unmount()); host.remove(); root = host = null;
  }
  return out;
}

describe("PhotoCapture size: the default is unchanged for every existing caller", () => {
  it("renders every case byte for byte as the committed component did", async () => {
    const got = await renderAll();
    if (process.env.PHOTO_CAPTURE) {
      fs.writeFileSync(FIXTURE, JSON.stringify(got, null, 2) + "\n");
      return;
    }
    const baseline = JSON.parse(fs.readFileSync(FIXTURE, "utf8"));
    expect(Object.keys(got)).toEqual(Object.keys(baseline));
    for (const k of Object.keys(baseline)) expect(got[k], `case ${k}`).toBe(baseline[k]);
  });
  it("size='default' written out is the same as no size at all", async () => {
    if (process.env.PHOTO_CAPTURE) return;
    const baseline = JSON.parse(fs.readFileSync(FIXTURE, "utf8"));
    const got = await renderAll({ size: "default" });
    for (const k of Object.keys(baseline)) expect(got[k], `case ${k}`).toBe(baseline[k]);
  });
  it("an unknown size value falls back to the default look", async () => {
    if (process.env.PHOTO_CAPTURE) return;
    const baseline = JSON.parse(fs.readFileSync(FIXTURE, "utf8"));
    const got = await renderAll({ size: "huge" });
    for (const k of Object.keys(baseline)) expect(got[k], `case ${k}`).toBe(baseline[k]);
  });
  it("the default has no 48px or 44px classes anywhere (so nothing leaked into it)", () => {
    if (process.env.PHOTO_CAPTURE) return;
    const baseline = JSON.parse(fs.readFileSync(FIXTURE, "utf8"));
    for (const html of Object.values(baseline)) expect(html).not.toMatch(/h-12|min-h-11|min-w-11/);
  });
});

describe("PhotoCapture size='large' (phone rules)", () => {
  it("the main button is 48px tall (h-12)", async () => {
    if (process.env.PHOTO_CAPTURE) return;
    await render({ size: "large", label: "Take arrival photo", multiple: false });
    const b = [...host.querySelectorAll("button")].find((x) => x.textContent.includes("Take arrival photo"));
    expect(b.className).toMatch(/\bh-12\b/);
    expect(b.className).not.toMatch(/\bh-8\b/);
  });
  it("Retake and Remove are 44px tap targets (min-h-11 min-w-11), beside the thumbnail and not floating over its corner", async () => {
    if (process.env.PHOTO_CAPTURE) return;
    await render({ size: "large", paths: ["wt-1/a.jpg"], multiple: false });
    for (const label of ["Retake photo", "Remove photo"]) {
      const b = host.querySelector(`button[aria-label="${label}"]`);
      expect(b, label).toBeTruthy();
      expect(b.className).toMatch(/\bmin-h-11\b/);
      expect(b.className).toMatch(/\bmin-w-11\b/);
    }
    expect(host.innerHTML).not.toMatch(/absolute/);
  });
  it("Retake and Remove still do their job (Remove clears the list, Retake opens the camera)", async () => {
    if (process.env.PHOTO_CAPTURE) return;
    const onChange = vi.fn();
    host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host);
    await act(async () => { root.render(<PhotoCapture walkthroughId="wt-1" paths={["wt-1/a.jpg"]} onChange={onChange} multiple={false} size="large" />); });
    const input = host.querySelector('input[type="file"]');
    const clickSpy = vi.spyOn(input, "click");
    await act(async () => { host.querySelector('button[aria-label="Retake photo"]').click(); });
    expect(clickSpy).toHaveBeenCalledTimes(1);
    await act(async () => { host.querySelector('button[aria-label="Remove photo"]').click(); });
    expect(onChange).toHaveBeenCalledWith([]);
  });
  it("large changes the sizes and nothing else: same text, same note, same file input", async () => {
    if (process.env.PHOTO_CAPTURE) return;
    const d = await render({ paths: ["wt-1/a.jpg"], multiple: false, label: "Take photo" });
    act(() => root.unmount()); host.remove(); root = host = null;
    const l = await render({ paths: ["wt-1/a.jpg"], multiple: false, label: "Take photo", size: "large" });
    const strip = (h) => { const el = document.createElement("div"); el.innerHTML = h; return el.textContent; };
    expect(strip(l)).toBe(strip(d));
    expect(l).toContain('type="file"');
    expect(l).toContain('capture="environment"');
  });
});
