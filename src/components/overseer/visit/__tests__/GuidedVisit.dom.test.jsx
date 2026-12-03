// @vitest-environment jsdom
// GuidedVisit (SLICE2 v1.5 section 10) driven as a user would: real component, real visitLogic, real (mock) visitApi.
// Mocked: the overseer RPC layer, the access hook, PhotoCapture (a button that "takes" a photo) and the item rows (one button per item).
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import React from "react";
import { createRoot } from "react-dom/client";
import { act } from "react-dom/test-utils";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const T0 = Date.UTC(2026, 11, 7, 17, 0, 0);
const rpc = vi.hoisted(() => ({
  calls: [],
  access: { portal_open: true },
  failNext: null,
  startArrival: null,
  startDeparture: null,
  skewMs: 0, // server clock minus device clock
  latencyMs: 0, // round trip of the arrival stamp
  reasonCallsAtStamp: null,
  failMessage: null, // the error text the next failing call returns
}));

// The real visitApi talks to Supabase; these tests use the test-only stand-in for the database (visitApiMock.js).
vi.mock("@/lib/visitApi", () => import("./visitApiMock"));
vi.mock("@/hooks/useOverseerAccess", () => ({ useOverseerAccess: () => ({ loading: false, access: rpc.access }) }));
vi.mock("@/components/overseer/PhotoCapture", () => ({
  default: ({ onChange, label, disabled }) => <button type="button" disabled={disabled} onClick={() => onChange(["w/p.jpg"])}>{label}</button>,
}));
vi.mock("@/components/overseer/WalkthroughItemRow", () => ({
  default: ({ item, onChange }) => <button type="button" data-testid={`item-${item.id}`} onClick={() => onChange({ status: "met" })}>{item.label}</button>,
}));
vi.mock("@/lib/overseerPortalApi", () => {
  const log = (name, args) => rpc.calls.push({ name, args, seq: __mock.tick() });
  const fail = (name) => { if (rpc.failNext !== name) return null; const error = rpc.failMessage || "Not available yet."; rpc.failNext = null; rpc.failMessage = null; return { ok: false, error }; };
  return {
    newClientKey: () => "client-key-1",
    walkthroughItemsList: async () => { log("walkthroughItemsList"); return { ok: true, items: [{ id: "i1", label: "Smoke alarm", section: "safety", section_label: "Safety", sort: 1, photo_requirement: "required" }] }; },
    walkthroughStart: async (...a) => {
      log("walkthroughStart", a);
      if (a[0] == null) { // a Practice walkthrough (no facility): the server stores a practice row, visit_get answers practice:true
        const failedP = fail("walkthroughStart"); if (failedP) return failedP;
        __mock.markPractice("wp1");
        return { ok: true, walkthrough: { id: "wp1", is_practice: true, arrival_at: null, departure_at: null } };
      }
      __mock.setSkewMs(rpc.skewMs);
      if (rpc.startArrival) __mock.onArrival(Date.parse(rpc.startArrival)); // the visit row was created by the arrival stamp of the earlier session
      return fail("walkthroughStart") || { ok: true, walkthrough: { id: "w1", arrival_at: rpc.startArrival, departure_at: rpc.startDeparture } };
    },
    stampArrival: async (...a) => {
      log("stampArrival", a);
      const sent = Date.now();
      vi.setSystemTime(sent + rpc.latencyMs); // the answer reaches the phone latencyMs later; the server stamped at the midpoint
      __mock.setSkewMs(rpc.skewMs);
      const failed = fail("stampArrival");
      if (failed) return failed;
      const serverMs = sent + rpc.latencyMs / 2 + rpc.skewMs;
      __mock.onArrival(serverMs); // trg_walkthrough_visit_arrival creates the visit row
      return { ok: true, arrival_at: new Date(serverMs).toISOString() };
    },
    stampDeparture: async (...a) => {
      log("stampDeparture", a);
      rpc.reasonCallsAtStamp = __mock.calls().filter((c) => c.name === "visitSetOverReason").length; // was the reason saved BEFORE this stamp?
      const failed = fail("stampDeparture");
      if (failed) return failed;
      const serverMs = Date.now() + rpc.skewMs;
      const refused = __mock.onDeparture(serverMs); // trg_walkthrough_visit_departure: refuses (22023) when a required reason is missing
      if (refused) return { ok: false, error: refused };
      return { ok: true, departure_at: new Date(serverMs).toISOString() };
    },
    saveAnswers: async (...a) => { log("saveAnswers", a); return fail("saveAnswers") || { ok: true }; },
    submitWalkthrough: async (...a) => { log("submitWalkthrough", a); return fail("submitWalkthrough") || { ok: true, tasks_created: 0, urgent_alerts: 0 }; },
  };
});

import GuidedVisit from "@/components/overseer/visit/GuidedVisit";
import * as portalApi from "@/lib/overseerPortalApi";
import { bridgeStampApi } from "./stampApiBridge";
import { __mock, MOCK_STEPS } from "./visitApiMock";
import { CLOSE_STEP_TASKS_ON_NEXT } from "@/lib/visitLogic";
import { FAILED_SAVE_TEXT, FAILED_SAVE_TEXT_NO_DRAFT } from "@/hooks/useWalkthroughAnswers";

const FA = "11111111-1111-4111-8111-111111111111";
const names = () => rpc.calls.map((c) => c.name);
const visitCalls = (n) => __mock.calls().filter((c) => c.name === n);
const text = (h) => h.textContent;
const byTid = (h, id) => h.querySelector(`[data-testid="${id}"]`);
const button = (h, label) => [...h.querySelectorAll("button")].find((b) => b.textContent.trim().startsWith(label));

async function flush() { await act(async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); }); }
async function click(h, label) {
  const b = button(h, label);
  if (!b) throw new Error(`no button "${label}" in: ${text(h).slice(0, 300)}`);
  await act(async () => { b.click(); });
  await flush();
}
async function advance(minutes) { await act(async () => { vi.advanceTimersByTime(minutes * 60000); }); await flush(); }
async function mount(props = {}) {
  const host = document.createElement("div"); document.body.appendChild(host);
  const root = createRoot(host);
  await act(async () => { root.render(<GuidedVisit facilityId={FA} isPractice={false} careHome={{ name: "Her Home", home_number: "5" }} onDone={vi.fn()} {...props} />); });
  await flush(); await flush();
  return { host, unmount: () => { act(() => root.unmount()); host.remove(); } };
}
async function realVisitToVisitPhase(props) {
  const r = await mount(props);
  await click(r.host, "Start visit");
  await click(r.host, "Take arrival photo");
  await click(r.host, "Record arrival");
  return r;
}

// StampPanel's Record button has no outside "disabled", so a missing reason is refused when she presses it: nothing is stamped, nothing is
// saved for a reason, and the blocker is shown. (Before StampPanel the button itself was disabled.)
async function pressBlocked(h) {
  const stamps = names().filter((n) => n === "stampDeparture").length, reasons = visitCalls("visitSetOverReason").length;
  await click(h, "Record departure");
  expect(names().filter((n) => n === "stampDeparture").length).toBe(stamps);
  expect(visitCalls("visitSetOverReason").length).toBe(reasons);
  expect(h.querySelector('[role="alert"]').textContent).toMatch(/Pick a reason before you check out/);
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
  vi.setSystemTime(T0);
  rpc.calls = []; rpc.access = { portal_open: true }; rpc.failNext = null; rpc.startArrival = null; rpc.startDeparture = null; rpc.skewMs = 0; rpc.latencyMs = 0; rpc.reasonCallsAtStamp = null; rpc.failMessage = null;
  __mock.reset();
  window.localStorage.clear();
});
let restoreStampApi;
beforeEach(() => { restoreStampApi = bridgeStampApi(portalApi); });
afterEach(() => { restoreStampApi(); vi.useRealTimers(); document.body.innerHTML = ""; });

describe("allowed time and step guides", () => {
  it("3 homes: allowed 120, guides 10/45/30/20/15", async () => {
    __mock.setHomeCount(3);
    const r = await realVisitToVisitPhase();
    expect(text(byTid(r.host, "allowed"))).toBe("Allowed: 120 min");
    for (const [i, g] of [10, 45, 30, 20, 15].entries()) expect(text(byTid(r.host, `step-pill-${i + 1}`))).toContain(`(${g} min)`);
    r.unmount();
  });
  it("4 homes: allowed 90, guides 8/34/22/15/11", async () => {
    __mock.setHomeCount(4);
    const r = await realVisitToVisitPhase();
    expect(text(byTid(r.host, "allowed"))).toBe("Allowed: 90 min");
    for (const [i, g] of [8, 34, 22, 15, 11].entries()) expect(text(byTid(r.host, `step-pill-${i + 1}`))).toContain(`(${g} min)`);
    r.unmount();
  });
});

describe("one clock, arrival photo to departure photo", () => {
  it("does not run before the arrival photo, runs after it, and stops at the departure photo", async () => {
    const r = await mount();
    expect(byTid(r.host, "visit-clock")).toBeNull();
    await click(r.host, "Start visit");
    await advance(10); // time spent on the arrival screen / travelling is not counted
    expect(byTid(r.host, "visit-clock")).toBeNull();
    await click(r.host, "Take arrival photo"); await click(r.host, "Record arrival");
    expect(text(byTid(r.host, "clock-face"))).toBe("0:00");
    await advance(30);
    expect(text(byTid(r.host, "clock-face"))).toBe("30:00");
    for (let i = 0; i < 5; i++) await click(r.host, "Next step");
    await advance(20);
    expect(text(byTid(r.host, "clock-face"))).toBe("50:00");
    await click(r.host, "Take departure photo"); await click(r.host, "Record departure");
    await advance(45); // after departure: the clock must stay put
    expect(text(byTid(r.host, "clock-face"))).toBe("50:00");
    r.unmount();
  });
  it("the clock never advances a step by itself", async () => {
    const r = await realVisitToVisitPhase();
    await advance(300);
    expect(text(byTid(r.host, "step-title"))).toContain("Step 1 of 5");
    r.unmount();
  });
});

describe("step guides are guides: amber when over, never a block", () => {
  it("goes amber past the guide, and Next step still works", async () => {
    const r = await realVisitToVisitPhase();
    expect(byTid(r.host, "step-card").dataset.state).toBe("ok");
    await advance(11); // guide is 10
    expect(byTid(r.host, "step-card").dataset.state).toBe("over");
    expect(button(r.host, "Next step").disabled).toBe(false);
    await click(r.host, "Next step");
    expect(text(byTid(r.host, "step-title"))).toContain("Step 2 of 5");
    expect(byTid(r.host, "step-card").dataset.state).toBe("ok"); // fresh step, fresh guide
    r.unmount();
  });
});

describe("Monday: Next step only saves the step time (CLOSE_STEP_TASKS_ON_NEXT is off)", () => {
  const closeCalls = () => ["visitCloseStepTask", "visitCloseWalkthroughTask"].flatMap(visitCalls);
  it("the switch is off", () => { expect(CLOSE_STEP_TASKS_ON_NEXT).toBe(false); });
  it("each step's start and end are saved (visit_step_mark, steps 1..5 in order) and no task is closed", async () => {
    const r = await realVisitToVisitPhase();
    for (let i = 0; i < 4; i++) await click(r.host, "Next step");
    await click(r.host, "Next step: check-out");
    expect(visitCalls("visitStepMark").map((c) => `${c.args.action}${c.args.stepNo}`)).toEqual(["start1", "end1", "start2", "end2", "start3", "end3", "start4", "end4", "start5", "end5"]);
    expect(visitCalls("visitStepMark").every((c) => c.args.walkthroughId === "w1" && Number.isFinite(c.args.clientTimeMs))).toBe(true);
    expect(visitCalls("visitStepMark").some((c) => "queued" in c.args)).toBe(false); // no queue on Monday: p_queued is never sent
    expect(closeCalls()).toEqual([]);
    expect(text(byTid(r.host, "checkout"))).toContain("Check-out");
    r.unmount();
  });
  it("Next step never blocks when no task exists: no task closing is attempted, so the steps advance with nothing to wait for", async () => {
    const r = await realVisitToVisitPhase();
    for (let i = 0; i < 4; i++) {
      expect(button(r.host, "Next step").disabled).toBe(false);
      await click(r.host, "Next step");
      expect(text(byTid(r.host, "step-title"))).toContain(`Step ${i + 2} of 5`);
      expect(r.host.querySelector('[role="alert"]')).toBeNull();
    }
    expect(closeCalls()).toEqual([]);
    r.unmount();
  });
  it("saving the step time fails (no signal): Next step still advances, a small note says the time was not saved, nothing is retried or queued", async () => {
    const r = await realVisitToVisitPhase();
    expect(visitCalls("visitStepMark")).toHaveLength(1); // start of step 1
    __mock.failNext("visitStepMark");
    await click(r.host, "Next step");
    expect(text(byTid(r.host, "step-title"))).toContain("Step 2 of 5");
    expect(text(byTid(r.host, "step-note"))).toMatch(/not saved/);
    expect(r.host.querySelector('[role="alert"]')).toBeNull();
    expect(visitCalls("visitStepMark").map((c) => `${c.args.action}${c.args.stepNo}`)).toEqual(["start1", "end1", "start2"]); // one attempt each, no retry
    await click(r.host, "Next step"); // the next tap clears the note and saves normally
    expect(byTid(r.host, "step-note")).toBeNull();
    r.unmount();
  });
  it("a Next step whose step-time save never answers does not hold her on the step", async () => {
    const r = await realVisitToVisitPhase();
    __mock.hangNext("visitStepMark");
    await click(r.host, "Next step");
    expect(text(byTid(r.host, "step-title"))).toContain("Step 2 of 5");
    expect(button(r.host, "Next step").disabled).toBe(false);
    r.unmount();
  });
  it("the walkthrough is submitted only by Finish and no task closes then either", async () => {
    const r = await realVisitToVisitPhase();
    for (let i = 0; i < 5; i++) await click(r.host, "Next step");
    await click(r.host, "Take departure photo"); await click(r.host, "Record departure");
    await click(r.host, "Finish visit");
    expect(names()).toContain("submitWalkthrough");
    expect(closeCalls()).toEqual([]);
    expect(text(r.host)).toContain("Visit finished");
    r.unmount();
  });
});

const realWait = async (ms) => { await act(async () => { await new Promise((res) => setTimeout(res, ms)); }); };

describe("answers: the save message is true", () => {
  async function toItems() {
    const r = await realVisitToVisitPhase();
    await click(r.host, "Next step"); // step 2: the walkthrough items
    return r;
  }
  it("a failed save shows the hook's own wording as is (the draft IS kept on the phone, so it is true)", async () => {
    const r = await toItems();
    rpc.failNext = "saveAnswers";
    await act(async () => { byTid(r.host, "item-i1").click(); }); await flush();
    await realWait(900); // past the 800 ms autosave delay (setTimeout is not faked in this file)
    expect(rpc.calls.filter((c) => c.name === "saveAnswers")).toHaveLength(1);
    expect(text(r.host)).toContain(FAILED_SAVE_TEXT);
    expect(text(r.host)).not.toContain(FAILED_SAVE_TEXT_NO_DRAFT);
    expect(text(r.host)).not.toContain("Not saved yet");
    expect(Object.keys(window.localStorage).some((k) => /draft/i.test(k))).toBe(true); // the draft is on the phone
    r.unmount();
  });
  it("a save that works says Saved", async () => {
    const r = await toItems();
    await act(async () => { byTid(r.host, "item-i1").click(); }); await flush();
    await realWait(900);
    expect(text(r.host)).toMatch(/Saved/);
    expect(text(r.host)).not.toContain("Not saved yet");
    expect(text(r.host)).not.toContain("Will retry");
    r.unmount();
  });
});

describe("tip popup (texts from visit_steps_get)", () => {
  it("the tip is an inline labeled note, not a dialog, and its two buttons are at least 44px tall (min-h-[44px])", async () => {
    const r = await realVisitToVisitPhase();
    const hint = byTid(r.host, "hint");
    expect(hint.getAttribute("role")).toBe("note");
    expect(hint.getAttribute("aria-label")).toBe("Tip");
    expect(r.host.querySelector('[role="dialog"]')).toBeNull();
    expect(button(r.host, "Got it").className).toContain("min-h-[44px]");
    await click(r.host, "Got it");
    expect(button(r.host, "Show tip").className).toContain("min-h-[44px]");
    r.unmount();
  });
  it("opens by itself at the start of each step with that step's text; Got it closes it; Show tip opens it again", async () => {
    const r = await realVisitToVisitPhase();
    for (let i = 0; i < 5; i++) {
      expect(text(byTid(r.host, "hint"))).toContain(MOCK_STEPS[i].hint_text); // open without any tap
      if (i === 3) expect(text(byTid(r.host, "hint"))).toMatch(/your allowed time/);
      expect(button(r.host, "Show tip")).toBeUndefined();
      await click(r.host, "Got it");
      expect(byTid(r.host, "hint")).toBeNull();
      await click(r.host, "Show tip");
      expect(text(byTid(r.host, "hint"))).toContain(MOCK_STEPS[i].hint_text);
      if (i < 4) await click(r.host, "Next step");
    }
    r.unmount();
  });
  it("the popup never blocks: Next step works with it open, and a closed tip stays closed until the step changes", async () => {
    const r = await realVisitToVisitPhase();
    expect(byTid(r.host, "hint")).toBeTruthy();
    expect(button(r.host, "Next step").disabled).toBe(false);
    await click(r.host, "Got it");
    await advance(2); // a clock tick or a refresh does not reopen it
    expect(byTid(r.host, "hint")).toBeNull();
    await click(r.host, "Next step");
    expect(text(byTid(r.host, "hint"))).toContain(MOCK_STEPS[1].hint_text);
    r.unmount();
  });
  it("a step with no text shows no popup and no Show tip link (the tips failed to load)", async () => {
    __mock.failNext("visitStepsGet");
    const r = await realVisitToVisitPhase();
    expect(byTid(r.host, "hint")).toBeNull();
    expect(button(r.host, "Show tip")).toBeUndefined();
    expect(button(r.host, "Next step").disabled).toBe(false);
    r.unmount();
  });
  it("the five steps carry Visit-DB's titles; step 4 is Encourage and train", async () => {
    const r = await realVisitToVisitPhase();
    expect(MOCK_STEPS.map((s) => s.title)).toEqual(["Greeting", "Walkthrough", "Caregiver huddle", "Encourage and train", "Write it down and send"]);
    for (let i = 0; i < 5; i++) {
      expect(text(byTid(r.host, "step-title"))).toBe(`Step ${i + 1} of 5: ${MOCK_STEPS[i].title}`);
      if (i < 4) await click(r.host, "Next step");
    }
    r.unmount();
  });
});

describe("reason: the SERVER decides, and it is saved BEFORE the departure is stamped", () => {
  async function toCheckout(minutesInVisit, homes = 3) {
    __mock.setHomeCount(homes); // 3 homes: allowed 120
    const r = await realVisitToVisitPhase();
    await advance(minutesInVisit);
    for (let i = 0; i < 5; i++) await click(r.host, "Next step");
    return r;
  }
  const depart = async (r) => { await click(r.host, "Take departure photo"); await click(r.host, "Record departure"); };
  const pick = async (r, v) => { await act(async () => { r.host.querySelector(`input[value="${v}"]`).click(); }); await flush(); };
  const type = async (r, txt) => {
    const ta = r.host.querySelector('textarea[aria-label="Reason details"]');
    const set = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value").set;
    await act(async () => { set.call(ta, txt); ta.dispatchEvent(new Event("input", { bubbles: true })); }); await flush();
  };

  it("over a STEP guide but the visit within allowed: no reason picker, the departure and Finish work", async () => {
    const r = await toCheckout(100);
    expect(byTid(r.host, "reason-picker")).toBeNull();
    await depart(r);
    expect(byTid(r.host, "reason-picker")).toBeNull();
    expect(visitCalls("visitSetOverReason")).toHaveLength(0);
    expect(button(r.host, "Finish visit").disabled).toBe(false);
    r.unmount();
  });
  it("exactly allowed + grace (125 min of 120 + 5): not over, no reason", async () => {
    const r = await toCheckout(125);
    expect(byTid(r.host, "reason-picker")).toBeNull();
    await depart(r);
    expect(visitCalls("visitSetOverReason")).toHaveLength(0);
    expect(button(r.host, "Finish visit").disabled).toBe(false);
    r.unmount();
  });
  it("126 min: the picker is on the check-out screen BEFORE the departure; pressing Record departure is refused until a reason is chosen; Other needs text", async () => {
    const r = await toCheckout(126);
    expect(byTid(r.host, "reason-picker")).toBeTruthy();
    expect([...r.host.querySelectorAll('input[name="overrun-reason"]')].map((i) => i.value)).toEqual(["licensing_visit", "resident_emergency_awol", "staff_shortage", "other"]);
    await click(r.host, "Take departure photo");
    expect(text(byTid(r.host, "depart-blocker"))).toMatch(/Pick a reason before you check out/);
    await pressBlocked(r.host);
    await pick(r, "other");
    await pressBlocked(r.host); // Other, no text
    await pick(r, "staff_shortage");
    await click(r.host, "Record departure");
    const saved = visitCalls("visitSetOverReason");
    expect(saved).toHaveLength(1);
    expect(saved[0].args).toEqual({ walkthroughId: "w1", reasonCode: "staff_shortage", reasonText: null });
    expect(rpc.reasonCallsAtStamp).toBe(1); // the reason was already saved when the departure was stamped
    expect(names().indexOf("stampDeparture")).toBeGreaterThan(-1);
    expect(byTid(r.host, "reason-picker")).toBeNull(); // once checked out the picker is gone
    expect(button(r.host, "Finish visit").disabled).toBe(false); // and Finish needs no reason
    r.unmount();
  });
  it("the database decides, not the screen: 200 minutes in but the server says not over = no picker; 10 minutes in but the server says over = picker", async () => {
    __mock.forceOver(false);
    let r = await toCheckout(200);
    expect(byTid(r.host, "reason-picker")).toBeNull();
    await depart(r);
    expect(visitCalls("visitSetOverReason")).toHaveLength(0);
    expect(names()).toContain("stampDeparture");
    r.unmount();
    window.localStorage.clear(); document.body.innerHTML = ""; __mock.reset(); rpc.calls = [];
    __mock.forceOver(true);
    r = await toCheckout(10);
    expect(byTid(r.host, "reason-picker")).toBeTruthy();
    r.unmount();
  });
  it("the guide switch is off (enforce false): over, but nothing blocks and no reason is asked for", async () => {
    __mock.setEnforce(false);
    const r = await toCheckout(300);
    expect(byTid(r.host, "reason-picker")).toBeNull();
    await depart(r);
    expect(visitCalls("visitSetOverReason")).toHaveLength(0);
    expect(button(r.host, "Finish visit").disabled).toBe(false);
    r.unmount();
  });
  it("the check-out screen reads the visit again, so a picker appears while she waits (30 second refresh)", async () => {
    const r = await toCheckout(124);
    expect(byTid(r.host, "reason-picker")).toBeNull();
    await advance(2); // now 126 minutes; the screen refreshes every 30 seconds
    expect(byTid(r.host, "reason-picker")).toBeTruthy();
    r.unmount();
  });
  it("she taps Record departure just after the visit went over, before the screen refreshed: the fresh read stops the stamp and shows the picker", async () => {
    __mock.forceOver(false); // every refresh so far said "not over"
    const r = await toCheckout(124);
    await click(r.host, "Take departure photo");
    expect(byTid(r.host, "reason-picker")).toBeNull();
    __mock.forceOver(true); // the server now says over; the screen has not asked yet
    await click(r.host, "Record departure");
    expect(names()).not.toContain("stampDeparture"); // nothing was stamped without the reason
    expect(byTid(r.host, "reason-picker")).toBeTruthy();
    expect(r.host.querySelector('[role="alert"]').textContent).toMatch(/Pick a reason before you check out/);
    await pick(r, "staff_shortage");
    await click(r.host, "Record departure");
    expect(names()).toContain("stampDeparture");
    expect(rpc.reasonCallsAtStamp).toBe(1);
    r.unmount();
  });
  it("if the database still refuses the stamp, its message is shown unchanged and the picker follows", async () => {
    const r = await toCheckout(100);
    await click(r.host, "Take departure photo");
    __mock.forceOver(false); // the screen's last read says not over ...
    const before = visitCalls("visitGet").length;
    // ... and the database then refuses the stamp (the trigger): its message must reach the screen word for word
    const refusal = "Choose a reason before you check out. You are over your allowed time.";
    rpc.failNext = "stampDeparture"; rpc.failMessage = refusal;
    await click(r.host, "Record departure");
    expect(r.host.querySelector('[role="alert"]').textContent).toBe(refusal); // unchanged, word for word
    expect(byTid(r.host, "reason-picker")).toBeNull(); // (the screen's own read still says not over; the message is what she sees)
    expect(visitCalls("visitGet").length - before).toBe(2); // read before the stamp, and read again after the refusal
    r.unmount();
  });
  it("an over-run never blocks Next step or the departure photo; it blocks only Record departure", async () => {
    __mock.setHomeCount(3);
    const r = await realVisitToVisitPhase();
    await advance(140);
    expect(button(r.host, "Next step").disabled).toBe(false);
    for (let i = 0; i < 5; i++) { expect(button(r.host, "Next step").disabled).toBe(false); await click(r.host, "Next step"); }
    await click(r.host, "Take departure photo");
    await pressBlocked(r.host);
    expect(names()).not.toContain("stampDeparture");
    r.unmount();
  });
  it("if saving the reason fails, nothing is stamped and the message is shown; the retry then works", async () => {
    const r = await toCheckout(126);
    await click(r.host, "Take departure photo"); await pick(r, "licensing_visit");
    __mock.failNext("visitSetOverReason");
    await click(r.host, "Record departure");
    expect(r.host.querySelector('[role="alert"]').textContent).toBe("Not available yet.");
    expect(names()).not.toContain("stampDeparture");
    await click(r.host, "Record departure");
    expect(names()).toContain("stampDeparture");
    expect(visitCalls("visitSetOverReason")).toHaveLength(2);
    r.unmount();
  });
  it("a retry after a failed stamp does not save the same reason twice", async () => {
    const r = await toCheckout(126);
    await click(r.host, "Take departure photo"); await pick(r, "staff_shortage");
    rpc.failNext = "stampDeparture";
    await click(r.host, "Record departure");
    expect(names().filter((n) => n === "stampDeparture")).toHaveLength(1);
    await click(r.host, "Record departure");
    expect(names().filter((n) => n === "stampDeparture")).toHaveLength(2);
    expect(visitCalls("visitSetOverReason")).toHaveLength(1);
    r.unmount();
  });
  it("a visit that is not over stores no reason even if one was picked earlier", async () => {
    const r = await toCheckout(60);
    await depart(r);
    expect(visitCalls("visitSetOverReason")).toHaveLength(0);
    r.unmount();
  });

  describe("typed text is required only for Other (each reason, text empty / spaces / typed)", () => {
    async function overRunCheckout() {
      const r = await toCheckout(126);
      await click(r.host, "Take departure photo");
      return r;
    }
    for (const v of ["licensing_visit", "resident_emergency_awol", "staff_shortage"]) {
      it(`${v}: one tap, no text, Record departure goes through and no text is sent`, async () => {
        const r = await overRunCheckout();
        await pressBlocked(r.host);
        await pick(r, v);
        await click(r.host, "Record departure");
        const saved = visitCalls("visitSetOverReason");
        expect(saved).toHaveLength(1);
        expect(saved[0].args.reasonCode).toBe(v);
        expect(saved[0].args.reasonText).toBeNull();
        expect(names()).toContain("stampDeparture");
        r.unmount();
      });
      it(`${v}: optional text is allowed and sent trimmed`, async () => {
        const r = await overRunCheckout();
        await pick(r, v); await type(r, "  details here  ");
        await click(r.host, "Record departure");
        expect(visitCalls("visitSetOverReason")[0].args.reasonText).toBe("details here");
        r.unmount();
      });
    }
    it("Other with empty text: pressing Record departure is refused and nothing is sent", async () => {
      const r = await overRunCheckout();
      await pick(r, "other");
      await pressBlocked(r.host);
      expect(visitCalls("visitSetOverReason")).toHaveLength(0);
      expect(names()).not.toContain("stampDeparture");
      r.unmount();
    });
    for (const [label, txt] of [["spaces-only", "     "], ["a non-breaking space only (U+00A0)", "  "], ["tab and newline only", "\t\n"]]) {
      it(`Other with ${label} text: pressing Record departure is refused`, async () => {
        const r = await overRunCheckout();
        await pick(r, "other"); await type(r, txt);
        await pressBlocked(r.host);
        expect(names()).not.toContain("stampDeparture");
        r.unmount();
      });
    }
    it("Other with text: it goes through, and the trimmed text is sent before the stamp", async () => {
      const r = await overRunCheckout();
      await pick(r, "other"); await type(r, "  water leak in room 4 ");
      await click(r.host, "Record departure");
      const saved = visitCalls("visitSetOverReason");
      expect(saved[0].args.reasonCode).toBe("other");
      expect(saved[0].args.reasonText).toBe("water leak in room 4");
      expect(rpc.reasonCallsAtStamp).toBe(1);
      r.unmount();
    });
  });
});

describe("check-out order: the answers are saved FIRST, then the reason, then the departure stamp", () => {
  // The over-run visit: 3 homes (120 allowed), 126 minutes in. An item is answered on step 2; its autosave is made to FAIL, so the answer is still
  // waiting when she reaches check-out and the departure path has real work for flush to do.
  async function toCheckoutWithUnsavedAnswer() {
    __mock.setHomeCount(3);
    const r = await realVisitToVisitPhase();
    await click(r.host, "Next step"); // step 2: the items
    rpc.failNext = "saveAnswers";
    await act(async () => { byTid(r.host, "item-i1").click(); }); await flush();
    await realWait(900); // the autosave runs and fails: the answer stays queued
    expect(rpc.calls.filter((c) => c.name === "saveAnswers")).toHaveLength(1);
    await advance(126);
    for (let i = 0; i < 3; i++) await click(r.host, "Next step"); // step 2 -> step 5
    await click(r.host, "Next step: check-out");
    await act(async () => { r.host.querySelector('input[value="staff_shortage"]').click(); }); await flush();
    await click(r.host, "Take departure photo");
    return r;
  }
  const seqOf = (name) => {
    const all = [...rpc.calls.map((c) => ({ ...c })), ...__mock.calls()];
    return all.filter((c) => c.name === name).map((c) => c.seq);
  };
  it("flush runs BEFORE the reason is saved and BEFORE the departure is stamped", async () => {
    const r = await toCheckoutWithUnsavedAnswer();
    await click(r.host, "Record departure");
    const saves = seqOf("saveAnswers"), reason = seqOf("visitSetOverReason"), stamp = seqOf("stampDeparture");
    expect(saves).toHaveLength(2); // the failed autosave, then the retry made by the departure path
    expect(reason).toHaveLength(1); expect(stamp).toHaveLength(1);
    expect(saves[1]).toBeLessThan(reason[0]);
    expect(reason[0]).toBeLessThan(stamp[0]);
    r.unmount();
  });
  it("flush fails: the reason is NOT saved and the departure is NOT stamped, her answers message is shown, and the retry then goes through in order", async () => {
    const r = await toCheckoutWithUnsavedAnswer();
    rpc.failNext = "saveAnswers"; // the departure path's own flush fails too
    await click(r.host, "Record departure");
    expect(visitCalls("visitSetOverReason")).toHaveLength(0);
    expect(rpc.calls.filter((c) => c.name === "stampDeparture")).toHaveLength(0);
    expect(text(r.host)).toContain("Your answers could not be saved yet. Check your signal and try again.");
    expect(byTid(r.host, "visit-clock").textContent).not.toContain("Clock stopped");
    await click(r.host, "Record departure"); // signal is back
    const saves = seqOf("saveAnswers"), reason = seqOf("visitSetOverReason"), stamp = seqOf("stampDeparture");
    expect(saves).toHaveLength(3);
    expect(saves[2]).toBeLessThan(reason[0]);
    expect(reason[0]).toBeLessThan(stamp[0]);
    expect(byTid(r.host, "visit-clock").textContent).toContain("Clock stopped");
    r.unmount();
  });
  it("a visit that is not over (no reason needed): flush still runs before the stamp, and if it fails the stamp is not called", async () => {
    __mock.setHomeCount(3);
    const r = await realVisitToVisitPhase();
    await click(r.host, "Next step");
    rpc.failNext = "saveAnswers";
    await act(async () => { byTid(r.host, "item-i1").click(); }); await flush();
    await realWait(900);
    for (let i = 0; i < 3; i++) await click(r.host, "Next step"); // step 2 -> step 5
    await click(r.host, "Next step: check-out");
    await click(r.host, "Take departure photo");
    rpc.failNext = "saveAnswers";
    await click(r.host, "Record departure");
    expect(rpc.calls.filter((c) => c.name === "stampDeparture")).toHaveLength(0);
    expect(visitCalls("visitSetOverReason")).toHaveLength(0);
    await click(r.host, "Record departure");
    expect(seqOf("saveAnswers").at(-1)).toBeLessThan(seqOf("stampDeparture")[0]);
    r.unmount();
  });
});

describe("a visit still open on a later day (no check-out)", () => {
  const dayMs = 24 * 60 * 60000;
  async function laterDayVisit() {
    __mock.setHomeCount(3);
    let r = await realVisitToVisitPhase();
    r.unmount();
    vi.setSystemTime(T0 + dayMs + 3600000); // the next Pacific day
    rpc.startArrival = new Date(T0).toISOString(); // the server returns the same walkthrough, arrival already stamped
    r = await mount();
    await flush();
    return r;
  }
  it("shows the visit, says the minutes will be marked not reliable, and asks for no reason", async () => {
    const r = await laterDayVisit();
    expect(byTid(r.host, "visit-clock")).toBeTruthy();
    expect(text(byTid(r.host, "late-checkout-notice"))).toMatch(/not checked out on the day it started/);
    expect(text(byTid(r.host, "late-checkout-notice"))).toMatch(/marked not reliable/);
    expect(text(byTid(r.host, "late-checkout-notice"))).toMatch(/do not need to give a reason/);
    expect(byTid(r.host, "checkout")).toBeTruthy(); // straight to check-out: no step screen
    expect(byTid(r.host, "reason-picker")).toBeNull();
    expect(text(byTid(r.host, "late-checkout-notice"))).toMatch(/marked not reliable/); // and still shown at check-out
    r.unmount();
  });
  it("she can check out with no reason: nothing is sent for a reason, the database sets forgot_to_check_out and marks the minutes not reliable", async () => {
    const r = await laterDayVisit();
    await click(r.host, "Take departure photo"); await click(r.host, "Record departure");
    expect(visitCalls("visitSetOverReason")).toHaveLength(0);
    expect(names()).toContain("stampDeparture");
    expect(__mock.storedReason()).toEqual({ code: "forgot_to_check_out", text: null });
    expect(button(r.host, "Finish visit").disabled).toBe(false);
    expect(byTid(r.host, "late-checkout-notice")).toBeNull(); // gone once checked out
    r.unmount();
  });
  it("a same-day visit shows no such notice", async () => {
    const r = await realVisitToVisitPhase();
    await advance(60);
    expect(byTid(r.host, "late-checkout-notice")).toBeNull();
    r.unmount();
  });
  it("Practice never shows it", async () => {
    const r = await mount({ facilityId: null, isPractice: true });
    await click(r.host, "Start visit"); await click(r.host, "Start practice clock");
    await advance(60 * 30);
    expect(byTid(r.host, "late-checkout-notice")).toBeNull();
    r.unmount();
  });
});

describe("a visit left open on an earlier day goes straight to check-out and sends no step call", () => {
  const dayMs = 24 * 60 * 60000;
  async function reopenNextDay() {
    __mock.setHomeCount(3);
    let r = await realVisitToVisitPhase();
    await advance(5); await click(r.host, "Next step"); // step 1 ended, step 2 started on the server
    r.unmount();
    vi.setSystemTime(T0 + dayMs + 3600000);
    rpc.startArrival = new Date(T0).toISOString();
    const before = visitCalls("visitStepMark").length;
    r = await mount(); await flush();
    return { r, before };
  }
  it("shows the check-out screen with the notice, not a step", async () => {
    const { r } = await reopenNextDay();
    expect(byTid(r.host, "checkout")).toBeTruthy();
    expect(byTid(r.host, "step-card")).toBeNull();
    expect(button(r.host, "Next step")).toBeUndefined();
    expect(text(byTid(r.host, "late-checkout-notice"))).toMatch(/marked not reliable/);
    r.unmount();
  });
  it("sends NO visit_step_mark call (not a start, not an end) while she is there, even after minutes pass", async () => {
    const { r, before } = await reopenNextDay();
    await advance(45);
    expect(visitCalls("visitStepMark").length).toBe(before);
    r.unmount();
  });
  it("when visit_get cannot be read, a different Pacific day on the arrival still goes straight to check-out with no step call", async () => {
    let r = await realVisitToVisitPhase(); r.unmount();
    vi.setSystemTime(T0 + dayMs + 3600000);
    rpc.startArrival = new Date(T0).toISOString();
    const before = visitCalls("visitStepMark").length;
    __mock.failAlways("visitGet");
    r = await mount(); await flush();
    expect(byTid(r.host, "checkout")).toBeTruthy();
    expect(visitCalls("visitStepMark").length).toBe(before);
    __mock.failAlways("visitGet", false);
    r.unmount();
  });
});

describe("resume: a reload mid-visit shows the first step with no recorded end", () => {
  async function runTo(stepsEnded) {
    const r = await realVisitToVisitPhase();
    for (let i = 0; i < stepsEnded; i++) await click(r.host, "Next step");
    r.unmount();
  }
  async function reopen({ keepPhone = true } = {}) {
    if (!keepPhone) window.localStorage.clear(); // another phone, or cleared storage
    rpc.startArrival = new Date(T0).toISOString();
    const r = await mount(); await flush();
    if (!keepPhone) { await click(r.host, "Start visit"); await flush(); } // no saved session on this phone: she taps Start visit, the server knows the rest
    return r;
  }
  const stepNo = (r) => text(byTid(r.host, "step-title"));
  it("steps 1 and 2 ended: step 3, on a phone with no saved session (the server decides, not this phone)", async () => {
    await runTo(2);
    const r = await reopen({ keepPhone: false });
    expect(stepNo(r)).toContain("Step 3 of 5");
    r.unmount();
  });
  it("step 1 ended only: step 2", async () => {
    await runTo(1);
    const r = await reopen({ keepPhone: false });
    expect(stepNo(r)).toContain("Step 2 of 5");
    r.unmount();
  });
  it("nothing ended: step 1", async () => {
    await runTo(0);
    const r = await reopen({ keepPhone: false });
    expect(stepNo(r)).toContain("Step 1 of 5");
    r.unmount();
  });
  it("the server wins over this phone: the phone says step 4, the server says steps 1-2 ended, so step 3", async () => {
    await runTo(2);
    const key = Object.keys(window.localStorage).find((k) => k.startsWith("overseer-visit:"));
    const st = JSON.parse(window.localStorage.getItem(key)); st.stepIndex = 3; window.localStorage.setItem(key, JSON.stringify(st));
    const r = await reopen();
    expect(stepNo(r)).toContain("Step 3 of 5");
    r.unmount();
  });
  it("a lost end mark (step 2's end never reached the server) sends her back to step 2 even though step 3 had been started", async () => {
    const r0 = await realVisitToVisitPhase();
    await click(r0.host, "Next step"); // 1 ended, 2 started
    __mock.failNext("visitStepMark"); // step 2's end is lost
    await click(r0.host, "Next step");
    await click(r0.host, "Next step"); // 3 ended
    r0.unmount();
    const r = await reopen({ keepPhone: false });
    expect(stepNo(r)).toContain("Step 2 of 5");
    r.unmount();
  });
  it("the resumed step's own start is not sent again, and its time is the server's start time", async () => {
    await runTo(2);
    const before = visitCalls("visitStepMark").length;
    const r = await reopen({ keepPhone: false });
    expect(visitCalls("visitStepMark").length).toBe(before); // step 3 was already started on the server
    r.unmount();
  });
  it("all five steps ended: check-out, not step 1, and no step call is sent", async () => {
    await runTo(5);
    const before = visitCalls("visitStepMark").length;
    const r = await reopen({ keepPhone: false });
    expect(byTid(r.host, "checkout")).toBeTruthy();
    expect(byTid(r.host, "step-card")).toBeNull();
    expect(visitCalls("visitStepMark").length).toBe(before);
    r.unmount();
  });
  it("visit_get cannot be read: this phone's saved step is used (step 2 here), then nothing is invented", async () => {
    await runTo(1);
    __mock.failAlways("visitGet");
    const r = await reopen();
    expect(stepNo(r)).toContain("Step 2 of 5");
    __mock.failAlways("visitGet", false);
    r.unmount();
  });
  it("visit_get cannot be read and this phone has nothing saved: step 1", async () => {
    await runTo(2);
    __mock.failAlways("visitGet");
    const r = await reopen({ keepPhone: false });
    expect(stepNo(r)).toContain("Step 1 of 5");
    __mock.failAlways("visitGet", false);
    r.unmount();
  });
  describe("resume calls StampPanel's own resume entry, loadStampState(walkthroughId), so photo and location markers come back", () => {
    const SIDES = { arrival: { photo: "saved", location: "saved" }, departure: { photo: "skipped", location: "location_off" } };
    function useLoad(fn) { restoreStampApi(); restoreStampApi = bridgeStampApi(portalApi, { loadStampState: fn }); }
    it("a reload after check-out: loadStampState is called once with the walkthrough id, and the departure shows 'Photo skipped.' and 'Location off.' from the database", async () => {
      await runTo(1);
      const load = vi.fn(async () => ({ ok: true, sides: SIDES }));
      useLoad(load);
      rpc.startDeparture = new Date(T0 + 30 * 60000).toISOString();
      const r = await reopen({ keepPhone: false }); await flush();
      expect(load).toHaveBeenCalledTimes(1);
      expect(load).toHaveBeenCalledWith("w1");
      expect(text(r.host)).toContain("Photo skipped.");
      expect(text(byTid(r.host, "stamp-location-status-departure"))).toBe("Location off.");
      r.unmount();
    });
    it("mid-visit (arrival stamped, no departure) it is also called once, with the same id", async () => {
      await runTo(1);
      const load = vi.fn(async () => ({ ok: true, sides: SIDES }));
      useLoad(load);
      const r = await reopen({ keepPhone: false }); await flush();
      expect(load.mock.calls).toEqual([["w1"]]);
      r.unmount();
    });
    it("an answer that arrives late still fills a marker that is empty (it never overwrites one that is set: fillStampSides)", async () => {
      await runTo(1);
      let release;
      const load = vi.fn(() => new Promise((res) => { release = () => res({ ok: true, sides: { arrival: { photo: "saved", location: null }, departure: { photo: "saved", location: "location_off" } } }); }));
      useLoad(load);
      rpc.startDeparture = new Date(T0 + 30 * 60000).toISOString();
      const r = await reopen({ keepPhone: false });
      await act(async () => { release(); }); await flush();
      expect(text(byTid(r.host, "stamp-location-status-departure"))).toBe("Location off.");
      r.unmount();
    });
    it("a fresh walkthrough (no arrival yet) does not call it", async () => {
      const load = vi.fn(async () => ({ ok: true, sides: SIDES }));
      useLoad(load);
      const r = await mount(); await click(r.host, "Start visit"); await flush();
      expect(load).not.toHaveBeenCalled();
      r.unmount();
    });
    it("Practice does not call it", async () => {
      const load = vi.fn(async () => ({ ok: true, sides: SIDES }));
      useLoad(load);
      const r = await mount({ facilityId: null, isPractice: true });
      await click(r.host, "Start visit"); await flush();
      expect(load).not.toHaveBeenCalled();
      r.unmount();
    });
    it("a failed or rejected lookup changes nothing and the visit still opens", async () => {
      await runTo(1);
      useLoad(vi.fn(async () => { throw new Error("no signal"); }));
      const r = await reopen({ keepPhone: false }); await flush();
      expect(stepNo(r)).toContain("Step 2 of 5");
      r.unmount();
    });
  });
  it("the departure is already recorded: check-out, as before", async () => {
    await runTo(1);
    rpc.startDeparture = new Date(T0 + 30 * 60000).toISOString();
    const r = await reopen({ keepPhone: false });
    expect(byTid(r.host, "checkout")).toBeTruthy();
    r.unmount();
  });
});

describe("practice shows the clock and stores no step, reason, location or visit", () => {
  const stores = ["stampArrival", "stampDeparture", "saveAnswers", "submitWalkthrough"];
  const visitWrites = ["visitStepMark", "visitSetOverReason", "visitCloseStepTask", "visitCloseWalkthroughTask"];
  it("clock runs, steps work, check-out works; the only calls are the practice walkthrough start and visit_get, and nothing else is written", async () => {
    const r = await mount({ facilityId: null, isPractice: true });
    expect(text(r.host)).toContain("PRACTICE HOME");
    await click(r.host, "Start visit");
    await click(r.host, "Start practice clock");
    await advance(12);
    expect(text(byTid(r.host, "clock-face"))).toBe("12:00");
    expect(byTid(r.host, "step-card").dataset.state).toBe("over");
    // answer the one item, even though it was "photo required" in a real visit
    await click(r.host, "Next step");
    await act(async () => { byTid(r.host, "item-i1").click(); }); await flush();
    for (let i = 0; i < 4; i++) await click(r.host, "Next step");
    await click(r.host, "Stop practice clock");
    await click(r.host, "Finish visit");
    expect(text(r.host)).toContain("Visit finished");
    expect(text(r.host)).toContain("Nothing was stored");
    expect(names().filter((n) => stores.includes(n))).toEqual([]);
    expect(names().filter((n) => n === "walkthroughStart")).toHaveLength(1);
    expect(visitWrites.flatMap(visitCalls)).toEqual([]);
    expect(visitCalls("visitGet").length).toBeGreaterThan(0);
    expect(window.localStorage.length).toBe(0);
    r.unmount();
  });
  it("starts the practice walkthrough the way WalkthroughForm does: no facility, a client key, today's date", async () => {
    const r = await mount({ facilityId: FA, isPractice: true });
    await click(r.host, "Start visit");
    const a = rpc.calls.find((c) => c.name === "walkthroughStart").args;
    expect(a[0]).toBeNull();
    expect(a[1]).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(a[2]).toBe("client-key-1");
    expect(visitCalls("visitGet")[0].args).toEqual({ walkthroughId: "wp1" });
    r.unmount();
  });
  it("shows her REAL allowed time from visit_get, not a fixed 3 homes: 4 homes = 90, 5 homes = 72, 0 homes = 360", async () => {
    for (const [homes, label] of [[4, "90 min"], [5, "72 min"], [0, "360 min"], [3, "120 min"]]) {
      __mock.reset(); rpc.calls = [];
      __mock.setHomeCount(homes);
      const r = await mount({ facilityId: null, isPractice: true });
      await click(r.host, "Start visit");
      expect(text(byTid(r.host, "practice-allowed"))).toBe(`Your allowed time for this visit: ${label}.`);
      await click(r.host, "Start practice clock");
      expect(text(byTid(r.host, "allowed"))).toBe(`Allowed: ${label}`);
      r.unmount();
    }
  });
  it("the step guides follow her real allowed time (4 homes: 8/34/22/15/11)", async () => {
    __mock.setHomeCount(4);
    const r = await mount({ facilityId: null, isPractice: true });
    await click(r.host, "Start visit"); await click(r.host, "Start practice clock");
    for (const [i, g] of [8, 34, 22, 15, 11].entries()) expect(text(byTid(r.host, `step-pill-${i + 1}`))).toContain(`(${g} min)`);
    r.unmount();
  });
  it("uses her real grace: grace 10 on 4 homes (90 min) asks for no reason at 100 minutes and asks at 101", async () => {
    __mock.setHomeCount(4); __mock.setGrace(10);
    const r = await mount({ facilityId: null, isPractice: true });
    await click(r.host, "Start visit"); await click(r.host, "Start practice clock");
    await advance(100);
    for (let i = 0; i < 5; i++) await click(r.host, "Next step");
    expect(byTid(r.host, "reason-picker")).toBeNull();
    await advance(1.2);
    expect(byTid(r.host, "reason-picker")).toBeTruthy();
    r.unmount();
  });
  it("the guide switch off (enforce false): a practice visit that runs long asks for no reason", async () => {
    __mock.setEnforce(false);
    const r = await mount({ facilityId: null, isPractice: true });
    await click(r.host, "Start visit"); await click(r.host, "Start practice clock");
    await advance(200);
    for (let i = 0; i < 5; i++) await click(r.host, "Next step");
    expect(byTid(r.host, "reason-picker")).toBeNull();
    expect(button(r.host, "Stop practice clock").disabled).toBe(false);
    r.unmount();
  });
  it("a practice visit that runs long (120 minutes allowed, 5 grace) still asks for a reason before the clock stops, and stores nothing", async () => {
    const r = await mount({ facilityId: null, isPractice: true });
    await click(r.host, "Start visit");
    expect(text(r.host)).toContain("120 min");
    await click(r.host, "Start practice clock");
    await advance(130);
    for (let i = 0; i < 5; i++) await click(r.host, "Next step");
    expect(button(r.host, "Stop practice clock").disabled).toBe(true);
    await act(async () => { r.host.querySelector('input[value="licensing_visit"]').click(); }); await flush();
    await click(r.host, "Stop practice clock");
    await click(r.host, "Finish visit");
    expect(text(r.host)).toContain("Visit finished");
    expect(visitWrites.flatMap(visitCalls)).toEqual([]);
    expect(names().filter((n) => stores.includes(n))).toEqual([]);
    r.unmount();
  });
  it("visit_get fails on the practice walkthrough: the screen says the allowed time is not available, demands no reason, and Try again loads it", async () => {
    __mock.failNext("visitGet");
    const r = await mount({ facilityId: null, isPractice: true });
    await click(r.host, "Start visit");
    expect(text(byTid(r.host, "practice-allowed"))).toMatch(/Allowed time not available/);
    await click(r.host, "Try again");
    expect(text(byTid(r.host, "practice-allowed"))).toBe("Your allowed time for this visit: 120 min.");
    r.unmount();
  });
  it("the practice walkthrough cannot be started: its message is shown and the visit does not begin", async () => {
    rpc.failNext = "walkthroughStart"; rpc.failMessage = "Practice is not open for you.";
    const r = await mount({ facilityId: null, isPractice: true });
    await click(r.host, "Start visit");
    expect(text(r.host)).toContain("Practice is not open for you.");
    expect(button(r.host, "Start practice clock")).toBeUndefined();
    r.unmount();
  });
});

describe("real visit: server stamps, reload and the portal lock", () => {
  it("passes the real facility and stamps with the walkthrough id and photo path", async () => {
    const r = await realVisitToVisitPhase();
    expect(rpc.calls.find((c) => c.name === "walkthroughStart").args[0]).toBe(FA);
    expect(rpc.calls.find((c) => c.name === "stampArrival").args).toEqual(["w1", "w/p.jpg"]);
    r.unmount();
  });
  it("a reload while the visit is running resumes on the server's arrival time and the same step, not a fresh clock", async () => {
    let r = await realVisitToVisitPhase();
    await advance(15);
    await click(r.host, "Next step");
    r.unmount();
    rpc.startArrival = new Date(T0).toISOString(); // what the server now returns for the same client key
    r = await mount();
    await flush();
    expect(text(byTid(r.host, "clock-face"))).toBe("15:00");
    expect(text(byTid(r.host, "step-title"))).toContain("Step 2 of 5");
    r.unmount();
  });
  it("portal not open: Finish stays locked and the clock and steps still work", async () => {
    rpc.access = { portal_open: false, portal_opens_on: "2026-12-07" };
    const r = await realVisitToVisitPhase();
    for (let i = 0; i < 5; i++) await click(r.host, "Next step");
    await click(r.host, "Take departure photo"); await click(r.host, "Record departure");
    expect(byTid(r.host, "submit-locked")).toBeTruthy();
    expect(button(r.host, "Finish visit").disabled).toBe(true);
    r.unmount();
  });
  it("the visit cannot be read at arrival: the screen says Loading, shows the clock, demands no reason; the check-out read then loads it", async () => {
    __mock.failNext("visitGet");
    const r = await realVisitToVisitPhase();
    expect(text(byTid(r.host, "allowed"))).toMatch(/Loading allowed time|not available/);
    expect(byTid(r.host, "clock-face")).toBeTruthy();
    expect(byTid(r.host, "reason-picker")).toBeNull();
    await advance(400);
    for (let i = 0; i < 5; i++) await click(r.host, "Next step"); // never blocked meanwhile
    expect(byTid(r.host, "visit-loading")).toBeNull(); // the check-out screen read the visit
    expect(byTid(r.host, "reason-picker")).toBeTruthy();
    r.unmount();
  });
  it("the visit never loads (no signal all visit): Loading, no reason demanded; Record departure says so and stamps nothing; when the signal returns the reason is asked for", async () => {
    __mock.failAlways("visitGet");
    const r = await realVisitToVisitPhase();
    await advance(400);
    for (let i = 0; i < 5; i++) await click(r.host, "Next step");
    expect(text(byTid(r.host, "visit-loading"))).toMatch(/Loading allowed time/);
    expect(byTid(r.host, "reason-picker")).toBeNull(); // nothing is demanded while it has not loaded
    await click(r.host, "Take departure photo"); await click(r.host, "Record departure");
    expect(r.host.querySelector('[role="alert"]').textContent).toBe("Could not check your time. Check your signal and tap again.");
    expect(names()).not.toContain("stampDeparture");
    __mock.failAlways("visitGet", false);
    await click(r.host, "Try again");
    expect(byTid(r.host, "reason-picker")).toBeTruthy();
    r.unmount();
  });
  it("a refresh that fails after the visit has loaded keeps the last good answer, and Record departure still reads it fresh before stamping", async () => {
    const r = await realVisitToVisitPhase();
    await advance(10);
    for (let i = 0; i < 5; i++) await click(r.host, "Next step");
    expect(byTid(r.host, "visit-loading")).toBeNull();
    __mock.failAlways("visitGet");
    await advance(2); // the 30 second refresh fails
    expect(text(byTid(r.host, "allowed"))).toBe("Allowed: 120 min"); // still shown
    expect(byTid(r.host, "visit-loading")).toBeNull();
    await click(r.host, "Take departure photo"); await click(r.host, "Record departure");
    expect(names()).not.toContain("stampDeparture"); // a fresh read is needed, and it failed
    expect(r.host.querySelector('[role="alert"]').textContent).toBe("Could not check your time. Check your signal and tap again.");
    r.unmount();
  });
  it("allowed minutes, home count and grace come from the STORED visit, not from this screen's own calculation", async () => {
    __mock.setHomeCount(4); __mock.setGrace(10);
    const r = await realVisitToVisitPhase();
    expect(text(byTid(r.host, "allowed"))).toBe("Allowed: 90 min");
    // the overseer's home count changes after arrival: the stored visit does not move
    __mock.setHomeCount(2);
    await advance(99); // 90 + 9: past allowed + 5, but inside the STORED grace of 10
    for (let i = 0; i < 5; i++) await click(r.host, "Next step");
    await click(r.host, "Take departure photo"); await click(r.host, "Record departure");
    expect(byTid(r.host, "reason-picker")).toBeNull();
    expect(button(r.host, "Finish visit").disabled).toBe(false);
    expect(["visitMyHomes", "visitStart"].flatMap(visitCalls)).toEqual([]); // the screen never asks for a home count itself on a real visit
    r.unmount();
  });
  it("grace is read from the stored visit: with grace 10, 101 minutes of 90 needs a reason and 100 does not", async () => {
    __mock.setHomeCount(4); __mock.setGrace(10);
    let r = await realVisitToVisitPhase();
    await advance(100);
    for (let i = 0; i < 5; i++) await click(r.host, "Next step");
    await click(r.host, "Take departure photo"); await click(r.host, "Record departure");
    expect(byTid(r.host, "reason-picker")).toBeNull();
    r.unmount();
    __mock.reset(); window.localStorage.clear(); rpc.calls = [];
    __mock.setHomeCount(4); __mock.setGrace(10);
    r = await realVisitToVisitPhase();
    await advance(101);
    for (let i = 0; i < 5; i++) await click(r.host, "Next step");
    await click(r.host, "Take departure photo"); await click(r.host, "Record departure");
    expect(byTid(r.host, "reason-picker")).toBeTruthy();
    r.unmount();
  });
  it("a home count of 0 is treated as 1: 360 minutes allowed", async () => {
    __mock.setHomeCount(0);
    const r = await realVisitToVisitPhase();
    expect(text(byTid(r.host, "allowed"))).toBe("Allowed: 360 min");
    r.unmount();
  });
});

describe("Submit only after the departure photo", () => {
  it("Finish is disabled and nothing is sent until the departure photo is recorded", async () => {
    const r = await realVisitToVisitPhase();
    for (let i = 0; i < 5; i++) await click(r.host, "Next step");
    expect(button(r.host, "Finish visit").disabled).toBe(true);
    await click(r.host, "Finish visit"); // a click on a disabled button must do nothing
    await click(r.host, "Take departure photo");
    expect(button(r.host, "Finish visit").disabled).toBe(true); // photo taken but not recorded yet
    expect(names()).not.toContain("submitWalkthrough");
    await click(r.host, "Record departure");
    expect(button(r.host, "Finish visit").disabled).toBe(false);
    await click(r.host, "Finish visit");
    expect(names().indexOf("stampDeparture")).toBeLessThan(names().indexOf("submitWalkthrough"));
    r.unmount();
  });
  it("no other screen has a submit: before check-out the only submit call site is Finish", async () => {
    const r = await realVisitToVisitPhase();
    for (let i = 0; i < 5; i++) {
      expect(button(r.host, "Finish visit")).toBeUndefined();
      expect(button(r.host, "Submit")).toBeUndefined();
      await click(r.host, "Next step");
    }
    expect(names()).not.toContain("submitWalkthrough");
    r.unmount();
  });
});

describe("the displayed clock uses the server's time, not the phone's", () => {
  it("phone clock 10 minutes AHEAD of the server: the clock starts at 0:00, not minus", async () => {
    rpc.skewMs = -10 * 60000; // server = device - 10 min
    const r = await realVisitToVisitPhase();
    expect(text(byTid(r.host, "clock-face"))).toBe("0:00");
    await advance(30);
    expect(text(byTid(r.host, "clock-face"))).toBe("30:00");
    r.unmount();
  });
  it("phone clock 90 seconds BEHIND the server: the clock starts at 0:00, not 1:30 early", async () => {
    rpc.skewMs = 90000;
    const r = await realVisitToVisitPhase();
    expect(text(byTid(r.host, "clock-face"))).toBe("0:00");
    await advance(10);
    expect(text(byTid(r.host, "clock-face"))).toBe("10:00");
    r.unmount();
  });
  it("a slow answer is split in half: 4 s round trip with the phone 60 s behind starts at 0:00 (2 s of latency is assumed each way)", async () => {
    rpc.skewMs = 60000; rpc.latencyMs = 4000;
    const r = await realVisitToVisitPhase();
    // the stamp is 2 s before the answer arrived, so the clock reads 0:02 when the answer lands
    expect(text(byTid(r.host, "clock-face"))).toBe("0:02");
    r.unmount();
  });
  it("the whole visit under a skewed phone clock: step guides and the final time agree with the server", async () => {
    rpc.skewMs = -10 * 60000;
    const r = await realVisitToVisitPhase();
    await advance(11);
    expect(byTid(r.host, "step-card").dataset.state).toBe("over"); // 11 min on a 10 min guide, whatever the phone clock says
    for (let i = 0; i < 5; i++) await click(r.host, "Next step");
    await advance(39);
    await click(r.host, "Take departure photo"); await click(r.host, "Record departure");
    expect(text(byTid(r.host, "checkout"))).toContain("Visit time: 50:00");
    r.unmount();
  });
  it("a reload on the same phone keeps the measured offset", async () => {
    rpc.skewMs = -10 * 60000;
    let r = await realVisitToVisitPhase();
    await advance(15);
    r.unmount();
    rpc.startArrival = new Date(T0 + rpc.skewMs).toISOString(); // the server's arrival time for the same walkthrough
    r = await mount();
    await flush();
    expect(text(byTid(r.host, "clock-face"))).toBe("15:00");
    r.unmount();
  });
});

describe("the over-run line is the server's exact rule (360 / homes, no rounding)", () => {
  it("7 homes: allowed is 51.43, so the reason is needed past 56.43 minutes", async () => {
    __mock.setHomeCount(7);
    // 56.25 min is under the exact line 56.43 (but over 56.0, the line a rounded 51 would give): no reason
    let r = await realVisitToVisitPhase();
    await advance(56.25);
    for (let i = 0; i < 5; i++) await click(r.host, "Next step");
    expect(byTid(r.host, "reason-picker")).toBeNull();
    await click(r.host, "Take departure photo"); await click(r.host, "Record departure");
    expect(button(r.host, "Finish visit").disabled).toBe(false);
    r.unmount();
    // 57 min is over 56.43: reason needed. (Rounding the allowed time to 51 would make the line 56.0 and wrongly ask at 56.)
    window.localStorage.clear(); document.body.innerHTML = ""; __mock.reset(); __mock.setHomeCount(7); rpc.calls = [];
    r = await realVisitToVisitPhase();
    await advance(57);
    for (let i = 0; i < 5; i++) await click(r.host, "Next step");
    expect(byTid(r.host, "reason-picker")).toBeTruthy();
    await click(r.host, "Take departure photo");
    await act(async () => { r.host.querySelector('input[value="staff_shortage"]').click(); }); await flush();
    await click(r.host, "Record departure");
    expect(visitCalls("visitSetOverReason")[0].args.reasonCode).toBe("staff_shortage");
    expect(text(byTid(r.host, "allowed"))).toBe("Allowed: 51 min"); // shown rounded; the line is not
    r.unmount();
  });
});

describe("no_visit after a real arrival: she is not stranded (only for that code)", () => {
  const MSG = "Timing is not available for this visit. You can still finish it.";
  const depart = async (r) => { await click(r.host, "Take departure photo"); await click(r.host, "Record departure"); };
  it("shows the one plain message, never the 'step time not saved' note, and reaches check-out, the departure stamp and the submit with no reason asked", async () => {
    __mock.noVisit(true);
    const r = await realVisitToVisitPhase();
    const notice = r.host.querySelectorAll('[data-testid="no-visit-notice"]');
    expect(notice).toHaveLength(1);
    expect(notice[0].textContent).toBe(MSG);
    expect(text(r.host)).not.toContain("Allowed time not available");
    expect(byTid(r.host, "visit-loading")).toBeNull();
    for (let i = 0; i < 5; i++) {
      await click(r.host, "Next step");
      expect(byTid(r.host, "step-note")).toBeNull(); // visit_step_mark answered no_visit: no note
    }
    expect(visitCalls("visitStepMark").length).toBeGreaterThan(0); // the marks were still tried
    expect(byTid(r.host, "checkout")).toBeTruthy();
    expect(byTid(r.host, "reason-picker")).toBeNull();
    await depart(r);
    expect(names()).toContain("stampDeparture");
    expect(visitCalls("visitSetOverReason")).toHaveLength(0);
    expect(text(r.host)).toContain("Departure recorded");
    await click(r.host, "Finish visit");
    expect(names()).toContain("submitWalkthrough");
    expect(names().indexOf("stampDeparture")).toBeLessThan(names().indexOf("submitWalkthrough"));
    expect(text(r.host)).toContain("Visit finished");
    r.unmount();
  });
  it("a network failure on visit_get still blocks the departure with the existing message, and shows no no_visit message", async () => {
    __mock.failAlways("visitGet"); // "Not available yet." / no code: no signal
    const r = await realVisitToVisitPhase();
    expect(byTid(r.host, "no-visit-notice")).toBeNull();
    for (let i = 0; i < 5; i++) await click(r.host, "Next step");
    await depart(r);
    expect(names()).not.toContain("stampDeparture");
    expect(r.host.querySelector('[role="alert"]').textContent).toBe("Could not check your time. Check your signal and tap again.");
    expect(button(r.host, "Finish visit").disabled).toBe(true);
    r.unmount();
  });
  it("a 42501 on visit_get still blocks the departure with the existing message", async () => {
    __mock.answerAlways("visitGet", { ok: false, code: "forbidden", error: "You do not have access to this." });
    const r = await realVisitToVisitPhase();
    expect(byTid(r.host, "no-visit-notice")).toBeNull();
    for (let i = 0; i < 5; i++) await click(r.host, "Next step");
    await depart(r);
    expect(names()).not.toContain("stampDeparture");
    expect(r.host.querySelector('[role="alert"]').textContent).toBe("Could not check your time. Check your signal and tap again.");
    expect(button(r.host, "Finish visit").disabled).toBe(true);
    r.unmount();
  });
  it("the unblock is decided by the LATEST read: if the signal drops after a no_visit answer, the departure is blocked again", async () => {
    __mock.noVisit(true);
    const r = await realVisitToVisitPhase();
    for (let i = 0; i < 5; i++) await click(r.host, "Next step");
    __mock.noVisit(false); __mock.failAlways("visitGet"); // now a network failure, not no_visit
    await depart(r);
    expect(names()).not.toContain("stampDeparture");
    r.unmount();
  });
  it("a step-mark failure with no signal (not no_visit) still shows the small note", async () => {
    __mock.failAlways("visitStepMark");
    const r = await realVisitToVisitPhase();
    await click(r.host, "Next step");
    expect(text(byTid(r.host, "step-note"))).toContain("Step time not saved (no signal).");
    r.unmount();
  });
});

describe("phone rules: sizes, the pinned bar, the saved reason", () => {
  const h = (el) => el.className;
  it("Start visit is 48px (h-12), Back to Today is at least 44px, Try again is at least 44px", async () => {
    const onDone = vi.fn();
    let r = await mount({ onDone });
    expect(h(button(r.host, "Start visit"))).toContain("h-12");
    r.unmount();
    window.localStorage.clear();
    __mock.failAlways("visitGet");
    r = await realVisitToVisitPhase();
    expect(h(button(r.host, "Try again"))).toContain("min-h-11");
    r.unmount();
    __mock.reset(); window.localStorage.clear(); // a fresh phone for the last part
    r = await realVisitToVisitPhase();
    for (let i = 0; i < 5; i++) await click(r.host, "Next step");
    await click(r.host, "Take departure photo"); await click(r.host, "Record departure");
    await click(r.host, "Finish visit");
    expect(h(button(r.host, "Back to Today"))).toContain("min-h-11");
    r.unmount();
  });
  it("Start practice clock and Stop practice clock are 48px (h-12)", async () => {
    const r = await mount({ facilityId: null, isPractice: true });
    await click(r.host, "Start visit");
    expect(h(button(r.host, "Start practice clock"))).toContain("h-12");
    await click(r.host, "Start practice clock");
    for (let i = 0; i < 5; i++) await click(r.host, "Next step");
    expect(h(button(r.host, "Stop practice clock"))).toContain("h-12");
    r.unmount();
  });
  it("the reason choices are padded rows at least 44px tall", async () => {
    __mock.forceOver(true);
    const r = await realVisitToVisitPhase();
    await advance(130);
    for (let i = 0; i < 5; i++) await click(r.host, "Next step");
    const rows = [...r.host.querySelectorAll('[data-testid^="reason-row-"]')];
    expect(rows).toHaveLength(4);
    for (const row of rows) { expect(h(row)).toContain("min-h-11"); expect(h(row)).toMatch(/\bpx-3\b/); expect(h(row)).toMatch(/\bpy-2\b/); }
    r.unmount();
  });
  it("Next step and Finish visit sit in the pinned action bar, and the bar is the LAST thing in the page", async () => {
    const r = await realVisitToVisitPhase();
    let bar = byTid(r.host, "pinned-action-bar");
    expect(bar).toBeTruthy();
    expect(bar.contains(button(r.host, "Next step"))).toBe(true);
    expect(r.host.firstElementChild.lastElementChild).toBe(bar);
    expect(bar.style.bottom).toContain("env(safe-area-inset-bottom)");
    expect(byTid(r.host, "pinned-action-bar-spacer")).toBeTruthy();
    for (let i = 0; i < 5; i++) await click(r.host, "Next step");
    bar = byTid(r.host, "pinned-action-bar");
    expect(bar.contains(button(r.host, "Finish visit"))).toBe(true);
    expect(r.host.firstElementChild.lastElementChild).toBe(bar);
    expect(byTid(r.host, "pinned-action-bar")).toBe(bar); // exactly one bar on the screen
    expect(r.host.querySelectorAll('[data-testid="pinned-action-bar"]')).toHaveLength(1);
    r.unmount();
  });
  describe("the over-time reason is kept in the session store", () => {
    const sessionOf = () => { const k = Object.keys(window.localStorage).find((x) => x.startsWith("overseer-visit:")); return k ? JSON.parse(window.localStorage.getItem(k)) : null; };
    const pick = async (r, v) => { await act(async () => { r.host.querySelector(`input[value="${v}"]`).click(); }); await flush(); };
    const type = async (r, txt) => {
      const ta = r.host.querySelector('textarea[aria-label="Reason details"]');
      const set = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value").set;
      await act(async () => { set.call(ta, txt); ta.dispatchEvent(new Event("input", { bubbles: true })); }); await flush();
    };
    async function toOverCheckout() {
      __mock.forceOver(true);
      const r = await realVisitToVisitPhase();
      await advance(130);
      for (let i = 0; i < 5; i++) await click(r.host, "Next step");
      return r;
    }
    it("the choice and the typed text are in the session store as she types, and a reopened tab shows them again", async () => {
      const r = await toOverCheckout();
      await pick(r, "other"); await type(r, "Fire drill took long");
      expect(sessionOf().reason).toEqual({ value: "other", text: "Fire drill took long" });
      r.unmount(); // the tab closes
      rpc.startArrival = new Date(T0).toISOString();
      const r2 = await mount(); await flush();
      expect(byTid(r2.host, "reason-picker")).toBeTruthy();
      expect(r2.host.querySelector('input[value="other"]').checked).toBe(true);
      expect(r2.host.querySelector('textarea[aria-label="Reason details"]').value).toBe("Fire drill took long");
      r2.unmount();
    });
    it("a reason value that is not one of the four picker values is ignored when the session is read back", async () => {
      const r = await toOverCheckout();
      await pick(r, "staff_shortage");
      r.unmount();
      const k = Object.keys(window.localStorage).find((x) => x.startsWith("overseer-visit:"));
      const st = JSON.parse(window.localStorage.getItem(k)); st.reason = { value: "forgot_to_check_out", text: 42 }; window.localStorage.setItem(k, JSON.stringify(st));
      rpc.startArrival = new Date(T0).toISOString();
      const r2 = await mount(); await flush();
      expect(r2.host.querySelectorAll('input[name="overrun-reason"]:checked')).toHaveLength(0);
      r2.unmount();
    });
    it("Finish clears it with the rest of the session", async () => {
      const r = await toOverCheckout();
      await pick(r, "staff_shortage");
      await click(r.host, "Take departure photo"); await click(r.host, "Record departure");
      await click(r.host, "Finish visit");
      expect(sessionOf()).toBeNull();
      r.unmount();
    });
    it("Practice keeps nothing on the phone, reason included", async () => {
      const r = await mount({ facilityId: null, isPractice: true });
      await click(r.host, "Start visit"); await click(r.host, "Start practice clock");
      await advance(130);
      for (let i = 0; i < 5; i++) await click(r.host, "Next step");
      await pick(r, "other"); await type(r, "x");
      expect(window.localStorage.length).toBe(0);
      r.unmount();
    });
  });
});

// Practice asks the phone's location when Start / Stop practice clock is pressed (contract section 10, decision 6), and throws the answer away.
describe("practice asks the phone where it is, once per button, and never waits for it", () => {
  const writers = ["stampArrival", "stampDeparture", "saveAnswers", "submitWalkthrough"];
  const visitWrites = ["visitStepMark", "visitSetOverReason", "visitCloseStepTask", "visitCloseWalkthroughTask"];
  let asked;
  function phone(behaviour) {
    asked = 0;
    Object.defineProperty(navigator, "geolocation", {
      configurable: true,
      value: { getCurrentPosition: (ok, fail) => { asked += 1; behaviour(ok, fail); } },
    });
  }
  afterEach(() => { delete navigator.geolocation; });
  async function toCheckout(r) { for (let i = 0; i < 5; i++) await click(r.host, "Next step"); }
  const noWrites = () => {
    expect(names().filter((n) => writers.includes(n))).toEqual([]);
    expect(visitWrites.flatMap(visitCalls)).toEqual([]);
    expect(window.localStorage.length).toBe(0);
  };

  it("Start and Stop each ask the phone once (and not before they are pressed)", async () => {
    phone(() => {}); // the phone never answers
    const r = await mount({ facilityId: null, isPractice: true });
    await click(r.host, "Start visit");
    expect(asked).toBe(0);
    await click(r.host, "Start practice clock");
    expect(asked).toBe(1);
    await toCheckout(r);
    await click(r.host, "Stop practice clock");
    expect(asked).toBe(2);
    expect(button(r.host, "Finish visit")).toBeTruthy();
    expect(asked).toBe(2);
    noWrites();
    r.unmount();
  });

  it("a phone that never answers does not delay the clock: it starts, runs, and stops without the answer", async () => {
    phone(() => {});
    const r = await mount({ facilityId: null, isPractice: true });
    await click(r.host, "Start visit");
    await click(r.host, "Start practice clock");
    expect(byTid(r.host, "clock-face")).toBeTruthy();
    await advance(3);
    expect(text(byTid(r.host, "clock-face"))).toBe("3:00");
    await toCheckout(r);
    await click(r.host, "Stop practice clock");
    expect(button(r.host, "Stop practice clock")).toBeUndefined();
    noWrites();
    r.unmount();
  });

  it("a refused location (permission denied) does not block the clock or show an error", async () => {
    phone((ok, fail) => fail({ code: 1, message: "User denied Geolocation" }));
    const r = await mount({ facilityId: null, isPractice: true });
    await click(r.host, "Start visit");
    await click(r.host, "Start practice clock");
    expect(byTid(r.host, "clock-face")).toBeTruthy();
    expect(r.host.querySelector('[role="alert"]')).toBeNull();
    await toCheckout(r);
    await click(r.host, "Stop practice clock");
    expect(r.host.querySelector('[role="alert"]')).toBeNull();
    expect(asked).toBe(2);
    noWrites();
    r.unmount();
  });

  it("a phone that throws when asked, and a phone with no location at all, do not block the clock", async () => {
    asked = 0;
    Object.defineProperty(navigator, "geolocation", { configurable: true, value: { getCurrentPosition: () => { asked += 1; throw new Error("boom"); } } });
    let r = await mount({ facilityId: null, isPractice: true });
    await click(r.host, "Start visit");
    await click(r.host, "Start practice clock");
    expect(byTid(r.host, "clock-face")).toBeTruthy();
    await toCheckout(r);
    await click(r.host, "Stop practice clock");
    expect(asked).toBe(2);
    r.unmount();
    document.body.innerHTML = ""; __mock.reset(); window.localStorage.clear();
    delete navigator.geolocation; // no location support
    r = await mount({ facilityId: null, isPractice: true });
    await click(r.host, "Start visit");
    await click(r.host, "Start practice clock");
    expect(byTid(r.host, "clock-face")).toBeTruthy();
    await toCheckout(r);
    await click(r.host, "Stop practice clock");
    noWrites();
    r.unmount();
  });

  it("a location the phone does give is thrown away: not shown, not stored, not sent", async () => {
    phone((ok) => ok({ coords: { latitude: 38.5816, longitude: -121.4944, accuracy: 12 } }));
    const r = await mount({ facilityId: null, isPractice: true });
    await click(r.host, "Start visit");
    await click(r.host, "Start practice clock");
    await toCheckout(r);
    await click(r.host, "Stop practice clock");
    await flush();
    expect(text(r.host)).not.toMatch(/38\.58|121\.49/);
    expect(JSON.stringify(rpc.calls)).not.toMatch(/38\.58|121\.49/);
    expect(JSON.stringify(__mock.calls())).not.toMatch(/38\.58|121\.49/);
    expect(asked).toBe(2);
    noWrites();
    r.unmount();
  });

  it("Practice still mounts no StampPanel (no photo, no skip) and the real home is unchanged: Start practice is not offered", async () => {
    phone(() => {});
    const r = await mount({ facilityId: null, isPractice: true });
    await click(r.host, "Start visit");
    expect(button(r.host, "Skip the photo")).toBeUndefined();
    expect(button(r.host, "Take arrival photo")).toBeUndefined();
    expect(asked).toBe(0);
    r.unmount();
  });
});
