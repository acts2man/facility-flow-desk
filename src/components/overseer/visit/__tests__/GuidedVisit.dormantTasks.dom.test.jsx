// @vitest-environment jsdom
// DORMANT PATH: the step-task closing that is switched off for Monday (CLOSE_STEP_TASKS_ON_NEXT = false, contract V3 line 273: after 12/7).
// Here the constant is forced to true to prove the kept code still behaves as it was specified: close each step except the walkthrough,
// stay on the step if the close fails, close the walkthrough task only after submit. (Block: "NOT IN THIS MIGRATION: step tasks", so these two
// functions have no counterpart in Visit-DB yet.)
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

vi.mock("@/lib/visitLogic", async (orig) => ({ ...(await orig()), CLOSE_STEP_TASKS_ON_NEXT: true }));

import GuidedVisit from "@/components/overseer/visit/GuidedVisit";
import * as portalApi from "@/lib/overseerPortalApi";
import { bridgeStampApi } from "./stampApiBridge";
import { __mock } from "./visitApiMock";
import { CLOSE_STEP_TASKS_ON_NEXT } from "@/lib/visitLogic";

const FA = "11111111-1111-4111-8111-111111111111";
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
  rpc.calls = []; rpc.access = { portal_open: true }; rpc.failNext = null; rpc.startArrival = null; rpc.startDeparture = null; rpc.skewMs = 0; rpc.latencyMs = 0; rpc.reasonCallsAtStamp = null; rpc.failMessage = null;
  __mock.reset();
  window.localStorage.clear();
});
let restoreStampApi;
beforeEach(() => { restoreStampApi = bridgeStampApi(portalApi); });
afterEach(() => { restoreStampApi(); vi.useRealTimers(); document.body.innerHTML = ""; });


describe("dormant: CLOSE_STEP_TASKS_ON_NEXT forced on", () => {
  it("the forced constant is on in this file", () => { expect(CLOSE_STEP_TASKS_ON_NEXT).toBe(true); });
  it("steps 1, 3, 4, 5 close on Next step; step 2 (walkthrough) does not; step times are still saved", async () => {
    const r = await realVisitToVisitPhase();
    await click(r.host, "Next step");
    await click(r.host, "Next step");
    expect(visitCalls("visitCloseStepTask").map((c) => c.args.step)).toEqual([1]);
    await click(r.host, "Next step"); await click(r.host, "Next step"); await click(r.host, "Next step: check-out");
    expect(visitCalls("visitCloseStepTask").map((c) => c.args.step)).toEqual([1, 3, 4, 5]);
    expect(visitCalls("visitCloseWalkthroughTask")).toHaveLength(0);
    expect(visitCalls("visitStepMark").map((c) => `${c.args.action}${c.args.stepNo}`)).toEqual(["start1", "end1", "start2", "end2", "start3", "end3", "start4", "end4", "start5", "end5"]);
    r.unmount();
  });
  it("the walkthrough task closes only after the walkthrough is submitted", async () => {
    const r = await realVisitToVisitPhase();
    for (let i = 0; i < 5; i++) await click(r.host, "Next step");
    await click(r.host, "Take departure photo"); await click(r.host, "Record departure");
    expect(visitCalls("visitCloseWalkthroughTask")).toHaveLength(0);
    await click(r.host, "Finish visit");
    expect(visitCalls("visitCloseWalkthroughTask")).toHaveLength(1);
    expect(text(r.host)).toContain("Visit finished");
    r.unmount();
  });
  it("a failed close keeps her on the step with a 'not closed' message, and a retry works", async () => {
    const r = await realVisitToVisitPhase();
    __mock.failNext("visitCloseStepTask");
    await click(r.host, "Next step");
    expect(text(byTid(r.host, "step-title"))).toContain("Step 1 of 5");
    expect(r.host.querySelector('[role="alert"]').textContent).toMatch(/not closed/);
    await click(r.host, "Next step");
    expect(text(byTid(r.host, "step-title"))).toContain("Step 2 of 5");
    r.unmount();
  });
});
