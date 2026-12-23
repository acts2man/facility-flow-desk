// @vitest-environment jsdom
// Forms (Stage 4, owner rules 2026-12-18), through the real WalkthroughForm: one item per form, a "Resident files" group named
// from the CRM and a "Caregiver files" group (who is on shift today plus 2 picked at random), the choices Missing / Out of date /
// Worn / N/A saved as status + form_issue, and the whole-home forms under "Other paperwork". Only the API, the access hook, the
// resident and caregiver lists and the photo control are replaced.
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

const F = (id, code, label, sort, per = true) => ({ id, code, section: "forms", section_label: "Forms", sort, label, per_resident: per, category: per ? "files" : "safety", photo_requirement: "optional" });
const ITEMS = [
  { id: "p1", code: "P01", section: "kitchen_dining", section_label: "Kitchen and Dining", sort: 1, label: "Fridge is clean", per_resident: false, photo_requirement: "optional" },
  F("f602", "F01-602", "LIC 602", 2611),
  F("f625", "F01-625", "LIC 625", 2612),
  F("fcpr", "F02-CPR", "CPR", 2625),
  F("ftb", "F02-TB", "TB test", 2626),
  F("f04", "F04", "Emergency plan posted", 2640, false),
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
const people = vi.hoisted(() => ({ caregiverFilePeople: null }));
vi.mock("@/lib/caregiverFileApi", () => ({ caregiverFilePeople: (...a) => people.caregiverFilePeople(...a) }));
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
  people.caregiverFilePeople = vi.fn(async () => ["Ana P.", "Ben T."]);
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


const group = (kind) => q(`[data-testid="${kind === "caregiver" ? "wt-caregivers" : "wt-residents"}"]`);
const pick = async (label) => click(button(label, q('[data-testid="wt-form-choices"]')));
const done = () => click(q('[data-testid="wt-tick-done"]'));

describe("Forms: two groups of people", () => {
  it("lists residents' files from the CRM and caregivers' files from today's shifts, and the home's forms under Other paperwork", async () => {
    expect(text(mapRow("forms"))).toContain("2 residents · 2 caregivers");
    await openSection("forms");
    expect(people.caregiverFilePeople).toHaveBeenCalledWith("f1", "wt-1");
    expect(text(group("resident"))).toContain("Resident files");
    expect(qa("[data-resident]", group("resident")).map((el) => el.getAttribute("data-resident"))).toEqual(["Mary Lee", "Jose Ruiz"]);
    expect(text(group("caregiver"))).toContain("Caregiver files");
    expect(text(group("caregiver"))).toContain("on shift today plus 2 picked at random");
    expect(qa("[data-resident]", group("caregiver")).map((el) => el.getAttribute("data-resident"))).toEqual(["Ana P.", "Ben T."]);
    expect(text(group("caregiver"))).toContain("Other paperwork");
    expect(text(group("resident"))).not.toContain("Other paperwork");
    expect(text(q('[data-testid="wt-section"]'))).toContain("0 of 4 files checked");
  });

  it("a resident's form: Out of date is saved as Not met with form_issue, the rest of the binder as Met", async () => {
    await openSection("forms");
    await click(buttonStarting("Mary Lee", group("resident")));
    expect(text(group("resident"))).toContain("All 2 forms are in the binder");
    await click(buttonStarting("LIC 602", group("resident")));
    const sheet = q('[data-testid="wt-tick-sheet"]');
    expect(qa("button", q('[data-testid="wt-form-choices"]')).map(text)).toEqual(["Missing", "Out of date", "Worn (bent, torn, smudged)", "N/A for this person"]);
    expect(text(sheet)).not.toContain("Unsafe right now?");
    await pick("Out of date");
    await done();
    expect(text(q('[data-resident="Mary Lee"] [data-testid="wt-tick-tag"]'))).toBe("Out of date");
    expect(text(q('[data-resident="Mary Lee"]'))).toContain("Every other form is in the binder");
    await click(q('[data-resident="Mary Lee"] [data-testid="wt-resident-all-met"]'));
    await autosave();
    const s = sent();
    expect(s["f602|Mary Lee"]).toEqual(expect.objectContaining({ status: "not_met", form_issue: "out_of_date" }));
    expect(s["f625|Mary Lee"].status).toBe("met");
    expect(s["f625|Mary Lee"].form_issue).toBeUndefined();
    expect(s["fcpr|Mary Lee"]).toBeUndefined(); // a resident never gets caregiver-file rows
  });

  it("a caregiver's file: Worn is Needs attention, Missing is Not met; unticking sends Met with no form_issue", async () => {
    await openSection("forms");
    await click(buttonStarting("Ana P.", group("caregiver")));
    await click(buttonStarting("CPR", group("caregiver")));
    await pick("Worn (bent, torn, smudged)");
    await done();
    await click(buttonStarting("TB test", group("caregiver")));
    await pick("Missing");
    await done();
    await autosave();
    let s = sent();
    expect(s["fcpr|Ana P."]).toEqual(expect.objectContaining({ status: "needs_attention", form_issue: "worn" }));
    expect(s["ftb|Ana P."]).toEqual(expect.objectContaining({ status: "not_met", form_issue: "missing" }));
    expect(s["f602|Ana P."]).toBeUndefined(); // a caregiver never gets resident-file rows
    calls.length = 0;
    await click(buttonStarting("TB test", group("caregiver"))); // ticked: tapping unticks it
    await autosave();
    s = sent();
    expect(s["ftb|Ana P."].status).toBe("met");
    expect(s["ftb|Ana P."].form_issue).toBeUndefined();
  });

  it("N/A on a form carries no form_issue, and a whole-home form keeps the ordinary choices", async () => {
    await openSection("forms");
    await click(buttonStarting("Jose Ruiz", group("resident")));
    await click(buttonStarting("LIC 625", group("resident")));
    await pick("N/A for this person");
    await done();
    await click(buttonStarting("Emergency plan posted"));
    const sheet = q('[data-testid="wt-tick-sheet"]');
    expect(q('[data-testid="wt-form-choices"]', sheet)).toBeNull();
    expect(button("Not met", sheet)).toBeTruthy();
    await click(button("Not met", sheet));
    await done();
    await autosave();
    const s = sent();
    expect(s["f625|Jose Ruiz"].status).toBe("na");
    expect(s["f625|Jose Ruiz"].form_issue).toBeUndefined();
    expect(s["f04|"].status).toBe("not_met");
    expect(s["f04|"].form_issue).toBeUndefined();
  });

  it("a caregiver typed in by hand gets only caregiver-file rows", async () => {
    await openSection("forms");
    await type(q('input[placeholder="Another caregiver? First name"]'), "Cara");
    await click(button("Add", group("caregiver")));
    expect(qa("[data-resident]", group("caregiver")).map((el) => el.getAttribute("data-resident"))).toEqual(["Ana P.", "Ben T.", "Cara"]);
    expect(qa("[data-resident]", group("resident")).map((el) => el.getAttribute("data-resident"))).toEqual(["Mary Lee", "Jose Ruiz"]);
  });
});
