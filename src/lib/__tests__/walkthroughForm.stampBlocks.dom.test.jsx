// @vitest-environment jsdom
// "guided false or absent = the form behaves exactly as today" (Troy's answer 4 to the Stamp chat, 2026-12-03).
//
// The arrival and departure steps of WalkthroughForm are rendered here, step by step, with the walkthrough API mocked. Every
// stage's HTML is compared with `fixtures/walkthroughStampBaseline.json`, which was captured from the form AS IT WAS on
// claude/overseer-portal-pr-b (fa7b7fcf) BEFORE the Stamp chat changed it. So the proof is a byte comparison with the old form, not
// with a description of it. To regenerate after an INTENDED change to those steps:
//   STAMP_CAPTURE=1 npx vitest run src/lib/__tests__/walkthroughForm.stampBlocks.dom.test.jsx
// and review the diff of the JSON file.
//
// The same steps are also driven with `guided` true to show the new controls appear only then.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import React from "react";
import fs from "node:fs";
import path from "node:path";
import { createRoot } from "react-dom/client";
import { act } from "react-dom/test-utils";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
// Added when #1387 was rebased onto main: main's WalkthroughForm reads the signed-in login (useAuth) and the phone width (useIsMobile -> matchMedia).
window.matchMedia = window.matchMedia || ((q) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} }));
vi.mock("@/api/base44Client", () => ({ base44: { entities: { Room: { filter: async () => [] } } } }));
vi.mock("@/lib/AuthContext", () => ({ useAuth: () => ({ user: { id: "user-test-1" }, actualUser: { id: "user-test-1" } }) }));

// The two Slice 1 stamp functions are reached through stampApi's own supabase.rpc (the seam), so they are stood in for here by api.stampArrival /
// api.stampDeparture behind the mocked rpc. api.visitGet is what the guided form reads on resume.
const api = vi.hoisted(() => ({
  stampArrival: null, stampDeparture: null, walkthroughStart: null, visitGet: null, rpc: null, portalVisitGet: null, setReason: null, order: [],
}));
vi.mock("@/lib/supabaseClient", () => ({ supabase: { rpc: (...a) => api.rpc(...a) } }));
vi.mock("@/hooks/useOverseerAccess", () => ({ useOverseerAccess: () => ({ loading: false, access: { ok: true, is_overseer: true } }) }));
vi.mock("@/lib/overseerPortalApi", () => {
  api.stampArrival = vi.fn(async () => ({ ok: true, arrival_at: "2026-12-07T17:05:00Z" }));
  api.stampDeparture = vi.fn(async () => ({ ok: true, departure_at: "2026-12-07T19:40:00Z" }));
  api.walkthroughStart = vi.fn(async () => ({ ok: true, walkthrough: { id: "wt-1", status: "draft", arrival_at: null, departure_at: null } }));
  return {
    walkthroughItemsList: vi.fn(async () => ({ ok: true, items: [] })),
    walkthroughStart: (...a) => api.walkthroughStart(...a),
    // stampApi now calls main's stampArrival / stampDeparture for the plain photo stamp; the same stand-ins as before.
    stampArrival: (...a) => api.stampArrival(...a),
    stampDeparture: (...a) => api.stampDeparture(...a),
    // The departure step reads the visit (#1421's over-time check): not over time here, so no reason box.
    visitGet: (...a) => api.portalVisitGet(...a),
    visitSetOverReason: (...a) => api.setReason(...a),
    saveAnswers: vi.fn(async () => ({ ok: true })),
    setWalkthroughFixPlan: async () => ({ ok: true, saved: 0, extras: 0 }), submitWalkthrough: vi.fn(async () => ({ ok: true })),
    newClientKey: () => "client-key-1",
    photoUrl: vi.fn(async () => ({ ok: false })),
    uploadWalkthroughPhoto: vi.fn(async () => ({ ok: true, path: "wt-1/photo-1.jpg" })),
  };
});

import WalkthroughForm from "@/components/overseer/WalkthroughForm";
import { __setStampApiForTests } from "@/lib/stampApi";
import { STAMP_PHOTO_NOTE } from "@/lib/stampLogic";

const FIXTURE = path.resolve(process.cwd(), "src/lib/__tests__/fixtures/walkthroughStampBaseline.json");

let root, host;
// Main's form shows "Saved on this phone <clock time>"; the time is masked so the byte comparison does not depend on when the test runs.
const html = () => host.innerHTML.replace(/(Saved on this phone )[^<]*/g, "$1<TIME>");
async function mount(props = {}) {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => { root.render(<WalkthroughForm sectionsStartOpen facilityId="f-1" isPractice={false} {...props} />); });
  await act(async () => {});
}
const button = (text) => [...host.querySelectorAll("button")].find((b) => b.textContent.trim() === text);
async function click(text) {
  const b = button(text);
  if (!b) throw new Error(`no button "${text}" in: ${host.innerHTML}`);
  await act(async () => { b.click(); });
  await act(async () => {});
}
async function takePhoto() {
  const input = host.querySelector('input[type="file"]');
  Object.defineProperty(input, "files", { value: [new File(["x"], "a.jpg", { type: "image/jpeg" })], configurable: true });
  await act(async () => { input.dispatchEvent(new Event("change", { bubbles: true })); });
  await act(async () => {});
}

beforeEach(() => {
  localStorage.clear(); // the typed skip reason is kept per walkthrough and kind
  api.stampArrival.mockClear(); api.stampDeparture.mockClear();
  api.stampArrival.mockImplementation(async () => ({ ok: true, arrival_at: "2026-12-07T17:05:00Z" }));
  api.stampDeparture.mockImplementation(async () => ({ ok: true, departure_at: "2026-12-07T19:40:00Z" }));
  api.order = [];
  api.portalVisitGet = vi.fn(async () => ({ ok: true, practice: false, visit: { enforce: true, over: false, closed: false, no_checkout: false } }));
  api.setReason = vi.fn(async () => { api.order.push("reason"); return { ok: true }; });
  api.visitGet = vi.fn(async () => ({ ok: false, code: "no_visit", error: "There is no visit yet." }));
  api.rpc = vi.fn(async (name, args) => {
    if (name === "walkthrough_stamp_arrival") return { data: await api.stampArrival(args.p_walkthrough_id, args.p_photo_path), error: null };
    if (name === "walkthrough_stamp_departure") return { data: await api.stampDeparture(args.p_walkthrough_id, args.p_photo_path), error: null };
    if (name === "visit_get") return { data: await api.visitGet(args.p_walkthrough_id), error: null };
    return { data: null, error: { code: "42883", message: "does not exist" } };
  });
});
afterEach(() => {
  if (root) act(() => root.unmount()); if (host) host.remove(); root = host = null;
  Object.defineProperty(globalThis.navigator, "geolocation", { value: undefined, configurable: true });
});

/** Walks the form through both stamp steps and returns the HTML at each stage. */
async function walk(props = {}) {
  const out = {};
  await mount(props);
  await click("Start");
  out.arrival_step = html();
  await takePhoto();
  out.arrival_photo_taken = html();
  api.stampArrival.mockImplementationOnce(async () => ({ ok: false, error: "The arrival photo is missing or not valid." }));
  await click("Record arrival");
  out.arrival_refused = html();
  await click("Record arrival");
  out.arrival_recorded = html();
  await click("Continue");
  await click("Continue to departure");
  out.departure_step = html();
  await takePhoto();
  out.departure_photo_taken = html();
  await click("Record departure");
  out.departure_recorded = html();
  return out;
}

describe("WalkthroughForm arrival and departure steps with guided false or absent", () => {
  it("renders every stage byte for byte as the form did before the Stamp chat's change", async () => {
    const got = await walk();
    if (process.env.STAMP_CAPTURE) {
      fs.mkdirSync(path.dirname(FIXTURE), { recursive: true });
      fs.writeFileSync(FIXTURE, JSON.stringify(got, null, 2) + "\n");
      return;
    }
    const baseline = JSON.parse(fs.readFileSync(FIXTURE, "utf8"));
    expect(Object.keys(got)).toEqual(Object.keys(baseline));
    for (const k of Object.keys(baseline)) expect(got[k], `stage ${k}`).toBe(baseline[k]);
  });

  it("an explicit guided={false} renders the same as no prop at all", async () => {
    if (process.env.STAMP_CAPTURE) return;
    const baseline = JSON.parse(fs.readFileSync(FIXTURE, "utf8"));
    const got = await walk({ guided: false });
    for (const k of Object.keys(baseline)) expect(got[k], `stage ${k}`).toBe(baseline[k]);
  });

  it("makes the same two stamp calls with the same arguments as before, and nothing else (no location request)", async () => {
    if (process.env.STAMP_CAPTURE) return;
    const geo = { getCurrentPosition: vi.fn() };
    Object.defineProperty(globalThis.navigator, "geolocation", { value: geo, configurable: true });
    await walk();
    expect(api.stampArrival).toHaveBeenCalledWith("wt-1", "wt-1/photo-1.jpg");
    expect(api.stampDeparture).toHaveBeenCalledWith("wt-1", "wt-1/photo-1.jpg");
    expect(geo.getCurrentPosition).not.toHaveBeenCalled();
  });

  it("has no skip control and no location line in either step", async () => {
    if (process.env.STAMP_CAPTURE) return;
    const got = await walk();
    for (const html of Object.values(got)) {
      expect(html).not.toMatch(/skip/i);
      expect(html).not.toMatch(/location/i);
    }
  });
});

describe("WalkthroughForm with guided true (the new controls are there, and onStateChange reports the stamps)", () => {
  let restore, skipSpy, locSpy;
  beforeEach(() => {
    skipSpy = vi.fn(async () => ({ ok: true, at: "2026-12-07T17:05:00Z" }));
    locSpy = vi.fn(async () => ({ ok: true }));
    restore = __setStampApiForTests({ skipStamp: skipSpy, saveLocation: locSpy });
    Object.defineProperty(globalThis.navigator, "geolocation", {
      value: { getCurrentPosition: (ok) => ok({ coords: { latitude: 38.5, longitude: -121.4, accuracy: 12 } }) }, configurable: true,
    });
  });
  afterEach(() => restore());

  it("the arrival step shows the front-door note, the location line and the skip control", async () => {
    if (process.env.STAMP_CAPTURE) return;
    await mount({ guided: true });
    await click("Start");
    expect(host.textContent).toContain(STAMP_PHOTO_NOTE);
    expect(host.textContent).toContain("Your location is saved with this photo.");
    expect(button("Skip the photo")).toBeTruthy();
  });

  it("a photo arrival reports { at, photo, location } through onStateChange, and the form carries on as before", async () => {
    if (process.env.STAMP_CAPTURE) return;
    const onStateChange = vi.fn();
    await mount({ guided: true, onStateChange });
    expect(onStateChange.mock.calls[0][0]).toEqual({
      arrival: { at: null, photo: null, location: null }, departure: { at: null, photo: null, location: null },
    });
    await click("Start");
    await takePhoto();
    await click("Record arrival");
    expect(onStateChange).toHaveBeenLastCalledWith({
      arrival: { at: "2026-12-07T17:05:00Z", photo: "saved", location: "saved" },
      departure: { at: null, photo: null, location: null },
    });
    expect(host.textContent).toContain("arrived");
    await click("Continue");
    expect(button("Continue to departure")).toBeTruthy();
  });

  it("a skipped arrival (reason typed) stamps through the skip call, not the photo call, and the form moves on", async () => {
    if (process.env.STAMP_CAPTURE) return;
    const onStateChange = vi.fn();
    await mount({ guided: true, onStateChange });
    await click("Start");
    await click("Skip the photo");
    const el = host.querySelector("textarea");
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set.call(el, "Front door is being repainted");
    await act(async () => { el.dispatchEvent(new Event("input", { bubbles: true })); });
    await click("Record arrival without photo");
    expect(skipSpy).toHaveBeenCalledWith("arrival", "wt-1", "Front door is being repainted");
    expect(api.stampArrival).not.toHaveBeenCalled();
    expect(onStateChange.mock.lastCall[0].arrival).toEqual({ at: "2026-12-07T17:05:00Z", photo: "skipped", location: "saved" });
    expect(host.textContent).toContain("arrived");
    await click("Continue");
    expect(button("Continue to departure")).toBeTruthy();
  });

  it("a departure skip answered no_visit (arrival stamped before the visit migration) shows the sentence on the form's single error line and the form stays on the departure step", async () => {
    if (process.env.STAMP_CAPTURE) return;
    restore(); // the real seam; api.rpc stands in for the database
    const SENTENCE = "There is no visit yet. (stand-in sentence)";
    await mount({ guided: true });
    await click("Start");
    await takePhoto();
    await click("Record arrival");
    await click("Continue");
    await click("Continue to departure");
    const orig = api.rpc;
    api.rpc = vi.fn(async (name, args) => (
      name === "visit_skip_departure" ? { data: { ok: false, code: "no_visit", error: SENTENCE }, error: null } : orig(name, args)
    ));
    await click("Skip the photo");
    const el = host.querySelector("textarea");
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set.call(el, "Phone had no signal at the door");
    await act(async () => { el.dispatchEvent(new Event("input", { bubbles: true })); });
    await click("Record departure without photo");
    expect([...host.querySelectorAll('[role="alert"]')].map((a) => a.textContent)).toEqual([SENTENCE]);
    expect(api.rpc.mock.calls.filter((c) => c[0] === "visit_skip_departure")).toHaveLength(1);
    expect(host.textContent).not.toContain("departed");
    expect(button("Review")).toBeUndefined();
  });

  it("the departure step is guided too, and a departure stamp error shows on the form's single error line, unchanged", async () => {
    if (process.env.STAMP_CAPTURE) return;
    await mount({ guided: true });
    await click("Start");
    await takePhoto();
    await click("Record arrival");
    await click("Continue");
    await click("Continue to departure");
    expect(host.textContent).toContain(STAMP_PHOTO_NOTE);
    expect(button("Skip the photo")).toBeTruthy();
    await takePhoto();
    api.stampDeparture.mockImplementationOnce(async () => ({ ok: false, error: "Give the reason this visit ran over." }));
    await click("Record departure");
    const alerts = [...host.querySelectorAll('[role="alert"]')].map((a) => a.textContent);
    expect(alerts).toEqual(["Give the reason this visit ran over."]);
  });
});

describe("#1421's over-time reason survives in the guided form", () => {
  it("over time: the panel shows above Record departure, the button waits for a complete reason, and the reason is stored BEFORE the stamp", async () => {
    if (process.env.STAMP_CAPTURE) return;
    api.portalVisitGet.mockImplementation(async () => ({ ok: true, practice: false, visit: { enforce: true, over: true, closed: false, no_checkout: false, reason_code: null, reason_text: null } }));
    api.stampDeparture.mockImplementation(async () => { api.order.push("stamp"); return { ok: true, departure_at: "2026-12-07T19:40:00Z" }; });
    await mount({ guided: true });
    await click("Start");
    await takePhoto();
    await click("Record arrival");
    await click("Continue");
    await click("Continue to departure");
    await takePhoto();
    expect(host.querySelector('[data-testid="over-reason-panel"]')).toBeTruthy();
    expect(button("Record departure").disabled).toBe(true); // photo taken, reason not given
    const radio = host.querySelector('input[type="radio"][value="staff_shortage"]');
    await act(async () => { radio.click(); });
    const ta = host.querySelector("#over-reason-text");
    const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(ta), "value").set;
    await act(async () => { setter.call(ta, "abcd".repeat(5)); ta.dispatchEvent(new Event("input", { bubbles: true })); });
    expect(button("Record departure").disabled).toBe(false);
    await click("Record departure");
    expect(api.order).toEqual(["reason", "stamp"]);
    expect(api.setReason).toHaveBeenCalledWith("wt-1", "staff_shortage", "abcd".repeat(5));
  });
});

describe("resume: a guided form that opens a walkthrough already stamped reads how it was stamped (visit_get)", () => {
  const stamped = (extra = {}) => ({ ok: true, walkthrough: { id: "wt-1", status: "draft", arrival_at: "2026-12-07T17:05:00Z", departure_at: null, ...extra } });
  const visit = (v) => ({ ok: true, practice: false, visit: v });
  beforeEach(() => {
    Object.defineProperty(globalThis.navigator, "geolocation", { value: undefined, configurable: true });
  });

  it("guided: photo and location come from visit_get, not null", async () => {
    if (process.env.STAMP_CAPTURE) return;
    api.walkthroughStart.mockResolvedValueOnce(stamped());
    api.visitGet.mockResolvedValueOnce(visit({
      arrival_at: "2026-12-07T17:05:00Z", arrival_skipped: true, arrival_location: { result: "location_off" },
      departure_at: null, departure_skipped: false, departure_location: null,
    }));
    const onStateChange = vi.fn();
    await mount({ guided: true, onStateChange });
    await click("Start");
    await act(async () => {});
    expect(api.rpc).toHaveBeenCalledWith("visit_get", { p_walkthrough_id: "wt-1" });
    expect(onStateChange.mock.lastCall[0].arrival).toEqual({ at: "2026-12-07T17:05:00Z", photo: "skipped", location: "location_off" });
    expect(onStateChange.mock.lastCall[0].departure).toEqual({ at: null, photo: null, location: null });
  });

  it("guided, a photo stamp with a saved location resumes as saved / saved", async () => {
    if (process.env.STAMP_CAPTURE) return;
    api.walkthroughStart.mockResolvedValueOnce(stamped());
    api.visitGet.mockResolvedValueOnce(visit({
      arrival_at: "2026-12-07T17:05:00Z", arrival_skipped: false, arrival_location: { result: "saved", lat: 1, lng: 2, accuracy_m: 5 },
    }));
    const onStateChange = vi.fn();
    await mount({ guided: true, onStateChange });
    await click("Start");
    await act(async () => {});
    expect(onStateChange.mock.lastCall[0].arrival).toEqual({ at: "2026-12-07T17:05:00Z", photo: "saved", location: "saved" });
  });

  it("guided, but visit_get has nothing to say (Practice, an old walkthrough, a failed read): the form still opens and photo/location stay null", async () => {
    if (process.env.STAMP_CAPTURE) return;
    api.walkthroughStart.mockResolvedValueOnce(stamped());
    api.visitGet.mockResolvedValueOnce({ ok: true, practice: true });
    const onStateChange = vi.fn();
    await mount({ guided: true, onStateChange });
    await click("Start");
    await act(async () => {});
    expect(onStateChange.mock.lastCall[0].arrival).toEqual({ at: "2026-12-07T17:05:00Z", photo: null, location: null });
    expect(host.textContent).toContain("arrived");
  });

  it("guided, a walkthrough with nothing stamped yet makes no visit_get call", async () => {
    if (process.env.STAMP_CAPTURE) return;
    await mount({ guided: true });
    await click("Start");
    expect(api.rpc).not.toHaveBeenCalledWith("visit_get", expect.anything());
  });

  it("NOT guided: the same resumed walkthrough makes no visit_get call at all, and renders as today", async () => {
    if (process.env.STAMP_CAPTURE) return;
    api.walkthroughStart.mockResolvedValueOnce(stamped());
    await mount();
    await click("Start");
    await act(async () => {});
    expect(api.rpc).not.toHaveBeenCalledWith("visit_get", expect.anything());
    expect(host.innerHTML).not.toMatch(/skip/i);
  });
});
