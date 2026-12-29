// @vitest-environment jsdom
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
vi.mock("@/lib/supabaseClient", () => ({ supabase: { rpc: async () => ({ data: null }) } }));

const ITEMS = [
  { id: "p1", code: "P01", section: "kitchen_dining", section_label: "Kitchen and Dining", sort: 1, label: "Fridge is clean", per_resident: false, photo_requirement: "optional" },
  { id: "p2", code: "P02", section: "kitchen_dining", section_label: "Kitchen and Dining", sort: 2, label: "Food is dated", per_resident: false, photo_requirement: "optional" },
  { id: "r1", code: "R01", section: "resident_check", section_label: "Resident Check", sort: 10, label: "Grooming done", per_resident: true, photo_requirement: "optional", looks_like: "Uncombed, unwashed." },
  { id: "r2", code: "R02", section: "resident_check", section_label: "Resident Check", sort: 11, label: "Clean clothes", per_resident: true, photo_requirement: "optional" },
  { id: "r5", code: "R05", section: "resident_check", section_label: "Resident Check", sort: 12, label: "Caregiver is respectful", per_resident: false, photo_requirement: "optional" },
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

let host; let root; let calls;
const text = (el) => (el?.textContent || "").replace(/\s+/g, " ").trim();
const q = (sel, scope = document) => scope.querySelector(sel);
const qa = (sel, scope = document) => Array.from(scope.querySelectorAll(sel));
const button = (label, scope = document) => qa("button", scope).find((b) => text(b) === label);
const buttonStarting = (label, scope = document) => qa("button", scope).find((b) => text(b).startsWith(label));
async function click(el) { await act(async () => { el.dispatchEvent(new MouseEvent("click", { bubbles: true })); }); }
async function type(el, value) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), "value").set.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
async function autosave() { await act(async () => { await vi.advanceTimersByTimeAsync(1000); }); }
const sent = () => {
  const out = {};
  for (const c of calls) for (const a of c.answers) out[`${a.item_id}|${a.resident_label || ""}`] = a;
  return out;
};
const mapRow = (section) => q(`[data-map-section="${section}"]`);
const openSection = (section) => click(mapRow(section));

beforeEach(async () => {
  window.localStorage.clear();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  calls = [];
  api.saveAnswers = vi.fn(async (id, answers) => { calls.push({ id, answers }); return { ok: true, saved: answers.length }; });
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => { root.render(<WalkthroughForm facilityId="f1" />); });
  await act(async () => { await vi.advanceTimersByTimeAsync(0); });
  await click(button("Start"));
  await act(async () => { await vi.advanceTimersByTimeAsync(0); });
});
afterEach(async () => {
  await act(async () => { root.unmount(); });
  host.remove();
  vi.useRealTimers();
});

describe("the section map", () => {
  it("lists every section with a fixed number, in the home's order, and nothing done yet", () => {
    const rows = qa("[data-map-section]");
    expect(rows.map((r) => r.getAttribute("data-map-section"))).toEqual(["kitchen_dining", "forms", "resident_check"]);
    expect(rows.map((r) => text(q("span", r)))).toEqual(["1", "2", "3"]);
    expect(text(q('[data-testid="wt-map-count"]'))).toBe("0 / 3");
    expect(text(mapRow("kitchen_dining"))).toContain("2 questions");
    expect(text(mapRow("resident_check"))).toContain("2 residents");
    expect(text(q('[data-testid="wt-map-continue"]'))).toContain("1 · Kitchen and Dining");
    expect(text(document.body)).not.toMatch(/fill (this|it) out in this order/i);
  });

  it("Finish goes on to the departure photo", async () => {
    await click(q('[data-testid="wt-map-finish"]'));
    expect(text(document.body)).toContain("Departure photo");
  });
});

describe("one section at a time", () => {
  it("opens a section with its number and questions, and saves an answer", async () => {
    await openSection("kitchen_dining");
    const sec = q('[data-testid="wt-section"]');
    expect(text(sec)).toContain("Kitchen and Dining");
    expect(text(sec)).toContain("Question 1 of 2");
    const card = q('[data-item-id="p1"]');
    await click(button("Met", card));
    await autosave();
    expect(sent()["p1|"]).toEqual(expect.objectContaining({ status: "met" }));
    expect(mapRow("kitchen_dining")).toBeNull(); // the map is not on screen while a section is open
  });

  it("Next on a half-done section flashes 'Everything else is met' once, then moves on", async () => {
    await openSection("kitchen_dining");
    await click(button("Met", q('[data-item-id="p1"]')));
    await click(q('[data-testid="wt-next"]'));
    expect(q('[data-testid="section-all-met"]').className).toContain("wt-nudge");
    expect(q('[data-testid="wt-section"]').getAttribute("data-section")).toBe("kitchen_dining");
    await click(q('[data-testid="wt-next"]'));
    expect(q('[data-testid="wt-section"]').getAttribute("data-section")).toBe("forms");
  });

  it("'Everything else is met' answers the rest as Met and the section turns green on the map", async () => {
    await openSection("kitchen_dining");
    await click(button("Needs attention", q('[data-item-id="p1"]')));
    await click(q('[data-testid="section-all-met"]'));
    await autosave();
    expect(sent()["p1|"].status).toBe("needs_attention");
    expect(sent()["p2|"].status).toBe("met");
    await click(q('[data-testid="wt-all-sections"]'));
    expect(mapRow("kitchen_dining").getAttribute("data-state")).toBe("done");
    expect(text(mapRow("kitchen_dining"))).toContain("1 problem");
  });

  it("ticking 'All met' a second time undoes it: the filled answers go blank and are sent as clears (owner ask 2026-12-29)", async () => {
    await openSection("kitchen_dining");
    await click(button("Needs attention", q('[data-item-id="p1"]')));
    await click(q('[data-testid="section-all-met"]'));
    await autosave();
    expect(q('[data-testid="section-all-met"]').getAttribute("aria-pressed")).toBe("true");
    await click(q('[data-testid="section-all-met"]'));
    expect(q('[data-testid="section-all-met"]').getAttribute("aria-pressed")).toBe("false");
    await autosave();
    expect(sent()["p2|"]).toEqual({ item_id: "p2", clear: true });
    expect(sent()["p1|"].status).toBe("needs_attention"); // her own answer is never taken back
    expect(text(q('[data-testid="wt-section"]'))).toContain("1 of 2 answered");
    await click(q('[data-testid="section-all-met"]'));
    await autosave();
    expect(sent()["p2|"].status).toBe("met"); // and it can be ticked again
  });

  it("a problem answer opens 'What did you see?' and 'Unsafe right now?'", async () => {
    await openSection("kitchen_dining");
    const card = q('[data-item-id="p2"]');
    expect(text(card)).not.toContain("What did you see?");
    await click(button("Not met", card));
    expect(text(q('[data-item-id="p2"]'))).toContain("What did you see?");
    expect(text(q('[data-item-id="p2"]'))).toContain("Unsafe right now?");
  });
});

describe("resident sections, grouped by person", () => {
  it("lists the CRM's residents by name, each closed until tapped", async () => {
    await openSection("resident_check");
    expect(qa("[data-resident]").map((el) => el.getAttribute("data-resident"))).toEqual(["Mary Lee", "Jose Ruiz"]);
    expect(q('[data-testid="wt-resident-all-met"]')).toBeNull();
    await click(buttonStarting("Mary Lee"));
    expect(q('[data-testid="wt-resident-all-met"]')).not.toBeNull();
  });

  it("tick one item, then 'Everything else is met': one problem and the rest Met, for that resident only", async () => {
    await openSection("resident_check");
    await click(buttonStarting("Mary Lee"));
    await click(buttonStarting("Grooming done"));
    const sheet = q('[data-testid="wt-tick-sheet"]');
    expect(text(sheet)).toContain("Mary Lee");
    await click(button("Needs attention", sheet));
    await click(q('[data-testid="wt-tick-done"]'));
    expect(text(q('[data-resident="Mary Lee"]'))).toContain("Everything else is met");
    await click(q('[data-testid="wt-resident-all-met"]'));
    await autosave();
    const s = sent();
    expect(s["r1|Mary Lee"].status).toBe("needs_attention");
    expect(s["r2|Mary Lee"].status).toBe("met");
    expect(s["r1|Jose Ruiz"]).toBeUndefined();
  });

  it("the one note box is saved on each of that resident's rows", async () => {
    await openSection("resident_check");
    await click(buttonStarting("Jose Ruiz"));
    await click(q('[data-testid="wt-resident-all-met"]'));
    await type(q('[data-resident="Jose Ruiz"] textarea'), "Refused a shower this morning");
    await autosave();
    const s = sent();
    expect(s["r1|Jose Ruiz"].note).toBe("Refused a shower this morning");
    expect(s["r2|Jose Ruiz"].note).toBe("Refused a shower this morning");
  });

  it("tapping a ticked item again unticks it, which saves it as Met", async () => {
    await openSection("resident_check");
    await click(buttonStarting("Mary Lee"));
    await click(buttonStarting("Clean clothes"));
    await click(button("Not met", q('[data-testid="wt-tick-sheet"]')));
    await click(q('[data-testid="wt-tick-done"]'));
    await autosave();
    expect(sent()["r2|Mary Lee"].status).toBe("not_met");
    await click(buttonStarting("Clean clothes"));
    await autosave();
    expect(sent()["r2|Mary Lee"].status).toBe("met");
  });

  it("'Not here today' marks the rest of that resident N/A", async () => {
    await openSection("resident_check");
    await click(buttonStarting("Jose Ruiz"));
    await click(button("Not here today? Mark the rest N/A"));
    await autosave();
    expect(sent()["r1|Jose Ruiz"].status).toBe("na");
    expect(sent()["r2|Jose Ruiz"].status).toBe("na");
  });

  it("whole-home items stay whole-home, under 'For the whole home'", async () => {
    await openSection("resident_check");
    expect(text(q('[data-testid="wt-residents"]'))).toContain("For the whole home");
    await click(q('[data-testid="wt-home-all-met"]'));
    await autosave();
    expect(sent()["r5|"]).toEqual(expect.objectContaining({ status: "met" }));
  });

  it("Next flashes the box of a resident who was started but not finished", async () => {
    await openSection("resident_check");
    await click(buttonStarting("Mary Lee"));
    await click(buttonStarting("Grooming done"));
    await click(button("Needs attention", q('[data-testid="wt-tick-sheet"]')));
    await click(q('[data-testid="wt-tick-done"]'));
    await click(buttonStarting("Mary Lee")); // close her
    await click(q('[data-testid="wt-next"]'));
    expect(q('[data-testid="wt-resident-all-met"]').className).toContain("wt-nudge");
  });

  it("employee-file rows are never filled with resident names", async () => {
    await openSection("forms");
    expect(qa("[data-resident]")).toHaveLength(0);
    expect(qa("[data-row-key]")).toHaveLength(0);
    expect(button("Add another person")).toBeTruthy();
  });
});
