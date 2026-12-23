// @vitest-environment jsdom
// The two tick boxes on the real walkthrough screen: neither ticked at first, Continue blocked with a reason until one is,
// the pick saved with the draft, restored after the screen is reopened, and cleared when the answer goes back to Met.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import React from "react";
import { createRoot } from "react-dom/client";
import { act } from "react-dom/test-utils";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
window.matchMedia = window.matchMedia || ((q) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} }));

const FA = "11111111-1111-4111-8111-111111111111";
const USER = "99999999-9999-4999-8999-999999999999";

const state = vi.hoisted(() => ({ saveCalls: [], serverAnswers: [] }));

vi.mock("@/api/base44Client", () => ({ base44: { entities: { Room: { filter: async () => [] } } } }));
vi.mock("@/lib/AuthContext", () => ({ useAuth: () => ({ user: { id: USER }, actualUser: { id: USER } }) }));
vi.mock("@/hooks/useOverseerAccess", () => ({ useOverseerAccess: () => ({ loading: false, access: { portal_open: true } }) }));
vi.mock("@/lib/dateLA", async (orig) => ({ ...(await orig()), todayLA: () => "2026-12-03" }));
vi.mock("@/lib/overseerPortalApi", () => ({
  newClientKey: () => "key-1",
  walkthroughItemsList: async () => ({
    ok: true,
    items: [
      { id: "im", section: "s1", section_label: "House", label: "Smoke detectors work", category: "maintenance", sort: 1, photo_requirement: "optional" },
      { id: "is", section: "s1", section_label: "House", label: "Exits clear", category: "safety", sort: 2, photo_requirement: "optional" },
    ],
  }),
  walkthroughStart: async () => ({ ok: true, walkthrough: { id: "w1", status: "draft", facility_id: FA, arrival_at: "2026-12-03T17:00:00Z", departure_at: null } }),
  getWalkthrough: async () => ({ ok: true, answers: state.serverAnswers }),
  stampArrival: async () => ({ ok: true }),
  stampDeparture: async () => ({ ok: true }),
  saveAnswers: async (id, patch) => { state.saveCalls.push({ id, patch }); return { ok: true }; },
  setWalkthroughFixPlan: async () => ({ ok: true, saved: 0, extras: 0 }), submitWalkthrough: async () => ({ ok: true, tasks_created: 0, urgent_alerts: 0 }),
  uploadWalkthroughPhoto: async () => ({ ok: false }),
  photoUrl: async () => ({ ok: false }),
  visitGet: async () => ({ ok: true, practice: false, visit: { enforce: true, over: false, closed: false, no_checkout: false } }),
  visitSetOverReason: async () => ({ ok: true }),
}));

import WalkthroughForm from "@/components/overseer/WalkthroughForm";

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
const row = (id) => container.querySelector(`[data-item-id="${id}"]`);
const btn = (scope, text) => [...scope.querySelectorAll("button")].find((b) => b.textContent.trim() === text);
const box = (scope, text) => [...scope.querySelectorAll("label")].find((l) => l.textContent.trim() === text)?.querySelector("input");
async function click(el) { await act(async () => { el.dispatchEvent(new MouseEvent("click", { bubbles: true })); }); await settle(); }
const continueBtn = () => btn(container, "Continue to departure");

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  window.localStorage.clear();
  state.saveCalls = []; state.serverAnswers = [];
});
afterEach(() => { vi.useRealTimers(); document.body.innerHTML = ""; });

async function open() {
  await mount(<WalkthroughForm sectionsStartOpen facilityId={FA} />);
  await click(btn(container, "Start"));
}

describe("maintenance choice on the walkthrough screen", () => {
  it("shows two unticked boxes only on a maintenance item that Needs attention or is Not met, and blocks Continue with the reason", async () => {
    await open();
    expect(row("im").querySelector('[data-testid="maintenance-route"]')).toBeNull(); // not answered yet
    await click(btn(row("im"), "Needs attention"));
    const group = row("im").querySelector('[data-testid="maintenance-route"]');
    expect(group).not.toBeNull();
    expect(box(row("im"), "I'll handle it").checked).toBe(false);
    expect(box(row("im"), "Forward to leadership").checked).toBe(false);
    expect(continueBtn().disabled).toBe(true);
    expect(container.textContent).toContain("Choose \"I'll handle it\" or \"Forward to leadership\" before you move on.");
    // a non-maintenance item never shows it
    await click(btn(row("is"), "Not met"));
    expect(row("is").querySelector('[data-testid="maintenance-route"]')).toBeNull();
    await unmount();
  });

  it("ticking one unticks the other, a pick unblocks Continue, and the pick is saved to the server and the draft", async () => {
    await open();
    await click(btn(row("im"), "Not met"));
    await click(box(row("im"), "I'll handle it"));
    expect(box(row("im"), "I'll handle it").checked).toBe(true);
    expect(continueBtn().disabled).toBe(false);
    await click(box(row("im"), "Forward to leadership"));
    expect(box(row("im"), "I'll handle it").checked).toBe(false);
    expect(box(row("im"), "Forward to leadership").checked).toBe(true);
    await act(async () => { vi.advanceTimersByTime(5000); await Promise.resolve(); });
    await settle();
    const last = state.saveCalls.at(-1)?.patch ?? [];
    expect(last.find((a) => a.item_id === "im")).toMatchObject({ status: "not_met", maintenance_route: "refer" });
    const draft = JSON.parse([...Object.entries(window.localStorage)].find(([k]) => k.startsWith("overseer-walkthrough-draft:"))[1]);
    expect(draft.answers.im.maintenance_route).toBe("refer");
    // unticking leaves nothing picked and blocks again
    await click(box(row("im"), "Forward to leadership"));
    expect(continueBtn().disabled).toBe(true);
    await unmount();
  });

  it("the pick survives closing and reopening the screen", async () => {
    await open();
    await click(btn(row("im"), "Needs attention"));
    await click(box(row("im"), "I'll handle it"));
    await unmount();
    await mount(<WalkthroughForm sectionsStartOpen facilityId={FA} />);
    expect(box(row("im"), "I'll handle it").checked).toBe(true);
    expect(box(row("im"), "Forward to leadership").checked).toBe(false);
    expect(continueBtn().disabled).toBe(false);
    await unmount();
  });

  it("going back to Met removes the boxes and clears the pick (sent as null)", async () => {
    await open();
    await click(btn(row("im"), "Needs attention"));
    await click(box(row("im"), "I'll handle it"));
    await click(btn(row("im"), "Met"));
    expect(row("im").querySelector('[data-testid="maintenance-route"]')).toBeNull();
    expect(continueBtn().disabled).toBe(false);
    await act(async () => { vi.advanceTimersByTime(5000); await Promise.resolve(); });
    await settle();
    const sent = state.saveCalls.at(-1).patch.find((a) => a.item_id === "im");
    expect(sent).toMatchObject({ status: "met", maintenance_route: null });
    await unmount();
  });
});
