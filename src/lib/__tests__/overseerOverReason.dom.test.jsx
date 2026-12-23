// @vitest-environment jsdom
// Over-time reason box on the overseer check-out (departure step). The database decides whether a visit is over its time
// (visit_get) and refuses a check-out that is over with no reason; this screen asks for the reason first. The typed-text rule
// (every reason needs 20 to 500 characters of explanation, and not repeated characters) is ALSO the database's rule since migration
// 20261207043500 (walkthrough_visit__reason_problem), so the screen and visit_set_over_reason agree.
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
  serverStamped: false,  // the database has stamped the departure (so visit_set_over_reason now says already_checked_out)
  lostReplies: 0,        // how many next stampDeparture calls reach the server and stamp, but the phone never gets the answer
}));

vi.mock("@/api/base44Client", () => ({ base44: { entities: { Room: { filter: async () => [] } } } }));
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
  stampDeparture: async (id, photo) => {
    state.calls.push(["stampDeparture", id, photo]);
    if (state.lostReplies > 0) { state.lostReplies -= 1; state.serverStamped = true; return { ok: false, error: "Failed to fetch" }; } // stamped, reply lost
    const queued = state.stampResults.shift();
    if (queued) return queued;
    state.serverStamped = true; // idempotent on the server: a second call returns the same time
    return { ok: true, departure_at: "2026-12-03T23:30:00Z" };
  },
  saveAnswers: async () => ({ ok: true }),
  setWalkthroughFixPlan: async () => ({ ok: true, saved: 0, extras: 0 }), submitWalkthrough: async () => ({ ok: true, tasks_created: 0, urgent_alerts: 0 }),
  uploadWalkthroughPhoto: async () => ({ ok: true, path: "w1/p.jpg" }),
  photoUrl: async () => ({ ok: false }),
  visitGet: async (id) => { state.calls.push(["visitGet", id]); return typeof state.visit === "function" ? state.visit() : state.visit; },
  visitSetOverReason: async (id, code, text) => {
    state.calls.push(["visitSetOverReason", id, code, text]);
    // the migration's answer once the departure is stamped (visit_set_over_reason, v.departure_at is not null)
    if (state.serverStamped) return { ok: false, code: "already_checked_out", error: "You have already checked out." };
    return state.setReasonResults.shift() || { ok: true };
  },
}));

import WalkthroughForm from "@/components/overseer/WalkthroughForm";
import {
  reasonNeeded, reasonProblem, reasonComplete, isOverTimeRefusal, isAlreadyCheckedOut, initialReason, VISIT_CHECK_TIMEOUT_MS,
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
  await mount(<WalkthroughForm sectionsStartOpen facilityId={practice ? null : FA} isPractice={practice} />);
  await click(byText("Start"));
  await click(byText("Continue to departure"));
  await click(byText("Take departure photo"));
}
const names = () => state.calls.map((c) => c[0]);
// A real-looking text of exactly n characters (four different letters, no spaces), so it is never "repeated characters".
const real = (n) => "abcd".repeat(Math.ceil(n / 4)).slice(0, n);
const TEXT_OK = real(OVER_REASON_MIN);

beforeEach(() => { window.localStorage.clear(); state.calls = []; state.visit = overVisit(); state.stampResults = []; state.setReasonResults = []; state.serverStamped = false; state.lostReplies = 0; });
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
      expect(reasonComplete({ code, text: real(19) })).toBe(false);
      expect(reasonComplete({ code, text: `  ${real(19)}  ` })).toBe(false); // spaces do not count
      expect(reasonComplete({ code, text: real(20) })).toBe(true);
      expect(reasonComplete({ code, text: real(500) })).toBe(true);
      expect(reasonComplete({ code, text: real(501) })).toBe(false);
      // Repeated characters are refused (fewer than 4 different non-space characters), whatever the length.
      expect(reasonProblem({ code, text: "x".repeat(30) })).toBe("Write a real explanation in your own words, not repeated characters.");
      expect(reasonComplete({ code, text: "ab ab ab ab ab ab ab ab ab" })).toBe(false);
      expect(reasonComplete({ code, text: "Aa Bb Aa Bb Aa Bb Aa Bb Aa" })).toBe(false); // case does not add characters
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

describe("isAlreadyCheckedOut", () => {
  it("is true only for the database's already_checked_out answer, matched on its code", () => {
    expect(isAlreadyCheckedOut({ ok: false, code: "already_checked_out", error: "You have already checked out." })).toBe(true);
    for (const r of [
      { ok: false, code: "invalid_value", error: "Choose one of the reasons in the list." },
      { ok: false, code: "reason_text_required", error: 'Add a few words for "other".' },
      { ok: false, code: "no_visit", error: "This visit has not started. Record your arrival first." },
      { ok: false, code: "no_arrival", error: "Record your arrival first." },
      { ok: false, error: "You have already checked out." }, // the words alone, with no code, are not trusted
      { ok: false, error: "Not available yet." },
      { ok: true }, null, undefined,
    ]) expect(isAlreadyCheckedOut(r)).toBe(false);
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

describe("a lost reply after the departure was stamped", () => {
  it("reason saved and departure stamped, the phone never got the reply, she taps Record departure again: no error, ends on Review", async () => {
    state.lostReplies = 1;
    await toDepartureStep();
    await click(radio("staff_shortage"));
    await type(textarea(), "Two call-outs on nights, I covered the 10pm shift.");

    await click(byText("Record departure")); // tap 1: server stamps, the reply is lost
    expect(container.querySelector('[role="alert"]').textContent).toBe("Failed to fetch");
    expect(container.textContent).not.toContain("Departure recorded");

    await click(byText("Record departure")); // tap 2: the database now says already_checked_out; the stamp is idempotent
    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect(container.textContent).not.toContain("You have already checked out.");
    expect(container.textContent).toContain("Departure recorded");
    expect(state.calls.filter((c) => c[0] !== "visitGet").map((c) => c[0])).toEqual([
      "visitSetOverReason", "stampDeparture", "visitSetOverReason", "stampDeparture", // tap 2 still went on to the stamp
    ]);

    await click(byText("Review"));
    expect(container.textContent).toContain("Marked unsafe right now");
    expect(container.querySelector('[role="alert"]')).toBeNull();
    await unmount();
  });

  it("any OTHER reason-save error still stops the departure (nothing is swallowed)", async () => {
    for (const bad of [
      { ok: false, code: "invalid_value", error: "Choose one of the reasons in the list." },
      { ok: false, code: "no_visit", error: "This visit has not started. Record your arrival first." },
      { ok: false, code: "no_arrival", error: "Record your arrival first." },
      { ok: false, error: "You have already checked out." }, // same words, no code
      { ok: false, error: "Not available yet." },
    ]) {
      window.localStorage.clear(); state.calls = []; state.setReasonResults = [bad]; // a fresh phone each pass (no saved draft)
      await toDepartureStep();
      await click(radio("other"));
      await type(textarea(), TEXT_OK);
      await click(byText("Record departure"));
      expect(names()).not.toContain("stampDeparture");
      expect(container.querySelector('[role="alert"]').textContent).toBe(bad.error);
      await unmount();
    }
  });
});

describe("Record departure waits for the first visit_get", () => {
  const gated = (answer) => {
    let release; const gate = new Promise((r) => { release = r; });
    state.visit = () => gate.then(() => (typeof answer === "function" ? answer() : answer));
    return release;
  };

  it("is disabled, and a tap does nothing, until visit_get has returned; then enabled when the visit is not over", async () => {
    const release = gated(overVisit({ over: false }));
    await toDepartureStep();
    expect(byText("Record departure").disabled).toBe(true);
    expect(panel()).toBeNull();
    await click(byText("Record departure"));
    expect(names()).toEqual(["visitGet"]); // no stamp was attempted
    await act(async () => { release(); }); await settle();
    expect(byText("Record departure").disabled).toBe(false);
    expect(panel()).toBeNull();
    await click(byText("Record departure"));
    expect(names()).toEqual(["visitGet", "stampDeparture"]);
    await unmount();
  });

  it("when visit_get says over time, the panel appears and the button stays disabled until the reason is complete", async () => {
    const release = gated(overVisit());
    await toDepartureStep();
    expect(byText("Record departure").disabled).toBe(true);
    await act(async () => { release(); }); await settle();
    expect(panel()).not.toBeNull();
    expect(byText("Record departure").disabled).toBe(true);
    await click(radio("other"));
    await type(textarea(), TEXT_OK);
    expect(byText("Record departure").disabled).toBe(false);
    await unmount();
  });

  it("a failed visit_get still releases the button (the database stays the authority)", async () => {
    const release = gated({ ok: false, error: "Not available yet." });
    await toDepartureStep();
    expect(byText("Record departure").disabled).toBe(true);
    await act(async () => { release(); }); await settle();
    expect(byText("Record departure").disabled).toBe(false);
    expect(panel()).toBeNull();
    await unmount();
  });

  it("a visit_get that never answers cannot trap her: the button is released after the timeout", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      state.visit = () => new Promise(() => {}); // never settles
      await toDepartureStep();
      expect(byText("Record departure").disabled).toBe(true);
      await act(async () => { vi.advanceTimersByTime(VISIT_CHECK_TIMEOUT_MS - 1); });
      expect(byText("Record departure").disabled).toBe(true);
      await act(async () => { vi.advanceTimersByTime(2); });
      await settle();
      expect(byText("Record departure").disabled).toBe(false);
      await click(byText("Record departure")); // the database refusal path still applies from here
      expect(names()).toContain("stampDeparture");
    } finally { vi.useRealTimers(); }
    await unmount();
  });

  it("practice: never waits (visit_get is not called)", async () => {
    await toDepartureStep({ practice: true });
    expect(names()).not.toContain("visitGet");
    expect(byText("Record departure").disabled).toBe(false);
    await unmount();
  });
});
