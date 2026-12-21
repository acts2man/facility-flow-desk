// @vitest-environment jsdom
// Phone tap sizes and the pinned action bar for the overseer screens. Phone = below 768px; desktop must not change.
// - PhotoCapture: retake / remove are 44x44 tap targets on a phone; the photo button is at least 48px tall.
// - RepairQueue: every button at least 44px tall on a phone; Close opens as a bottom sheet on a phone, a dialog on desktop.
// - WalkthroughForm: a Save draft / Submit bar pinned above the 64px tab bar on a phone, absent on desktop,
//   with bottom padding on the page while it shows.
// Every phone class is `max-md:` (Tailwind max-width 767px), so the desktop class lists are what they were.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import React from "react";
import { createRoot } from "react-dom/client";
import { act } from "react-dom/test-utils";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
// MobileBottomSheet.jsx has no React import (the Vite build injects the JSX runtime; this test transform does not).
globalThis.React = React;

const FA = "11111111-1111-4111-8111-111111111111";
const USER = "99999999-9999-4999-8999-999999999999";

const state = vi.hoisted(() => ({ wt: null, submitCalls: [], saveCalls: [] }));

vi.mock("@/api/base44Client", () => ({ base44: { entities: { Room: { filter: async () => [] } } } }));
vi.mock("@/lib/AuthContext", () => ({ useAuth: () => ({ user: { id: USER }, actualUser: { id: USER } }) }));
vi.mock("@/hooks/useOverseerAccess", () => ({ useOverseerAccess: () => ({ loading: false, access: { portal_open: true } }) }));
vi.mock("@/lib/dateLA", async (orig) => ({ ...(await orig()), todayLA: () => "2026-12-03" }));
vi.mock("@/lib/overseerPortalApi", () => ({
  newClientKey: () => "key-1",
  walkthroughItemsList: async () => ({
    ok: true,
    items: [{ id: "i1", section: "s1", section_label: "Kitchen", label: "Floors clean", sort: 1, photo_requirement: "optional" }],
  }),
  walkthroughStart: async () => ({ ok: true, walkthrough: { ...state.wt } }),
  stampArrival: async () => ({ ok: true, arrival_at: "2026-12-03T17:00:00Z" }),
  stampDeparture: async () => ({ ok: true, departure_at: "2026-12-03T18:00:00Z" }),
  saveAnswers: async (id, patch) => { state.saveCalls.push({ id, patch }); return { ok: true }; },
  setWalkthroughFixPlan: async () => ({ ok: true, saved: 0, extras: 0 }), submitWalkthrough: async (id) => { state.submitCalls.push(id); return { ok: true, tasks_created: 0, urgent_alerts: 0 }; },
  uploadWalkthroughPhoto: async () => ({ ok: true, path: "w1/p.jpg" }),
  photoUrl: async () => ({ ok: false }),
  // Departure step reads the visit (not over time here, so no reason box); the reason call is never reached.
  visitGet: async () => ({ ok: true, practice: false, visit: { enforce: true, over: false, closed: false, no_checkout: false } }),
  visitSetOverReason: async () => ({ ok: true }),
}));
vi.mock("@/lib/overseerMaintenanceApi", () => ({
  listRepairs: async () => ({
    ok: true,
    repairs: [{ task_id: "t1", home_number: "12", home_name: "Oak", item_label: "Leaky tap", due_date: "2026-12-04", photo_count: 0 }],
  }),
  getClosePhotoSetting: async () => ({ ok: true, setting: "optional" }),
  listVendors: async () => ({ ok: true, vendors: [{ id: "v1", name: "Cesar Salas", specialty: "Appliances" }] }),
  signPhotoPaths: async () => ({}), signAttachmentUrls: async () => ({}), requestRoute: async () => ({ ok: true }), setFixedBy: async () => ({ ok: true }), vendorQueue: async () => ({ ok: true, vendors: [] }),
  listWorkOrders: async () => ({ ok: true, orders: [] }), vendorJobs: async () => ({ ok: true, jobs: [] }),
  recordWorkOrder: async () => ({ ok: true }), recordVendorBill: async () => ({ ok: true }),
  markOnIt: async () => ({ ok: true }),
  takeOver: async () => ({ ok: true }),
  closeRepair: async () => ({ ok: true }),
  uploadClosingPhoto: async () => ({ ok: true, path: "x" }),
}));

import WalkthroughForm from "@/components/overseer/WalkthroughForm";
import PhotoCapture, { PHONE_TAP_44, PHONE_PHOTO_BUTTON } from "@/components/overseer/PhotoCapture";
import RepairQueue, { PHONE_BUTTON_44 } from "@/components/overseer/RepairQueue";
import { OVERSEER_ACTION_BAR_BOTTOM } from "@/components/overseer/OverseerActionBar";

function setWidth(px) {
  Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: px });
  window.matchMedia = (q) => ({ matches: px < 768, media: q, addEventListener() {}, removeEventListener() {} });
}

let container, root;
async function settle() { for (let i = 0; i < 6; i += 1) await act(async () => { await Promise.resolve(); }); }
async function mount(el) {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => { root.render(el); });
  await settle();
}
async function unmount() { await act(async () => { root.unmount(); }); container.remove(); }
const buttons = (scope = container) => [...scope.querySelectorAll("button")];
const byText = (txt, scope = container) => buttons(scope).find((b) => b.textContent.trim() === txt);
async function click(btn) { await act(async () => { btn.dispatchEvent(new MouseEvent("click", { bubbles: true })); }); await settle(); }
const has = (el, classes) => classes.split(" ").every((c) => el.classList.contains(c));

beforeEach(() => {
  window.localStorage.clear();
  state.wt = { id: "w1", status: "draft", facility_id: FA, arrival_at: "2026-12-03T17:00:00Z", departure_at: null };
  state.submitCalls = []; state.saveCalls = [];
});
afterEach(() => { setWidth(1024); document.body.innerHTML = ""; });

describe("PhotoCapture tap sizes", () => {
  it("retake and remove carry a 44x44 phone tap area; the icon stays small; the photo button is 48px tall on a phone", async () => {
    expect(PHONE_TAP_44).toBe("max-md:h-11 max-md:w-11 max-md:inline-flex max-md:items-center max-md:justify-center");
    expect(PHONE_PHOTO_BUTTON).toBe("max-md:min-h-[48px]");
    setWidth(375);
    await mount(<PhotoCapture walkthroughId="w1" paths={["w1/a.jpg"]} onChange={() => {}} multiple />);
    for (const label of ["Retake photo", "Remove photo"]) {
      const b = container.querySelector(`button[aria-label="${label}"]`);
      expect(has(b, PHONE_TAP_44)).toBe(true); // h-11 / w-11 = 44px
      expect(has(b.querySelector("svg"), "h-3 w-3")).toBe(true); // icon unchanged
      expect(has(b, "rounded-full bg-white border p-1")).toBe(true); // desktop classes untouched
    }
    expect(has(byText("Take photo"), "max-md:min-h-[48px]")).toBe(true);
    await unmount();
  });
});

describe("RepairQueue tap sizes and Close sheet", () => {
  it("every button is at least 44px tall on a phone", async () => {
    expect(PHONE_BUTTON_44).toBe("max-md:min-h-[44px]");
    setWidth(375);
    await mount(<RepairQueue canAct />);
    expect(buttons().length).toBeGreaterThanOrEqual(5); // Open, Closed, I'm on it, Take over, Close
    for (const b of buttons()) expect(b.classList.contains("max-md:min-h-[44px]")).toBe(true);
    await click(byText("Close"));
    const sheetButtons = [byText("Cancel", document.body), byText("Close repair", document.body)];
    for (const b of sheetButtons) expect(b.classList.contains("max-md:min-h-[44px]")).toBe(true);
    await unmount();
  });

  it("Close opens as a bottom sheet on a phone and as the old dialog on desktop", async () => {
    setWidth(375);
    await mount(<RepairQueue canAct />);
    await click(byText("Close"));
    let panel = document.body.querySelector('[role="dialog"]');
    expect(panel?.textContent).toContain("Close this repair");
    expect(panel.className).toContain("rounded-t-2xl"); // MobileBottomSheet chrome
    expect(panel.className).toContain("bottom-0");
    await unmount();
    document.body.innerHTML = "";

    setWidth(1280);
    await mount(<RepairQueue canAct />);
    await click(byText("Close"));
    panel = document.body.querySelector('[role="dialog"]');
    expect(panel?.textContent).toContain("Close this repair");
    // A whole class token, not a substring: the shared dialog carries
    // "max-md:rounded-t-2xl" (phone-only) since the 2026-12-15 phone pass.
    expect(panel.className.split(/\s+/)).not.toContain("rounded-t-2xl");
    expect(panel.className).toContain("translate-x-[-50%]"); // centred dialog, as before
    await unmount();
  });
});

describe("Walkthrough pinned action bar", () => {
  it("renders on a phone, above the 64px tab bar, with page padding, and is absent on desktop", async () => {
    setWidth(375);
    await mount(<WalkthroughForm sectionsStartOpen facilityId={FA} />);
    expect(container.querySelector('[data-testid="overseer-action-bar"]')).toBeNull(); // not before Start
    await click(byText("Start"));
    const bar = container.querySelector('[data-testid="overseer-action-bar"]');
    expect(bar).not.toBeNull();
    expect(has(bar, "fixed inset-x-0 z-40")).toBe(true);
    expect(OVERSEER_ACTION_BAR_BOTTOM).toBe("calc(64px + env(safe-area-inset-bottom))");
    // jsdom drops env() from inline styles, so the constant is what is checked above and the attribute below.
    expect(bar.getAttribute("style") || "").not.toContain("bottom: 0");
    expect(byText("Save draft", bar)).toBeTruthy();
    expect(byText("Submit", bar)).toBeTruthy();
    for (const b of buttons(bar)) expect(b.classList.contains("min-h-[48px]")).toBe(true);
    expect(container.firstElementChild.classList.contains("pb-32")).toBe(true);
    await unmount();

    setWidth(1280);
    window.localStorage.clear();
    await mount(<WalkthroughForm sectionsStartOpen facilityId={FA} />);
    await click(byText("Start"));
    expect(container.querySelector('[data-testid="overseer-action-bar"]')).toBeNull();
    expect(container.firstElementChild.classList.contains("pb-32")).toBe(false);
    expect(byText("Continue to departure")).toBeTruthy(); // desktop flow unchanged
    await unmount();
  });

  it("bar Submit walks to the step Submit needs, then submits from Review; Save draft keeps it on the phone", async () => {
    setWidth(375);
    await mount(<WalkthroughForm sectionsStartOpen facilityId={FA} />);
    await click(byText("Start"));
    let bar = container.querySelector('[data-testid="overseer-action-bar"]');
    await click(byText("Save draft", bar));
    expect(container.querySelector('[data-testid="saved-on-phone"]')).not.toBeNull();

    await click(byText("Submit", bar)); // no departure yet -> departure step
    expect(container.textContent).toContain("Departure photo");
    expect(state.submitCalls).toEqual([]);
    await unmount();

    state.wt = { ...state.wt, departure_at: "2026-12-03T18:00:00Z" };
    window.localStorage.clear();
    await mount(<WalkthroughForm sectionsStartOpen facilityId={FA} />);
    await click(byText("Start")); // resumes at Review
    bar = container.querySelector('[data-testid="overseer-action-bar"]');
    await click(byText("Submit", bar));
    expect(state.submitCalls).toEqual(["w1"]);
    await unmount();
  });
});
