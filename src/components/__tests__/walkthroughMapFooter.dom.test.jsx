// @vitest-environment jsdom
// The walkthrough's bottom bar (Continue / Finish, All sections / Next) slides away while the overseer scrolls and comes back
// when she stops (owner decision 2026-12-18). On a desktop it is an ordinary block and never hides.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import React from "react";
import { createRoot } from "react-dom/client";
import { act } from "react-dom/test-utils";
import { MapFooter, FOOTER_RETURN_MS } from "@/components/overseer/walkthroughMap/MapTheme";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
let host; let root;
const bar = () => host.querySelector('[data-testid="wt-map-footer"]');
const scroll = () => act(async () => { window.dispatchEvent(new Event("scroll")); });
async function mount(mobile) {
  await act(async () => { root.render(<MapFooter mobile={mobile}><button type="button">Finish</button></MapFooter>); });
}
beforeEach(() => {
  vi.useFakeTimers();
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => { root.unmount(); });
  host.remove();
  vi.useRealTimers();
});

describe("bottom bar while scrolling", () => {
  it("phone: hides on scroll, stays hidden while scrolling continues, comes back once scrolling stops", async () => {
    await mount(true);
    expect(bar().getAttribute("data-hidden")).toBe("false");
    await scroll();
    expect(bar().getAttribute("data-hidden")).toBe("true");
    expect(bar().style.pointerEvents).toBe("none");
    await act(async () => { await vi.advanceTimersByTimeAsync(FOOTER_RETURN_MS - 100); });
    await scroll();
    await act(async () => { await vi.advanceTimersByTimeAsync(FOOTER_RETURN_MS - 100); });
    expect(bar().getAttribute("data-hidden")).toBe("true");
    await act(async () => { await vi.advanceTimersByTimeAsync(150); });
    expect(bar().getAttribute("data-hidden")).toBe("false");
    expect(bar().style.transform).toBe("translateY(0)");
  });

  it("desktop: never hides", async () => {
    await mount(false);
    await scroll();
    expect(bar().getAttribute("data-hidden")).toBe("false");
  });
});
