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
}));

vi.mock("@/hooks/useOverseerAccess", () => ({ useOverseerAccess: () => ({ loading: false, access: rpc.access }) }));
vi.mock("@/components/overseer/PhotoCapture", () => ({
  default: ({ onChange, label, disabled }) => <button type="button" disabled={disabled} onClick={() => onChange(["w/p.jpg"])}>{label}</button>,
}));
vi.mock("@/components/overseer/WalkthroughItemRow", () => ({
  default: ({ item, onChange }) => <button type="button" data-testid={`item-${item.id}`} onClick={() => onChange({ status: "met" })}>{item.label}</button>,
}));
vi.mock("@/lib/overseerPortalApi", () => {
  const log = (name, args) => rpc.calls.push({ name, args });
  const fail = (name) => (rpc.failNext === name ? (rpc.failNext = null, { ok: false, error: "Not available yet." }) : null);
  return {
    newClientKey: () => "client-key-1",
    walkthroughItemsList: async () => { log("walkthroughItemsList"); return { ok: true, items: [{ id: "i1", label: "Smoke alarm", section: "safety", section_label: "Safety", sort: 1, photo_requirement: "required" }] }; },
    walkthroughStart: async (...a) => { log("walkthroughStart", a); return fail("walkthroughStart") || { ok: true, walkthrough: { id: "w1", arrival_at: rpc.startArrival, departure_at: rpc.startDeparture } }; },
    stampArrival: async (...a) => {
      log("stampArrival", a);
      const sent = Date.now();
      vi.setSystemTime(sent + rpc.latencyMs); // the answer reaches the phone latencyMs later; the server stamped at the midpoint
      return fail("stampArrival") || { ok: true, arrival_at: new Date(sent + rpc.latencyMs / 2 + rpc.skewMs).toISOString() };
    },
    stampDeparture: async (...a) => { log("stampDeparture", a); return fail("stampDeparture") || { ok: true, departure_at: new Date(Date.now() + rpc.skewMs).toISOString() }; },
    saveAnswers: async (...a) => { log("saveAnswers", a); return fail("saveAnswers") || { ok: true }; },
    submitWalkthrough: async (...a) => { log("submitWalkthrough", a); return fail("submitWalkthrough") || { ok: true, tasks_created: 0, urgent_alerts: 0 }; },
  };
});

import GuidedVisit from "@/components/overseer/visit/GuidedVisit";
import { __mock, MOCK_HINTS } from "@/lib/visitApi";
import { CLOSE_STEP_TASKS_ON_NEXT } from "@/lib/visitLogic";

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

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
  vi.setSystemTime(T0);
  rpc.calls = []; rpc.access = { portal_open: true }; rpc.failNext = null; rpc.startArrival = null; rpc.startDeparture = null; rpc.skewMs = 0; rpc.latencyMs = 0;
  __mock.reset();
  window.localStorage.clear();
});
afterEach(() => { vi.useRealTimers(); document.body.innerHTML = ""; });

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
  it("each Next step saves that step's time and closes no task, on every step", async () => {
    const r = await realVisitToVisitPhase();
    for (let i = 0; i < 4; i++) await click(r.host, "Next step");
    await click(r.host, "Next step: check-out");
    expect(visitCalls("visitStepMark").map((c) => c.args.step)).toEqual([1, 2, 3, 4, 5]);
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
    __mock.failNext("visitStepMark");
    await click(r.host, "Next step");
    expect(text(byTid(r.host, "step-title"))).toContain("Step 2 of 5");
    expect(text(byTid(r.host, "step-note"))).toMatch(/not saved/);
    expect(r.host.querySelector('[role="alert"]')).toBeNull();
    expect(visitCalls("visitStepMark")).toHaveLength(1); // one attempt, no retry
    await click(r.host, "Next step"); // the next tap saves normally and clears the note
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
  it("a failed save says it is NOT saved and never claims it is kept on the phone", async () => {
    const r = await toItems();
    rpc.failNext = "saveAnswers";
    await act(async () => { byTid(r.host, "item-i1").click(); }); await flush();
    await realWait(900); // past the 800 ms autosave delay (setTimeout is not faked in this file)
    expect(rpc.calls.filter((c) => c.name === "saveAnswers")).toHaveLength(1);
    expect(text(r.host)).toContain("Not saved yet. Check your signal and tap again.");
    expect(text(r.host)).not.toMatch(/on this phone|Will retry/);
    expect(Object.keys(window.localStorage).some((k) => /draft/i.test(k))).toBe(false); // nothing is kept on the phone
    r.unmount();
  });
  it("a save that works says Saved", async () => {
    const r = await toItems();
    await act(async () => { byTid(r.host, "item-i1").click(); }); await flush();
    await realWait(900);
    expect(text(r.host)).toMatch(/Saved/);
    expect(text(r.host)).not.toContain("Not saved yet");
    r.unmount();
  });
});

describe("hints", () => {
  it("each step shows its hint text from visitApi; step 4 says 'your allowed time'", async () => {
    const r = await realVisitToVisitPhase();
    for (let i = 0; i < 5; i++) {
      expect(byTid(r.host, "hint")).toBeNull();
      await click(r.host, "Hint");
      expect(text(byTid(r.host, "hint"))).toBe(MOCK_HINTS[i].text);
      if (i === 3) expect(text(byTid(r.host, "hint"))).toMatch(/your allowed time/);
      if (i < 4) await click(r.host, "Next step");
    }
    r.unmount();
  });
});

describe("over-run reason: only when the whole visit is over allowed + 5, only at check-out", () => {
  async function toCheckout(minutesInVisit) {
    __mock.setHomeCount(3); // allowed 120
    const r = await realVisitToVisitPhase();
    await advance(minutesInVisit);
    for (let i = 0; i < 5; i++) await click(r.host, "Next step");
    return r;
  }
  it("over a STEP guide but the visit within allowed: no reason picker, Finish works", async () => {
    const r = await toCheckout(100);
    await click(r.host, "Take departure photo"); await click(r.host, "Record departure");
    expect(byTid(r.host, "reason-picker")).toBeNull();
    expect(button(r.host, "Finish visit").disabled).toBe(false);
    r.unmount();
  });
  it("exactly allowed + 5 (125 min): no reason needed", async () => {
    const r = await toCheckout(125);
    await click(r.host, "Take departure photo"); await click(r.host, "Record departure");
    expect(byTid(r.host, "reason-picker")).toBeNull();
    expect(button(r.host, "Finish visit").disabled).toBe(false);
    r.unmount();
  });
  it("126 min: picker appears, Finish is blocked until a reason is chosen; Other needs text", async () => {
    const r = await toCheckout(126);
    await click(r.host, "Take departure photo"); await click(r.host, "Record departure");
    expect(byTid(r.host, "reason-picker")).toBeTruthy();
    expect([...r.host.querySelectorAll('input[name="overrun-reason"]')].map((i) => i.value)).toEqual(["licensing_visit", "resident_emergency", "staff_shortage", "other"]);
    expect(button(r.host, "Finish visit").disabled).toBe(true);
    expect(text(byTid(r.host, "finish-blocker"))).toMatch(/Pick a reason/);
    const radio = (v) => r.host.querySelector(`input[value="${v}"]`);
    await act(async () => { radio("other").click(); }); await flush();
    expect(button(r.host, "Finish visit").disabled).toBe(true); // Other, no text
    await act(async () => { radio("staff_shortage").click(); }); await flush();
    expect(button(r.host, "Finish visit").disabled).toBe(false);
    await click(r.host, "Finish visit");
    const saved = visitCalls("visitSaveOverrunReason");
    expect(saved).toHaveLength(1);
    expect(saved[0].args.reason).toBe("staff_shortage");
    expect(saved[0].args.allowedMinutes).toBe(120);
    expect(saved[0].args.elapsedMinutes).toBeCloseTo(126, 1);
    r.unmount();
  });
  describe("typed text is required only for Other (each reason, text empty / spaces / typed)", () => {
    async function overRunCheckout() {
      const r = await toCheckout(126);
      await click(r.host, "Take departure photo"); await click(r.host, "Record departure");
      return r;
    }
    const pick = async (r, v) => { await act(async () => { r.host.querySelector(`input[value="${v}"]`).click(); }); await flush(); };
    const type = async (r, t) => {
      const ta = r.host.querySelector('textarea[aria-label="Reason details"]');
      const set = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value").set;
      await act(async () => { set.call(ta, t); ta.dispatchEvent(new Event("input", { bubbles: true })); }); await flush();
    };
    for (const v of ["licensing_visit", "resident_emergency", "staff_shortage"]) {
      it(`${v}: one tap, no text, Finish is enabled and the empty text is saved`, async () => {
        const r = await overRunCheckout();
        expect(button(r.host, "Finish visit").disabled).toBe(true);
        await pick(r, v);
        expect(button(r.host, "Finish visit").disabled).toBe(false);
        await click(r.host, "Finish visit");
        const saved = visitCalls("visitSaveOverrunReason");
        expect(saved).toHaveLength(1);
        expect(saved[0].args.reason).toBe(v);
        expect(saved[0].args.text).toBe("");
        r.unmount();
      });
      it(`${v}: optional text is allowed and saved trimmed`, async () => {
        const r = await overRunCheckout();
        await pick(r, v); await type(r, "  details here  ");
        expect(button(r.host, "Finish visit").disabled).toBe(false);
        await click(r.host, "Finish visit");
        expect(visitCalls("visitSaveOverrunReason")[0].args.text).toBe("details here");
        r.unmount();
      });
    }
    it("Other with empty text: Finish stays disabled", async () => {
      const r = await overRunCheckout();
      await pick(r, "other");
      expect(button(r.host, "Finish visit").disabled).toBe(true);
      await click(r.host, "Finish visit");
      expect(visitCalls("visitSaveOverrunReason")).toHaveLength(0);
      expect(names()).not.toContain("submitWalkthrough");
      r.unmount();
    });
    it("Other with spaces-only text: Finish stays disabled", async () => {
      const r = await overRunCheckout();
      await pick(r, "other"); await type(r, "     ");
      expect(button(r.host, "Finish visit").disabled).toBe(true);
      expect(names()).not.toContain("submitWalkthrough");
      r.unmount();
    });
    it("Other with text: Finish is enabled and the trimmed text is saved", async () => {
      const r = await overRunCheckout();
      await pick(r, "other"); await type(r, "  water leak in room 4 ");
      expect(button(r.host, "Finish visit").disabled).toBe(false);
      await click(r.host, "Finish visit");
      const saved = visitCalls("visitSaveOverrunReason");
      expect(saved[0].args.reason).toBe("other");
      expect(saved[0].args.text).toBe("water leak in room 4");
      r.unmount();
    });
  });
  it("an over-run never blocks Next step or the departure photo; it blocks only the final Finish button", async () => {
    __mock.setHomeCount(3);
    const r = await realVisitToVisitPhase();
    await advance(140);
    expect(button(r.host, "Next step").disabled).toBe(false);
    for (let i = 0; i < 5; i++) { expect(button(r.host, "Next step").disabled).toBe(false); await click(r.host, "Next step"); }
    await click(r.host, "Take departure photo");
    expect(button(r.host, "Record departure").disabled).toBe(false);
    await click(r.host, "Record departure");
    expect(button(r.host, "Finish visit").disabled).toBe(true);
    r.unmount();
  });
  it("a visit within allowed saves no reason", async () => {
    const r = await toCheckout(60);
    await click(r.host, "Take departure photo"); await click(r.host, "Record departure");
    await click(r.host, "Finish visit");
    expect(visitCalls("visitSaveOverrunReason")).toHaveLength(0);
    r.unmount();
  });
});

describe("practice shows the clock and stores nothing", () => {
  it("clock runs, steps work, check-out works, and NO write is made anywhere", async () => {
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
    const writes = ["walkthroughStart", "stampArrival", "stampDeparture", "saveAnswers", "submitWalkthrough"];
    expect(names().filter((n) => writes.includes(n))).toEqual([]);
    expect(["visitStart", "visitCloseStepTask", "visitCloseWalkthroughTask", "visitSaveOverrunReason"].flatMap(visitCalls)).toEqual([]);
    expect(window.localStorage.length).toBe(0);
    r.unmount();
  });
  it("a practice visit that runs long still asks for a reason at check-out, and still stores nothing", async () => {
    __mock.setHomeCount(3);
    const r = await mount({ facilityId: null, isPractice: true });
    await click(r.host, "Start visit"); await click(r.host, "Start practice clock");
    await advance(130);
    for (let i = 0; i < 5; i++) await click(r.host, "Next step");
    await click(r.host, "Stop practice clock");
    expect(button(r.host, "Finish visit").disabled).toBe(true);
    await act(async () => { r.host.querySelector('input[value="licensing_visit"]').click(); }); await flush();
    await click(r.host, "Finish visit");
    expect(text(r.host)).toContain("Visit finished");
    expect(visitCalls("visitSaveOverrunReason")).toHaveLength(0);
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
  it("the visit row cannot be read: the screen says Loading, shows the clock, demands no reason, and Finish waits", async () => {
    __mock.failNext("visitStart");
    const r = await realVisitToVisitPhase();
    expect(text(byTid(r.host, "allowed"))).toMatch(/Loading allowed time|not available/);
    expect(byTid(r.host, "clock-face")).toBeTruthy();
    await advance(400);
    for (let i = 0; i < 5; i++) await click(r.host, "Next step");
    await click(r.host, "Take departure photo"); await click(r.host, "Record departure");
    expect(byTid(r.host, "reason-picker")).toBeNull();
    expect(byTid(r.host, "finish-blocker")).toBeNull();
    expect(text(byTid(r.host, "visit-loading"))).toMatch(/Loading allowed time/);
    expect(button(r.host, "Finish visit").disabled).toBe(true);
    // Try again loads the stored visit; the visit is long over, so now the reason is asked for
    await click(r.host, "Try again");
    expect(byTid(r.host, "visit-loading")).toBeNull();
    expect(byTid(r.host, "reason-picker")).toBeTruthy();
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
    expect(visitCalls("visitMyHomes")).toHaveLength(0); // the screen never asks for the home count itself on a real visit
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

describe("the over-run threshold is the EXACT allowed minutes (360 / homes), not rounded", () => {
  it("7 homes: allowed is 51.43, so the reason is needed past 56.43 minutes", async () => {
    __mock.setHomeCount(7);
    // 56.25 min is under the exact line 56.43 (but over 56.0, the line a rounded 51 would give): no reason
    let r = await realVisitToVisitPhase();
    await advance(56.25);
    for (let i = 0; i < 5; i++) await click(r.host, "Next step");
    await click(r.host, "Take departure photo"); await click(r.host, "Record departure");
    expect(byTid(r.host, "reason-picker")).toBeNull();
    expect(button(r.host, "Finish visit").disabled).toBe(false);
    r.unmount();
    // 57 min is over 56.43: reason needed. (Rounding the allowed time to 51 would make the line 56.0 and wrongly ask at 56.)
    window.localStorage.clear(); document.body.innerHTML = ""; __mock.reset(); __mock.setHomeCount(7);
    r = await realVisitToVisitPhase();
    await advance(57);
    for (let i = 0; i < 5; i++) await click(r.host, "Next step");
    await click(r.host, "Take departure photo"); await click(r.host, "Record departure");
    expect(byTid(r.host, "reason-picker")).toBeTruthy();
    await act(async () => { r.host.querySelector('input[value="staff_shortage"]').click(); }); await flush();
    await click(r.host, "Finish visit");
    expect(visitCalls("visitSaveOverrunReason")[0].args.allowedMinutes).toBeCloseTo(360 / 7, 6); // exact, not 51
    r.unmount();
  });
});
