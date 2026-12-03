// @vitest-environment jsdom
// GuidedVisit with the REAL WalkthroughItemRow, PersonRows and useWalkthroughAnswers (Rows chat), the real StampPanel (Stamp chat) and the real visitLogic/visitApi mock.
// Mocked: the overseer RPC layer, the access hook and PhotoCapture (a button that "takes" a photo).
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
vi.mock("@/lib/overseerPortalApi", () => {
  const log = (name, args) => rpc.calls.push({ name, args, seq: __mock.tick() });
  const fail = (name) => { if (rpc.failNext !== name) return null; const error = rpc.failMessage || "Not available yet."; rpc.failNext = null; rpc.failMessage = null; return { ok: false, error }; };
  return {
    newClientKey: () => "client-key-1",
    walkthroughItemsList: async () => { log("walkthroughItemsList"); return { ok: true, items: [
      { id: "i1", label: "Smoke alarm", section: "safety", section_label: "Safety", sort: 1, photo_requirement: "optional" },
      { id: "p1", label: "Call button within reach", section: "safety", section_label: "Safety", sort: 2, photo_requirement: "optional", per_resident: true },
    ] }; },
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
import { __mock } from "./visitApiMock";

const FA = "11111111-1111-4111-8111-111111111111";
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


const nameBox = (h, n = 1) => h.querySelector(`input[aria-label="First name or room (person ${n})"]`);
const rowEls = (h) => [...h.querySelectorAll("[data-row-key]")];
async function typeIn(input, value) {
  await act(async () => {
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
    set.call(input, value); input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await flush();
}
async function answerRow(row, label) {
  const b = [...row.querySelectorAll("button")].find((x) => x.textContent.trim() === label);
  await act(async () => { b.click(); }); await flush();
}
const realWait = (ms) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });
const draft = () => JSON.parse(window.localStorage.getItem("overseer-walkthrough-draft:client-key-1") || "null");
const countsText = (h) => text(byTid(h, "review-counts"));

async function toItems() {
  const r = await realVisitToVisitPhase();
  await click(r.host, "Next step"); // step 2: the walkthrough items
  return r;
}

describe("per-person rows inside the guided visit", () => {
  it("add a person: 'Add another person' lists a row, the name and answer are saved with the person's name", async () => {
    const r = await toItems();
    expect(byTid(r.host, "person-rows-empty")).toBeTruthy(); // the person item starts with nobody listed
    await click(r.host, "Add another person");
    expect(rowEls(r.host)).toHaveLength(1);
    await typeIn(nameBox(r.host), "Ana");
    await answerRow(rowEls(r.host)[0], "Met");
    await realWait(900);
    const sent = rpc.calls.filter((c) => c.name === "saveAnswers");
    expect(sent).toHaveLength(1);
    expect(sent[0].args[1]).toEqual([expect.objectContaining({ item_id: "p1", resident_label: "Ana", status: "met" })]);
    expect(text(r.host)).toContain("Saved");
    expect(text(r.host)).not.toContain("Will retry");
    r.unmount();
  });
  it("two people on one item are two rows with their own answers", async () => {
    const r = await toItems();
    await click(r.host, "Add another person"); await typeIn(nameBox(r.host, 1), "Ana"); await answerRow(rowEls(r.host)[0], "Met");
    await click(r.host, "Add another person"); await typeIn(nameBox(r.host, 2), "Ben"); await answerRow(rowEls(r.host)[1], "Not met");
    await realWait(900);
    const labels = rpc.calls.filter((c) => c.name === "saveAnswers").flatMap((c) => c.args[1]).map((a) => `${a.resident_label}:${a.status}`);
    expect(labels).toEqual(expect.arrayContaining(["Ana:met", "Ben:not_met"]));
    r.unmount();
  });
  it("a reload restores the draft: names and answers typed before the reload are back, with nothing sent", async () => {
    let r = await toItems();
    await click(r.host, "Add another person"); await typeIn(nameBox(r.host), "Ana"); await answerRow(rowEls(r.host)[0], "Not met");
    await act(async () => { byTid(r.host, "item-i1")?.click(); });
    const sentBefore = rpc.calls.filter((c) => c.name === "saveAnswers").length;
    expect(draft().answers).toBeTruthy(); // written at once, before any save
    r.unmount(); // before the 800 ms autosave
    expect(rpc.calls.filter((c) => c.name === "saveAnswers").length).toBe(sentBefore);
    rpc.startArrival = new Date(T0).toISOString();
    r = await mount(); await flush(); await flush();
    expect(text(byTid(r.host, "step-title"))).toContain("Step 2 of 5"); // the server says step 1 ended, so step 2
    expect(nameBox(r.host).value).toBe("Ana");
    const pressed = [...rowEls(r.host)[0].querySelectorAll("button[aria-pressed='true']")].map((b) => b.textContent.trim());
    expect(pressed).toEqual(["Not met"]);
    r.unmount();
  });
  it("the draft is discarded when the walkthrough is sent", async () => {
    const r = await toItems();
    await click(r.host, "Add another person"); await typeIn(nameBox(r.host), "Ana"); await answerRow(rowEls(r.host)[0], "Met");
    await act(async () => { rowEls(r.host); });
    for (let i = 0; i < 4; i++) await click(r.host, "Next step");
    await click(r.host, "Take departure photo"); await click(r.host, "Record departure");
    expect(draft()).not.toBeNull();
    await click(r.host, "Finish visit");
    expect(rpc.calls.map((c) => c.name)).toContain("submitWalkthrough");
    expect(draft()).toBeNull();
    r.unmount();
  });
  it("per-person rows count in the review: each person is one answer; a person item with nobody listed is one unanswered item", async () => {
    const r = await toItems();
    await click(r.host, "Add another person"); await typeIn(nameBox(r.host, 1), "Ana"); await answerRow(rowEls(r.host)[0], "Met");
    await click(r.host, "Add another person"); await typeIn(nameBox(r.host, 2), "Ben"); await answerRow(rowEls(r.host)[1], "Not met");
    for (let i = 0; i < 3; i++) await click(r.host, "Next step"); // to step 5, which shows the counts
    const t = countsText(r.host);
    expect(t).toContain("Met: 1"); expect(t).toContain("Not met: 1");
    expect(t).toContain("Not answered: 1"); // the ordinary item i1 only; the person item has two answers
    r.unmount();
  });
  it("with nobody listed, the person item counts as one unanswered item and does not block anything", async () => {
    const r = await toItems();
    for (let i = 0; i < 3; i++) await click(r.host, "Next step");
    expect(countsText(r.host)).toContain("Not answered: 2"); // i1 and the empty person item
    expect(byTid(r.host, "walkthrough-items")).toBeNull();
    r.unmount();
  });
  it("a half-typed name is committed on Next step: trimmed, and a second box with the same name joins the first row", async () => {
    const r = await toItems();
    await click(r.host, "Add another person"); await typeIn(nameBox(r.host, 1), "  Ana  "); // typed, never tapped away from
    const typed = Object.values(draft().answers).find((a) => a.item_id === "p1");
    expect(typed.resident_label).toBe("  Ana  "); // not settled yet
    expect(typed.named).toBe(false);
    await click(r.host, "Add another person"); await typeIn(nameBox(r.host, 2), "ana");
    await click(r.host, "Next step");
    const rows = Object.values(draft().answers).filter((a) => a.item_id === "p1");
    expect(rows).toHaveLength(1); // the second ana joined the first row
    expect(rows[0].resident_label.toLowerCase()).toBe("ana"); // which spelling survives is the hook's choice (the later box here)
    expect(rows[0].resident_label).toBe(rows[0].resident_label.trim());
    expect(rows[0].named).toBe(true);
    r.unmount();
  });
});

describe("Practice with the answers hook", () => {
  it("answers (an item and a person) are kept on screen but never sent: no save call even after the autosave delay, and nothing is left on the phone", async () => {
    const r = await mount({ facilityId: null, isPractice: true });
    await click(r.host, "Start visit"); await click(r.host, "Start practice clock");
    await click(r.host, "Next step");
    await click(r.host, "Add another person"); await typeIn(nameBox(r.host), "Ana"); await answerRow(rowEls(r.host)[0], "Met");
    await act(async () => { byTid(r.host, "item-i1")?.click(); });
    await realWait(900);
    expect(rpc.calls.filter((c) => c.name === "saveAnswers")).toEqual([]);
    expect(rowEls(r.host)).toHaveLength(1);
    // persistDraft is false in Practice: the hook never writes the on-phone draft, so the phone is empty WHILE the screen is open, not only after it closes.
    expect(window.localStorage.length).toBe(0);
    r.unmount();
    expect(window.localStorage.length).toBe(0);
  });
});

describe("StampPanel at arrival and check-out (guided)", () => {
  it("arrival and departure are StampPanel's: the skip control and the location line are there, and the stamp goes through the real call with the walkthrough id and path", async () => {
    const r = await mount();
    await click(r.host, "Start visit");
    expect(text(r.host)).toContain("Your location is saved with this photo."); // guided wording (the photo note itself is drawn by PhotoCapture, mocked here)
    expect(button(r.host, "Skip the photo")).toBeTruthy();
    await click(r.host, "Take arrival photo"); await click(r.host, "Record arrival");
    expect(rpc.calls.find((c) => c.name === "stampArrival").args).toEqual(["w1", "w/p.jpg"]);
    expect(byTid(r.host, "visit-clock")).toBeTruthy();
    r.unmount();
  });
  it("Practice shows no StampPanel: no photo, no skip, no stamp", async () => {
    const r = await mount({ facilityId: null, isPractice: true });
    await click(r.host, "Start visit");
    expect(button(r.host, "Skip the photo")).toBeUndefined();
    expect(button(r.host, "Take arrival photo")).toBeUndefined();
    r.unmount();
  });
});
