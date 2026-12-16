// @vitest-environment jsdom
// Overseer portal follow-up (2026-12-15): a typed care note is not thrown away by a tap outside the box or Escape, on phone or desktop,
// and the overseer's My Homes link shows her list at any width when no home is chosen (desktop used to say "Care home not found.").
import { describe, it, expect, vi, afterEach } from "vitest";
import React from "react";
import { createRoot } from "react-dom/client";
import { act } from "react-dom/test-utils";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

vi.mock("@/components/ui/use-toast", () => ({ useToast: () => ({ toast: () => {} }) }));
vi.mock("@/api/base44Client", () => ({
  base44: { entities: { CareNote: { filter: async () => [], create: async () => ({}) } } },
}));
vi.mock("@/components/mobile/overseer/MobileOverseerMyHomes", () => ({ default: () => <div>MY HOMES LIST</div> }));
vi.mock("@/pages/CareHomeDetail", () => ({ default: () => <div>CARE HOME PAGE</div> }));

import CareNotesTab from "@/components/care/CareNotesTab";
import OverseerCareHomeRoute from "@/components/mobile/overseer/OverseerCareHomeRoute";

function setWidth(px) {
  Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: px });
  window.matchMedia = (q) => ({ matches: px < 768, media: q, addEventListener() {}, removeEventListener() {} });
}
let root, host;
const wait = (ms) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });
async function mount(el) {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => { root.render(<QueryClientProvider client={qc}>{el}</QueryClientProvider>); });
  await wait(60);
}
afterEach(async () => {
  if (root) await act(async () => { root.unmount(); });
  if (host) host.remove();
  root = host = null;
  document.body.innerHTML = "";
});
const byText = (t) => [...document.body.querySelectorAll("button")].find((b) => b.textContent.trim() === t);
async function click(el) { await act(async () => { el.dispatchEvent(new MouseEvent("click", { bubbles: true })); }); await wait(20); }
async function type(el, value) {
  const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set;
  await act(async () => { set.call(el, value); el.dispatchEvent(new Event("input", { bubbles: true })); });
}
async function pressEscape() { await act(async () => { document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })); }); await wait(20); }
async function tapOutside() {
  await act(async () => {
    document.body.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));
    document.body.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    document.body.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
  await wait(20);
}
const dialogOpen = (title) => [...document.body.querySelectorAll('[role="dialog"]')].some((d) => d.textContent.includes(title));
const promptOpen = () => !!document.body.querySelector('[role="alertdialog"]') && document.body.textContent.includes("Discard?");

describe.each([375, 1280])("Add Care Note at %ipx", (w) => {
  it("ignores an outside tap and Escape, then asks before discarding typed text", async () => {
    setWidth(w);
    await mount(<CareNotesTab residentId="r1" />);
    await click(byText("Add Note"));
    expect(dialogOpen("Add Care Note")).toBe(true);
    await type(document.body.querySelector('[role="dialog"] textarea'), "Ate well at lunch");
    await tapOutside();
    expect(dialogOpen("Add Care Note")).toBe(true);
    await pressEscape();
    expect(dialogOpen("Add Care Note")).toBe(true);
    expect(document.body.querySelector('[role="dialog"] textarea').value).toBe("Ate well at lunch");
    await click(byText("Cancel"));
    expect(promptOpen()).toBe(true);
  });

  it("closes on Cancel with nothing typed", async () => {
    setWidth(w);
    await mount(<CareNotesTab residentId="r1" />);
    await click(byText("Add Note"));
    await click(byText("Cancel"));
    expect(dialogOpen("Add Care Note")).toBe(false);
    expect(promptOpen()).toBe(false);
  });
});

describe.each([375, 1280])("overseer care-home route at %ipx", (w) => {
  it("shows My Homes when no home is chosen", async () => {
    setWidth(w);
    await mount(<MemoryRouter initialEntries={["/care-home"]}><OverseerCareHomeRoute /></MemoryRouter>);
    expect(document.body.textContent).toContain("MY HOMES LIST");
  });
  it("shows the home when one is chosen", async () => {
    setWidth(w);
    await mount(<MemoryRouter initialEntries={["/care-home?id=f1"]}><OverseerCareHomeRoute /></MemoryRouter>);
    expect(document.body.textContent).toContain("CARE HOME PAGE");
  });
});
