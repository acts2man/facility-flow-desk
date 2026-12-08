// @vitest-environment jsdom
// GuidedVisit driven as a user would: the real component and the real visitLogic, with the database stood in for by visitApiMock.js.
// Mocked: the overseer RPC layer (walkthrough start / stamps / answers), the access hook, PhotoCapture (a button that "takes" a photo) and the
// checklist rows (one button per item). WalkthroughForm is a marker, so a hand-off to the plain checklist can be seen.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import React from "react";
import { createRoot } from "react-dom/client";
import { act } from "react-dom/test-utils";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
window.matchMedia = window.matchMedia || ((q) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} }));

const T0 = Date.UTC(2026, 11, 8, 17, 0, 0);
const USER = "99999999-9999-4999-8999-999999999999";
const FA = "11111111-1111-4111-8111-111111111111";
const rpc = vi.hoisted(() => ({ calls: [], startArrival: null, startDeparture: null, departRefusal: null, failNext: null }));

vi.mock("@/lib/visitApi", () => import("./visitApiMock"));
vi.mock("@/lib/AuthContext", () => ({ useAuth: () => ({ user: { id: USER }, actualUser: { id: USER } }) }));
vi.mock("@/hooks/useOverseerAccess", () => ({ useOverseerAccess: () => ({ loading: false, access: { portal_open: true, is_overseer: true } }) }));
vi.mock("@/lib/dateLA", async (orig) => ({ ...(await orig()), todayLA: () => "2026-12-08" }));
vi.mock("@/components/overseer/PhotoCapture", () => ({
  default: ({ onChange, label, disabled, paths }) => <button type="button" disabled={disabled} onClick={() => onChange(["w1/p.jpg"])}>{paths?.length ? "photo taken" : label}</button>,
}));
vi.mock("@/components/overseer/WalkthroughItemRow", () => ({
  default: ({ item, onChange }) => <button type="button" data-testid={`item-${item.id}`} onClick={() => onChange({ status: "met" })}>{item.label}</button>,
}));
vi.mock("@/components/overseer/WalkthroughForm", () => ({ default: (p) => <div data-testid="plain-form" data-practice={String(!!p.isPractice)} /> }));
vi.mock("@/lib/overseerPortalApi", () => {
  const log = (name, args) => rpc.calls.push({ name, args, seq: __mock.tick() });
  const fail = (name) => { if (rpc.failNext !== name) return null; rpc.failNext = null; return { ok: false, error: "Not available yet." }; };
  return {
    newClientKey: () => "client-key-1",
    walkthroughItemsList: async () => ({ ok: true, items: [{ id: "i1", label: "Smoke alarm", section: "safety", section_label: "Safety", sort: 1, photo_requirement: "optional" }] }),
    walkthroughStart: async (...a) => {
      log("walkthroughStart", a);
      if (a[0] == null) { __mock.markPractice("wp1"); return { ok: true, walkthrough: { id: "wp1", status: "draft", is_practice: true, arrival_at: null, departure_at: null } }; }
      if (rpc.startArrival) __mock.onArrival(Date.parse(rpc.startArrival));
      return fail("walkthroughStart") || { ok: true, walkthrough: { id: "w1", status: "draft", arrival_at: rpc.startArrival, departure_at: rpc.startDeparture } };
    },
    stampArrival: async (...a) => {
      log("stampArrival", a);
      if (a[0] === "wp1") return { ok: true, arrival_at: new Date().toISOString() };
      __mock.onArrival(Date.now());
      return { ok: true, arrival_at: new Date().toISOString() };
    },
    stampDeparture: async (...a) => {
      log("stampDeparture", a);
      if (rpc.departRefusal) return { ok: false, error: rpc.departRefusal };
      if (a[0] !== "wp1") __mock.onDeparture(Date.now());
      return { ok: true, departure_at: new Date().toISOString() };
    },
    saveAnswers: async (...a) => { log("saveAnswers", a); return { ok: true }; },
    submitWalkthrough: async (...a) => { log("submitWalkthrough", a); return fail("submitWalkthrough") || { ok: true, tasks_created: 0, urgent_alerts: 0 }; },
  };
});

import GuidedVisit from "@/components/overseer/visit/GuidedVisit";
import * as portalApi from "@/lib/overseerPortalApi";
import { bridgeStampApi } from "./stampApiBridge";
import { __mock } from "./visitApiMock";
import { findWalkthroughDraft } from "@/lib/overseerWalkthroughLogic";

const REAL_TEXT = "Two caregivers called out and I covered the shift.";
const names = () => rpc.calls.map((c) => c.name);
const visitCalls = (n) => __mock.calls().filter((c) => c.name === n);
const text = (h) => h.textContent;
const byTid = (h, id) => h.querySelector(`[data-testid="${id}"]`);
const button = (h, label) => [...h.querySelectorAll("button")].find((b) => b.textContent.trim().startsWith(label));
const bodyButton = (label) => [...document.body.querySelectorAll("button")].find((b) => b.textContent.trim().startsWith(label));

async function flush() { await act(async () => { for (let i = 0; i < 6; i++) await Promise.resolve(); }); }
async function click(h, label) {
  const b = button(h, label);
  if (!b) throw new Error(`no button "${label}" in: ${text(h).slice(0, 400)}`);
  await act(async () => { b.click(); });
  await flush();
}
async function clickEl(el) { await act(async () => { el.click(); }); await flush(); }
async function advance(minutes) { await act(async () => { vi.advanceTimersByTime(minutes * 60000); }); await flush(); }
function setValue(el, value) {
  const proto = el.tagName === "TEXTAREA" ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, "value").set.call(el, value);
}
async function type(el, value) { await act(async () => { setValue(el, value); el.dispatchEvent(new Event("input", { bubbles: true })); }); await flush(); }
async function mount(props = {}) {
  const host = document.createElement("div"); document.body.appendChild(host);
  const root = createRoot(host);
  await act(async () => { root.render(<GuidedVisit facilityId={FA} isPractice={false} careHome={{ name: "Her Home", home_number: "5" }} onDone={vi.fn()} {...props} />); });
  await flush(); await flush();
  return { host, unmount: () => { act(() => root.unmount()); host.remove(); } };
}
async function toVisit(props) {
  const r = await mount(props);
  await click(r.host, "Start visit");
  await click(r.host, "Take arrival photo");
  await click(r.host, "Record arrival");
  return r;
}
async function closeTip() { const g = bodyButton("Got it"); if (g) await clickEl(g); }

let restoreStamp;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
  vi.setSystemTime(T0);
  rpc.calls = []; rpc.startArrival = null; rpc.startDeparture = null; rpc.departRefusal = null; rpc.failNext = null;
  __mock.reset();
  window.localStorage.clear();
  restoreStamp = bridgeStampApi(portalApi);
});
afterEach(() => { restoreStamp(); vi.useRealTimers(); document.body.innerHTML = ""; });

describe("the five steps", () => {
  it("shows the guide minutes (3 homes: 10/45/30/20/15) and the allowed time", async () => {
    const r = await toVisit();
    expect(text(byTid(r.host, "allowed"))).toBe("Allowed: 120 min");
    for (const [i, g] of [10, 45, 30, 20, 15].entries()) expect(text(byTid(r.host, `step-pill-${i + 1}`))).toContain(`(${g} min)`);
    r.unmount();
  });
  it("4 homes: allowed 90, guides 8/34/22/15/11", async () => {
    __mock.set({ homeCount: 4 });
    const r = await toVisit();
    expect(text(byTid(r.host, "allowed"))).toBe("Allowed: 90 min");
    for (const [i, g] of [8, 34, 22, 15, 11].entries()) expect(text(byTid(r.host, `step-pill-${i + 1}`))).toContain(`(${g} min)`);
    r.unmount();
  });
  it("every step opens with its hints popup; Got it closes it and Show tip opens it again", async () => {
    const r = await toVisit();
    expect(byTid(document.body, "hint")).toBeTruthy();
    expect(text(byTid(document.body, "hint"))).toContain("Greet the caregivers");
    await closeTip();
    expect(byTid(document.body, "hint")).toBeNull();
    await click(r.host, "Show tip");
    expect(byTid(document.body, "hint")).toBeTruthy();
    await closeTip();
    await click(r.host, "Next step");
    expect(text(byTid(document.body, "hint"))).toContain("Walk the whole home");
    r.unmount();
  });
  it("Next step saves each step's start and end (steps 1..5 in order) and calls nothing else on the visit: no step task exists", async () => {
    const r = await toVisit();
    await closeTip();
    for (let i = 0; i < 4; i++) { await click(r.host, "Next step"); await closeTip(); }
    await click(r.host, "Next step: check-out");
    expect(visitCalls("visitStepMark").map((c) => `${c.args.action}${c.args.stepNo}`)).toEqual(["start1", "end1", "start2", "end2", "start3", "end3", "start4", "end4", "start5", "end5"]);
    const allowedVisitCalls = new Set(["visitGet", "visitStepsGet", "visitStepMark"]);
    expect(__mock.callNames().filter((n) => !allowedVisitCalls.has(n))).toEqual([]);
    expect(text(r.host)).toContain("Check-out");
    r.unmount();
  });
  it("a step past its guide goes amber and never blocks Next step", async () => {
    const r = await toVisit();
    await closeTip();
    expect(byTid(r.host, "step-card").dataset.state).toBe("ok");
    await advance(11); // the guide is 10
    expect(byTid(r.host, "step-card").dataset.state).toBe("over");
    expect(button(r.host, "Next step").disabled).toBe(false);
    r.unmount();
  });
  it("with no signal the step end is not saved but she still moves on, with a note", async () => {
    const r = await toVisit();
    await closeTip();
    __mock.failAlways("visitStepMark");
    await click(r.host, "Next step");
    expect(text(byTid(r.host, "step-title"))).toContain("Step 2 of 5");
    expect(text(byTid(r.host, "step-note"))).toMatch(/not saved/);
    r.unmount();
  });
});

describe("one clock, active time", () => {
  it("does not run before the arrival photo, runs after it, and stops at the departure photo", async () => {
    const r = await mount();
    expect(byTid(r.host, "visit-clock")).toBeNull();
    await click(r.host, "Start visit");
    await advance(10);
    expect(byTid(r.host, "visit-clock")).toBeNull();
    await click(r.host, "Take arrival photo"); await click(r.host, "Record arrival");
    expect(text(byTid(r.host, "clock-face"))).toBe("0:00");
    await advance(30);
    expect(text(byTid(r.host, "clock-face"))).toBe("30:00");
    await closeTip();
    for (let i = 0; i < 5; i++) await click(r.host, i === 4 ? "Next step: check-out" : "Next step");
    await click(r.host, "Take departure photo"); await click(r.host, "Record departure");
    const stopped = text(byTid(r.host, "clock-face"));
    await advance(45);
    expect(text(byTid(r.host, "clock-face"))).toBe(stopped);
    r.unmount();
  });
  it("the clock shows ACTIVE time: it starts from the database's active minutes, not from wall time", async () => {
    // the visit began 50 minutes ago but 20 of them were an excused pause: the database says 30 active minutes
    rpc.startArrival = new Date(T0 - 50 * 60000).toISOString();
    __mock.set({ activeUs: 30 * 60000000 });
    const r = await mount();
    await click(r.host, "Start visit");
    expect(text(byTid(r.host, "clock-face"))).toBe("30:00");
    r.unmount();
  });
  it("never advances a step by itself", async () => {
    const r = await toVisit();
    await advance(300);
    expect(text(byTid(r.host, "step-title"))).toContain("Step 1 of 5");
    r.unmount();
  });
});

describe("pause and stop", () => {
  async function openPanel(r) { await closeTip(); await click(r.host, "Pause or stop"); }
  async function fillReason(r, code = "other") {
    const radio = r.host.querySelector(`input[name="over-reason"][value="${code}"]`);
    await clickEl(radio);
    await type(r.host.querySelector("#over-reason-text"), REAL_TEXT);
  }
  async function fillNoPhoto(r, id, value = "The front door was locked for repairs.") {
    await click(r.host, "No photo? Write why instead");
    await type(r.host.querySelector(`#${id}-no-photo-text`), value);
  }

  it("is offered on a timed visit, and not before the arrival", async () => {
    const r = await mount();
    expect(byTid(r.host, "pause-or-stop")).toBeNull();
    await click(r.host, "Start visit");
    expect(byTid(r.host, "pause-or-stop")).toBeNull();
    await click(r.host, "Take arrival photo"); await click(r.host, "Record arrival");
    expect(byTid(r.host, "pause-or-stop")).toBeTruthy();
    r.unmount();
  });
  it("needs the pick-list reason AND a typed explanation AND a photo or a typed why-no-photo before it can be sent", async () => {
    const r = await toVisit();
    await openPanel(r);
    const send = () => button(r.host, "Pause the visit");
    expect(send().disabled).toBe(true);
    await clickEl(r.host.querySelector('input[name="over-reason"][value="other"]'));
    expect(send().disabled).toBe(true); // picked, but no explanation
    await type(r.host.querySelector("#over-reason-text"), "x".repeat(25));
    expect(text(byTid(r.host, "over-reason-panel"))).toMatch(/not repeated characters/); // junk text is refused
    expect(send().disabled).toBe(true);
    await type(r.host.querySelector("#over-reason-text"), REAL_TEXT);
    expect(send().disabled).toBe(true); // reason done, evidence missing
    await fillNoPhoto(r, "interrupt-evidence", "too short");
    expect(send().disabled).toBe(true);
    await type(r.host.querySelector("#interrupt-evidence-no-photo-text"), "The front door was locked for repairs.");
    expect(send().disabled).toBe(false);
    r.unmount();
  });
  it("a pause sends visit_interrupt after saving the waiting answers, shows the paused screen, and resumes with evidence", async () => {
    const r = await toVisit();
    await openPanel(r);
    await fillReason(r);
    await click(r.host, "Take photo");
    await click(r.host, "Pause the visit");
    const call = visitCalls("visitInterrupt")[0].args;
    expect(call).toMatchObject({ walkthroughId: "w1", kind: "pause", reasonCode: "other", reasonText: REAL_TEXT, photoPath: "w1/p.jpg", skipReason: null });
    expect(byTid(r.host, "interrupted-screen").dataset.kind).toBe("pause");
    expect(text(byTid(r.host, "clock-interrupted"))).toBe("Clock paused");
    expect(byTid(r.host, "step-card")).toBeNull(); // the checklist is out of reach while paused
    // resume needs a photo or a typed why-no-photo
    expect(button(r.host, "Resume the visit").disabled).toBe(true);
    await click(r.host, "Take photo");
    await click(r.host, "Resume the visit");
    expect(visitCalls("visitResume")[0].args).toMatchObject({ walkthroughId: "w1", photoPath: "w1/p.jpg", skipReason: null });
    expect(byTid(r.host, "interrupted-screen")).toBeNull();
    expect(text(byTid(r.host, "step-title"))).toContain("Step 1 of 5");
    r.unmount();
  });
  it("the pause sends a typed why-no-photo instead of a photo when there is none", async () => {
    const r = await toVisit();
    await openPanel(r);
    await fillReason(r, "licensing_visit");
    await fillNoPhoto(r, "interrupt-evidence");
    await click(r.host, "Pause the visit");
    expect(visitCalls("visitInterrupt")[0].args).toMatchObject({ photoPath: null, skipReason: "The front door was locked for repairs." });
    r.unmount();
  });
  it("a stop shows the stopped screen; after resuming, a second stop cannot be chosen", async () => {
    const r = await toVisit();
    await openPanel(r);
    await clickEl(r.host.querySelector('input[name="interrupt-kind"][value="stop"]'));
    await fillReason(r, "staff_shortage");
    await click(r.host, "Take photo");
    await click(r.host, "Stop the visit");
    expect(visitCalls("visitInterrupt")[0].args.kind).toBe("stop");
    expect(byTid(r.host, "interrupted-screen").dataset.kind).toBe("stop");
    expect(text(r.host)).toContain("Visit stopped");
    await click(r.host, "Take photo");
    await click(r.host, "Resume the visit");
    await closeTip();
    await click(r.host, "Pause or stop");
    expect(r.host.querySelector('input[name="interrupt-kind"][value="stop"]').disabled).toBe(true);
    r.unmount();
  });
  it("the database's refusal is shown in her words and nothing changes", async () => {
    const r = await toVisit();
    await openPanel(r);
    await fillReason(r);
    await click(r.host, "Take photo");
    __mock.failNext("visitInterrupt");
    await click(r.host, "Pause the visit");
    expect(r.host.querySelector('[role="alert"]').textContent).toBe("Not available yet.");
    expect(byTid(r.host, "interrupted-screen")).toBeNull();
    r.unmount();
  });
  it("Next step does NOT advance when the database says a pause is open: it reads the visit and shows the paused screen", async () => {
    const r = await toVisit();
    await closeTip();
    // paused from another phone
    __mock.state().interruption = { id: "int-9", kind: "pause", started_at: new Date().toISOString() };
    await click(r.host, "Next step");
    expect(byTid(r.host, "interrupted-screen")).toBeTruthy();
    expect(__mock.state().steps[1].ended_at).toBeNull();
    expect(__mock.callNames().filter((n) => n === "visitStepMark").length).toBe(2); // start1, and the refused end1: no start of step 2 was tried
    await click(r.host, "Take photo");
    await click(r.host, "Resume the visit");
    expect(text(byTid(r.host, "step-title"))).toContain("Step 1 of 5"); // still on the step she was on
    r.unmount();
  });
  it("reopening a visit that is paused goes straight to the paused screen", async () => {
    rpc.startArrival = new Date(T0 - 10 * 60000).toISOString();
    __mock.set({ interruption: { id: "int-1", kind: "pause", started_at: new Date(T0 - 5 * 60000).toISOString() } });
    window.localStorage.clear();
    const r = await mount();
    await click(r.host, "Start visit");
    expect(byTid(r.host, "interrupted-screen").dataset.kind).toBe("pause");
    r.unmount();
  });
});

describe("over the allowed time at check-out", () => {
  async function toCheckout() {
    const r = await toVisit();
    await closeTip();
    for (let i = 0; i < 5; i++) await click(r.host, i === 4 ? "Next step: check-out" : "Next step");
    return r;
  }
  it("when the server says the visit is over, the reason panel shows and the reason is stored BEFORE the departure is stamped", async () => {
    __mock.set({ over: true });
    const r = await toCheckout();
    expect(byTid(r.host, "over-reason-panel")).toBeTruthy();
    await click(r.host, "Take departure photo");
    await clickEl(r.host.querySelector('input[name="over-reason"][value="staff_shortage"]'));
    await type(r.host.querySelector("#over-reason-text"), REAL_TEXT);
    await click(r.host, "Record departure");
    expect(visitCalls("visitSetOverReason")[0].args).toMatchObject({ walkthroughId: "w1", reasonCode: "staff_shortage", reasonText: REAL_TEXT });
    expect(names()).toContain("stampDeparture");
    r.unmount();
  });
  it("no reason is asked when the visit is not over", async () => {
    const r = await toCheckout();
    expect(byTid(r.host, "over-reason-panel")).toBeNull();
    r.unmount();
  });
  it("Finish visit sends the walkthrough once the departure is recorded, and clears the draft", async () => {
    const r = await toCheckout();
    expect(button(r.host, "Finish visit").disabled).toBe(true);
    await click(r.host, "Take departure photo"); await click(r.host, "Record departure");
    await click(r.host, "Finish visit");
    expect(names()).toContain("submitWalkthrough");
    expect(text(r.host)).toContain("Visit finished");
    expect(findWalkthroughDraft(window.localStorage, { userId: USER, facilityId: FA, isPractice: false, todayYmd: "2026-12-08" })?.draft).toBeFalsy();
    r.unmount();
  });
});

describe("the same draft as the plain checklist", () => {
  it("starting stores the walkthrough id, request key and step in the one draft WalkthroughForm reads", async () => {
    const r = await toVisit();
    await closeTip();
    await click(r.host, "Next step");
    const found = findWalkthroughDraft(window.localStorage, { userId: USER, facilityId: FA, isPractice: false, todayYmd: "2026-12-08" });
    expect(found.draft).toMatchObject({ wtId: "w1", clientKey: "client-key-1", stepIndex: 1, facilityId: FA });
    r.unmount();
  });
  it("answers entered on the walkthrough step are in that draft and are sent before a pause", async () => {
    const r = await toVisit();
    await closeTip();
    await click(r.host, "Next step"); await closeTip();
    await click(r.host, "Smoke alarm");
    const found = findWalkthroughDraft(window.localStorage, { userId: USER, facilityId: FA, isPractice: false, todayYmd: "2026-12-08" });
    expect(found.draft.answers.i1).toMatchObject({ status: "met" });
    await click(r.host, "Pause or stop");
    await clickEl(r.host.querySelector('input[name="over-reason"][value="other"]'));
    await type(r.host.querySelector("#over-reason-text"), REAL_TEXT);
    await click(r.host, "Take photo");
    await click(r.host, "Pause the visit");
    // the waiting answers were sent BEFORE the database was told to pause (it refuses answer saves while a pause is open)
    const saved = rpc.calls.find((c) => c.name === "saveAnswers");
    expect(saved).toBeTruthy();
    expect(saved.seq).toBeLessThan(visitCalls("visitInterrupt")[0].seq);
    r.unmount();
  });
  it("a visit reopened mid-way lands on the first step with no recorded end", async () => {
    rpc.startArrival = new Date(T0 - 20 * 60000).toISOString();
    const iso = new Date(T0 - 10 * 60000).toISOString();
    __mock.set({ steps: { 1: { step_no: 1, started_at: iso, ended_at: iso }, 2: { step_no: 2, started_at: iso, ended_at: iso }, 3: { step_no: 3, started_at: iso, ended_at: null } } });
    const r = await mount();
    await click(r.host, "Start visit");
    expect(text(byTid(r.host, "step-title"))).toContain("Step 3 of 5");
    r.unmount();
  });
});

describe("hand-off to the plain checklist", () => {
  it("an arrival stamped while the switch was off (enforce false) is finished by the plain checklist", async () => {
    rpc.startArrival = new Date(T0 - 10 * 60000).toISOString();
    __mock.set({ enforce: false });
    const r = await mount();
    await click(r.host, "Start visit");
    expect(byTid(r.host, "plain-form")).toBeTruthy();
    expect(__mock.callNames()).not.toContain("visitStepMark");
    r.unmount();
  });
  it("an arrival with no visit row is finished by the plain checklist", async () => {
    rpc.startArrival = new Date(T0 - 10 * 60000).toISOString();
    __mock.set({ noVisit: true });
    const r = await mount();
    await click(r.host, "Start visit");
    expect(byTid(r.host, "plain-form")).toBeTruthy();
    r.unmount();
  });
  it("a visit that arrived with the switch on stays guided", async () => {
    rpc.startArrival = new Date(T0 - 10 * 60000).toISOString();
    const r = await mount();
    await click(r.host, "Start visit");
    expect(byTid(r.host, "plain-form")).toBeNull();
    expect(byTid(r.host, "visit-clock")).toBeTruthy();
    r.unmount();
  });
});

describe("Practice", () => {
  async function toPracticeVisit() {
    const r = await mount({ facilityId: null, isPractice: true });
    await click(r.host, "Start visit");
    await click(r.host, "Take arrival photo");
    await click(r.host, "Record arrival");
    return r;
  }
  it("runs the five steps with no step marks stored", async () => {
    const r = await toPracticeVisit();
    await closeTip();
    await click(r.host, "Next step");
    expect(text(byTid(r.host, "step-title"))).toContain("Step 2 of 5");
    expect(__mock.callNames()).not.toContain("visitStepMark");
    r.unmount();
  });
  it("pause and stop are simulated on the screen: nothing is sent, no photo is asked for, the clock follows the rule", async () => {
    const r = await toPracticeVisit();
    await closeTip();
    await advance(10);
    await click(r.host, "Pause or stop");
    expect(byTid(r.host, "interrupt-practice-note")).toBeTruthy();
    await clickEl(r.host.querySelector('input[name="over-reason"][value="other"]'));
    await type(r.host.querySelector("#over-reason-text"), REAL_TEXT);
    await click(r.host, "Pause the visit");
    expect(__mock.callNames()).not.toContain("visitInterrupt");
    expect(byTid(r.host, "interrupted-screen").dataset.kind).toBe("pause");
    await advance(30); // the pause is excused
    await click(r.host, "Resume the visit");
    expect(__mock.callNames()).not.toContain("visitResume");
    expect(text(byTid(r.host, "clock-face"))).toBe("10:00");
    r.unmount();
  });
  it("a simulated stop takes its time out in full and offers one stop only", async () => {
    const r = await toPracticeVisit();
    await closeTip();
    await advance(5);
    await click(r.host, "Pause or stop");
    await clickEl(r.host.querySelector('input[name="interrupt-kind"][value="stop"]'));
    await clickEl(r.host.querySelector('input[name="over-reason"][value="other"]'));
    await type(r.host.querySelector("#over-reason-text"), REAL_TEXT);
    await click(r.host, "Stop the visit");
    await advance(120);
    await click(r.host, "Resume the visit");
    expect(text(byTid(r.host, "clock-face"))).toBe("5:00");
    await closeTip();
    await click(r.host, "Pause or stop");
    expect(r.host.querySelector('input[name="interrupt-kind"][value="stop"]').disabled).toBe(true);
    r.unmount();
  });
});
