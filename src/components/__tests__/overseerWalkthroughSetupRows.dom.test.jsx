// @vitest-environment jsdom
// Home Setup drives the room rows (owner decision 2026-12-18): one hot-water row per bathroom, no Caregiver Room section when
// the setup says 0 caregiver rooms, and the map header names the counts. Built from the Option B map test.
// Option B walkthrough layout (owner decision 2026-12-18), through the real WalkthroughForm: the numbered section map, one
// section at a time, "Everything else is met" flashing once on Next, and resident sections grouped by person (names from the CRM,
// tick only what needs work, one note per resident saved on each of that person's rows). Only the API, the access hook,
// the resident list and the photo control are replaced.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import React from "react";
import { createRoot } from "react-dom/client";
import { act } from "react-dom/test-utils";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
window.matchMedia = window.matchMedia || ((q) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} }));
window.scrollTo = () => {};
vi.mock("@/api/base44Client", () => ({ base44: { entities: { Room: { filter: async () => [] } } } }));
vi.mock("@/lib/AuthContext", () => ({ useAuth: () => ({ user: { id: "user-map-1" }, actualUser: { id: "user-map-1" } }) }));
const setupData = vi.hoisted(() => ({ value: { bathrooms: 2, living_rooms: 1, staff_rooms: 0 } }));
vi.mock("@/lib/supabaseClient", () => ({ supabase: { rpc: async (fn) => ({ data: fn === "home_setup_read" ? setupData.value : null, error: null }) } }));

const ITEMS = [
  { id: "p1", code: "P01", section: "kitchen_dining", section_label: "Kitchen and Dining", sort: 1, label: "Fridge is clean", per_resident: false, photo_requirement: "optional" },
  { id: "p2", code: "P02", section: "kitchen_dining", section_label: "Kitchen and Dining", sort: 2, label: "Food is dated", per_resident: false, photo_requirement: "optional" },
  { id: "r1", code: "R01", section: "resident_check", section_label: "Resident Check", sort: 10, label: "Grooming done", per_resident: true, photo_requirement: "optional", looks_like: "Uncombed, unwashed." },
  { id: "r2", code: "R02", section: "resident_check", section_label: "Resident Check", sort: 11, label: "Clean clothes", per_resident: true, photo_requirement: "optional" },
  { id: "r5", code: "R05", section: "resident_check", section_label: "Resident Check", sort: 12, label: "Caregiver is respectful", per_resident: false, photo_requirement: "optional" },
  { id: "b1", code: "P21B", section: "bathrooms", section_label: "Bathroom(s)", sort: 15, label: "Hot water at each bathroom", per_resident: true, photo_requirement: "required" },
  { id: "b2", code: "BA02", section: "bathrooms", section_label: "Bathroom(s)", sort: 16, label: "Clean (all bathrooms)", per_resident: false, photo_requirement: "optional" },
  { id: "c2", code: "SR02", section: "staff_room", section_label: "Caregiver Room", sort: 17, label: "Caregiver room is locked", per_resident: true, photo_requirement: "optional" },
  { id: "f2", code: "F02", section: "forms", section_label: "Forms", sort: 20, label: "Employee file", per_resident: true, photo_requirement: "optional" },
];
const api = vi.hoisted(() => ({ saveAnswers: null }));
vi.mock("@/lib/overseerPortalApi", () => ({
  walkthroughItemsList: vi.fn(async () => ({ ok: true, items: ITEMS })),
  walkthroughStart: vi.fn(async () => ({ ok: true, walkthrough: { id: "wt-1", arrival_at: "2026-12-21T16:00:00Z" } })),
  stampArrival: vi.fn(async () => ({ ok: true })),
  stampDeparture: vi.fn(async () => ({ ok: true })),
  setWalkthroughFixPlan: async () => ({ ok: true, saved: 0, extras: 0 }), submitWalkthrough: vi.fn(async () => ({ ok: true })),
  newClientKey: () => "ck-map",
  saveAnswers: (...a) => api.saveAnswers(...a),
  visitGet: vi.fn(async () => ({ ok: true, practice: false, visit: { enforce: true, over: false, closed: false, no_checkout: false } })),
  visitSetOverReason: vi.fn(async () => ({ ok: true })),
}));
vi.mock("@/lib/overseerMarCheckApi", () => ({
  marCheckHomeResidents: vi.fn(async () => ({ ok: true, residents: [{ name: "Mary Lee" }, { name: "Jose Ruiz" }] })),
}));
vi.mock("@/hooks/useOverseerAccess", () => ({ useOverseerAccess: () => ({ loading: false, access: { portal_open: true } }) }));
vi.mock("@/components/overseer/PhotoCapture", () => ({ default: ({ label }) => <span data-testid="photo">{label}</span> }));

import WalkthroughForm from "@/components/overseer/WalkthroughForm";

let host; let root;
const text = (el) => (el?.textContent || "").replace(/\s+/g, " ").trim();
const q = (sel, scope = document) => scope.querySelector(sel);
const qa = (sel, scope = document) => Array.from(scope.querySelectorAll(sel));
const button = (label, scope = document) => qa("button", scope).find((b) => text(b) === label);
async function click(el) { await act(async () => { el.dispatchEvent(new MouseEvent("click", { bubbles: true })); }); }

async function mount() {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => { root.render(<WalkthroughForm facilityId="f1" />); });
  await act(async () => { await vi.advanceTimersByTimeAsync(0); });
  await click(button("Start"));
  await act(async () => { await vi.advanceTimersByTimeAsync(0); });
}
beforeEach(() => {
  window.localStorage.clear();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  api.saveAnswers = vi.fn(async (id, answers) => ({ ok: true, saved: answers.length }));
});
afterEach(async () => {
  await act(async () => { root.unmount(); });
  host.remove();
  vi.useRealTimers();
});
const rowNames = (itemId) => qa(`[data-item-id="${itemId}"] input:not([type="checkbox"]):not([type="radio"])`).map((i) => i.value).filter(Boolean);

describe("Home Setup drives the room rows", () => {
  it("two bathrooms give two hot-water rows; 0 caregiver rooms means no Caregiver Room section", async () => {
    setupData.value = { bathrooms: 2, living_rooms: 1, staff_rooms: 0 };
    await mount();
    expect(q('[data-map-section="staff_room"]')).toBeNull();
    expect(text(q('[data-testid="wt-map-layout"]'))).toContain("2 bathrooms");
    await click(q('[data-map-section="bathrooms"]'));
    expect(rowNames("b1")).toEqual(["Bathroom 1", "Bathroom 2"]);
  });

  it("caregiver rooms in the setup give one row each; the rows never carry resident names", async () => {
    setupData.value = { bathrooms: 1, living_rooms: 1, staff_rooms: 2 };
    await mount();
    expect(text(q('[data-testid="wt-map-layout"]'))).toContain("2 caregiver rooms");
    await click(q('[data-map-section="staff_room"]'));
    expect(rowNames("c2")).toEqual(["Caregiver room 1", "Caregiver room 2"]);
    expect(text(document.body)).not.toContain("Mary Lee");
  });

  it("no setup saved yet: one row each, and the Caregiver Room section stays", async () => {
    setupData.value = null;
    await mount();
    expect(q('[data-map-section="staff_room"]')).not.toBeNull();
    await click(q('[data-map-section="bathrooms"]'));
    expect(rowNames("b1")).toEqual(["Bathroom 1"]);
  });
});
