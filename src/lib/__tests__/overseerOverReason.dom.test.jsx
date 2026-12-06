// @vitest-environment jsdom
// Over-time reason box on the overseer check-out (departure step). The database decides whether a visit is over its time
// (visit_get) and refuses a check-out that is over with no reason; this screen asks for the reason first. The typed-text rule
// (every reason needs 20 to 500 characters of explanation) is a SCREEN rule only: the database requires text for "other" alone.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import React from "react";
import { createRoot } from "react-dom/client";
import { act } from "react-dom/test-utils";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
window.matchMedia = window.matchMedia || ((q) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} }));

const FA = "11111111-1111-4111-8111-111111111111";
const USER = "99999999-9999-4999-8999-999999999999";
const REFUSAL = "Choose a reason before you check out. You are over your allowed time.";
const overVisit = (extra = {}) => ({ ok: true, practice: false, visit: { enforce: true, over: true, closed: false, no_checkout: false, reason_code: null, reason_text: null, ...extra } });

const state = vi.hoisted(() => ({
  calls: [],
  visit: null,           // what visit_get answers (a function of the call number is not needed here)
  stampResults: [],      // queue of stampDeparture answers
  setReasonResults: [],  // queue of visitSetOverReason answers
}));

vi.mock("@/lib/AuthContext", () => ({ useAuth: () => ({ user: { id: USER }, actualUser: { id: USER } }) }));
vi.mock("@/hooks/useOverseerAccess", () => ({ useOverseerAccess: () => ({ loading: false, access: { portal_open: true } }) }));
vi.mock("@/lib/dateLA", async (orig) => ({ ...(await orig()), todayLA: () => "2026-12-03" }));
vi.mock("@/components/overseer/PhotoCapture", () => ({
  default: ({ onChange, paths, label }) => <button type="button" onClick={() => onChange(["w1/d.jpg"])}>{paths.length ? "photo taken" : label}</button>,
}));
vi.mock("@/lib/overseerPortalApi", () => ({
  newClientKey: () => "key-1",
  walkthroughItemsList: async () => ({ ok: true, items: [{ id: "i1", section: "s1", section_label: "Kitchen", label: "Floors clean", sort: 1, photo_requirement: "optional" }] }),
  walkthroughStart: async () => ({ ok: true, walkthrough: { id: "w1", status: "draft", facility_id: "11111111-1111-4111-8111-111111111111", arrival_at: "2026-12-03T17:00:00Z", departure_at: null } }),
  stampArrival: async () => ({ ok: true }),
  stampDeparture: async (id, photo) => { state.calls.push(["stampDeparture", id, photo]); return state.stampResults.shift() || { ok: true, departure_at: "2026-12-03T23:30:00Z" }; },
  saveAnswers: async () => ({ ok: true }),
  submitWalkthrough: async () => ({ ok: true, tasks_created: 0, urgent_alerts: 0 }),
  uploadWalkthroughPhoto: async () => ({ ok: true, path: "w1/p.jpg" }),
  photoUrl: async () => ({ ok: false }),
  visitGet: async (id) => { state.calls.push(["visitGet", id]); return typeof state.visit === "function" ? state.visit() : state.visit; },
  visitSetOverReason: async (id, code, text) => { state.calls.push(["visitSetOverReason", id, code, text]); return state.setReasonResults.shift() || { ok: true }; },
}));

import WalkthroughForm from "@/components/overseer/WalkthroughForm";
import {
  reasonNeeded, reasonProblem, reasonComplete, isOverTimeRefusal, initialReason,
  OVER_REASON_CODES, OVER_REASON_PROMPTS, OVER_REASON_MIN, OVER_REASON_MAX,
} from "@/lib/overseerOverReason";

let container, root;
async function settle() { for (let i = 0; i < 8; i += 1) await act(async () => { await Promise.resolve(); }); }
async function mount(el) {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => { root.render(el); });
  await settle();
}
async function unmount() { await act(async () => { root.unmount(); }); container.remove(); }
const byText = (txt) => [...container.querySelectorAll("button")].find((b) => b.textContent.trim() === txt);
async function click(el) { await act(async () => { el.dispatchEvent(new MouseEvent("click", { bubbles: true })); }); await settle(); }
const panel = () => container.querySelector('[data-testid="over-reason-panel"]');
const radio = (code) => container.querySelector(`input[type="radio"][value="${code}"]`);
const textarea = () => container.querySelector("#over-reason-text");
// React tracks the value itself, so a plain `.value =` would not register as a change.
async function type(el, value) {
  const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), "value").set;
  await act(async () => { setter.call(el, value); el.dispatchEvent(new Event("input", { bubbles: true })); });
  await settle();
}
async function toDepartureStep({ practice = false } = {}) {
  await mount(<WalkthroughForm facilityId={practice ? null : FA} isPractice={practice} />);
  await click(byText("Start"));
  await click(byText("Continue to departure"));
  await click(byText("Take departure photo"));
}
const names = () => state.calls.map((c) => c[0]);
const TEXT_OK = "x".repeat(OVER_REASON_MIN);

beforeEach(() => { window.localStorage.clear(); state.calls = []; state.visit = overVisit(); state.stampResults = []; state.setReasonResults = []; });
afterEach(() => { document.body.innerHTML = ""; });

describe("the rules file", () => {
  it("has the four reasons and the exact prompts", () => {
    expect(OVER_REASON_CODES).toEqual(["licensing_visit", "resident_emergency_awol", "staff_shortage", "other"]);
    expect(OVER_REASON_PROMPTS).toEqual({
      licensing_visit: "What occurred during the visit?",
      resident_emergency_awol: "Explain the emergency",
      staff_shortage: "Which shifts and what did you do about it?",
      other: "Describe what happened",
    });
    expect([OVER_REASON_MIN, OVER_REASON_MAX]).toEqual([20, 500]);
  });
  it("needs a reason only when the switch was on, the visit is over, it is not a next-day check-out, and it is not practice", () => {
    expect(reasonNeeded(overVisit())).toBe(true);
    expect(reasonNeeded(overVisit({ over: false }))).toBe(false);
    expect(reasonNeeded(overVisit({ enforce: false }))).toBe(false);
    expect(reasonNeeded(overVisit({ no_checkout: true }))).toBe(false); // database stores forgot_to_check_out and asks nothing
    expect(reasonNeeded(overVisit({ closed: true }))).toBe(false);
    expect(reasonNeeded(overVisit(), { isPractice: true })).toBe(false);
    expect(reasonNeeded({ ok: true, practice: true })).toBe(false);
    expect(reasonNeeded({ ok: false, error: "Not available yet." })).toBe(false);
    expect(reasonNeeded(null)).toBe(false);
  });
  it("complete = a listed reason plus 20 to 500 characters after trimming, for EVERY reason (not only other)", () => {
    for (const code of OVER_REASON_CODES) {
      expect(reasonProblem({ code, text: "" })).toBe("Type an explanation.");
      expect(reasonProblem({ code, text: " ".repeat(40) })).toBe("Type an explanation.");
      expect(reasonComplete({ code, text: "y".repeat(19) })).toBe(false);
      expect(reasonComplete({ code, text: `  ${"y".repeat(19)}  ` })).toBe(false); // spaces do not count
      expect(reasonComplete({ code, text: "y".repeat(20) })).toBe(true);
      expect(reasonComplete({ code, text: "y".repeat(500) })).toBe(true);
      expect(reasonComplete({ code, text: "y".repeat(501) })).toBe(false);
    }
    expect(reasonProblem({ code: "", text: TEXT_OK })).toBe("Choose a reason.");
    expect(reasonProblem({ code: "forgot_to_check_out", text: TEXT_OK })).toBe("Choose a reason."); // not a picker code
  });
  it("recognises the database refusal and picks up a reason already stored on the visit", () => {
    expect(isOverTimeRefusal(REFUSAL)).toBe(true);
    expect(isOverTimeRefusal("Something else")).toBe(false);
    expect(initialReason(overVisit({ reason_code: "staff_shortage", reason_text: "two callouts" }))).toEqual({ code: "staff_shortage", text: "two callouts" });
    expect(initialReason(overVisit({ reason_code: "forgot_to_check_out" }))).toEqual({ code: "", text: "" });
  });
});

describe("WalkthroughForm departure step", () => {
  it("not over time: no panel, Record departure works, and the reason call is never made", async () => {
    state.visit = overVisit({ over: false });
    await toDepartureStep();
    expect(names()).toContain("visitGet");
    expect(panel()).toBeNull();
    expect(byText("Record departure").disabled).toBe(false);
    await click(byText("Record departure"));
    expect(names()).toEqual(["visitGet", "stampDeparture"]);
    await unmount();
  });

  it("over time: panel shows, Record departure stays disabled until a reason AND 20+ typed characters, then the reason is saved BEFORE the departure is stamped", async () => {
    await toDepartureStep();
    expect(panel()).not.toBeNull();
    const btn = () => byText("Record departure");
    expect(btn().disabled).toBe(true);
    expect(textarea()).toBeNull(); // no prompt until a reason is picked

    for (const code of OVER_REASON_CODES) {
      await click(radio(code));
      expect(container.querySelector('label[for="over-reason-text"]').textContent).toBe(OVER_REASON_PROMPTS[code]);
      expect(btn().disabled).toBe(true); // a reason with no text is not enough
    }
    await click(radio("staff_shortage"));
    await type(textarea(), "y".repeat(19));
    expect(btn().disabled).toBe(true);
    await type(textarea(), `  ${"y".repeat(19)}  `);
    expect(btn().disabled).toBe(true); // padding does not count
    expect(textarea().getAttribute("maxlength")).toBe("500");
    await type(textarea(), "  Two call-outs on nights, I covered the 10pm shift.  ");
    expect(btn().disabled).toBe(false);

    await click(btn());
    expect(state.calls.filter((c) => c[0] !== "visitGet")).toEqual([
      ["visitSetOverReason", "w1", "staff_shortage", "Two call-outs on nights, I covered the 10pm shift."], // trimmed
      ["stampDeparture", "w1", "w1/d.jpg"],
    ]);
    expect(container.textContent).toContain("Departure recorded");
    await unmount();
  });

  it("if saving the reason fails, the departure is not stamped and the error shows", async () => {
    state.setReasonResults = [{ ok: false, error: "Choose one of the reasons in the list." }];
    await toDepartureStep();
    await click(radio("other"));
    await type(textarea(), TEXT_OK);
    await click(byText("Record departure"));
    expect(names()).not.toContain("stampDeparture");
    expect(container.querySelector('[role="alert"]').textContent).toBe("Choose one of the reasons in the list.");
    await unmount();
  });

  it("a next-day check-out (no_checkout) shows no panel, like the database", async () => {
    state.visit = overVisit({ no_checkout: true });
    await toDepartureStep();
    expect(panel()).toBeNull();
    expect(byText("Record departure").disabled).toBe(false);
    await unmount();
  });

  it("switch off at arrival (enforce false): no panel, behaviour as before", async () => {
    state.visit = overVisit({ enforce: false });
    await toDepartureStep();
    expect(panel()).toBeNull();
    expect(byText("Record departure").disabled).toBe(false);
    await unmount();
  });

  it("practice walkthrough: visit_get is not even called, no panel", async () => {
    await toDepartureStep({ practice: true });
    expect(names()).not.toContain("visitGet");
    expect(panel()).toBeNull();
    expect(byText("Record departure").disabled).toBe(false);
    await unmount();
  });

  it("visit_get unavailable: no panel up front (database stays the authority)", async () => {
    state.visit = { ok: false, error: "Not available yet." };
    await toDepartureStep();
    expect(panel()).toBeNull();
    expect(byText("Record departure").disabled).toBe(false);
    await unmount();
  });

  it("the visit turns over time while the step is open: the database refuses 'over your allowed time', the form re-reads visit_get and shows the panel, and a second try goes through", async () => {
    state.visit = overVisit({ over: false });
    state.stampResults = [{ ok: false, error: REFUSAL }];
    await toDepartureStep();
    expect(panel()).toBeNull();
    state.visit = overVisit(); // by now the visit is over
    await click(byText("Record departure"));
    expect(names()).toEqual(["visitGet", "stampDeparture", "visitGet"]); // re-read after the refusal
    expect(panel()).not.toBeNull();
    expect(container.querySelector('[role="alert"]').textContent).toBe(REFUSAL);
    expect(byText("Record departure").disabled).toBe(true);

    await click(radio("licensing_visit"));
    await type(textarea(), "State inspector stayed for the whole afternoon.");
    await click(byText("Record departure"));
    expect(state.calls.slice(3)).toEqual([
      ["visitSetOverReason", "w1", "licensing_visit", "State inspector stayed for the whole afternoon."],
      ["stampDeparture", "w1", "w1/d.jpg"],
    ]);
    await unmount();
  });

  it("the refusal shows the panel even when the re-read fails", async () => {
    state.visit = overVisit({ over: false });
    state.stampResults = [{ ok: false, error: REFUSAL }];
    await toDepartureStep();
    state.visit = { ok: false, error: "Not available yet." };
    await click(byText("Record departure"));
    expect(panel()).not.toBeNull();
    await unmount();
  });

  it("an unrelated departure error does not bring up the panel", async () => {
    state.visit = overVisit({ over: false });
    state.stampResults = [{ ok: false, error: "Not available yet." }];
    await toDepartureStep();
    await click(byText("Record departure"));
    expect(panel()).toBeNull();
    expect(names()).toEqual(["visitGet", "stampDeparture"]);
    await unmount();
  });
});
