// @vitest-environment jsdom
// StampPanel and useStampPanel (Stamp chat, SLICE2 contract v1.5 addendum V1; Troy's answers of 2026-12-03).
// The server calls are the seam's (src/lib/stampApi.js): the two real ones are reached through a mocked overseerPortalApi, the two mocks
// are replaced with spies. No network, no database. Real phone location, camera and the permission prompt are NOT exercised here.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import React from "react";
import { createRoot } from "react-dom/client";
import { act } from "react-dom/test-utils";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

// The two Slice 1 stamp functions are reached through the seam's own supabase.rpc; portal.stampArrival / stampDeparture stand in for them.
const portal = vi.hoisted(() => ({ stampArrival: null, stampDeparture: null, rpc: null }));
vi.mock("@/lib/supabaseClient", () => ({ supabase: { rpc: (...a) => portal.rpc(...a) } }));
vi.mock("@/lib/overseerPortalApi", () => ({
  // stampApi now calls main's stampArrival / stampDeparture for the plain photo stamp; they are the same stand-ins as before.
  stampArrival: (...a) => portal.stampArrival(...a),
  stampDeparture: (...a) => portal.stampDeparture(...a),
  photoUrl: vi.fn(async () => ({ ok: false })),
  uploadWalkthroughPhoto: vi.fn(async () => ({ ok: true, path: "wt-1/photo-1.jpg" })),
}));

import StampPanel from "@/components/overseer/StampPanel";
import PhotoCapture from "@/components/overseer/PhotoCapture";
import { __setStampApiForTests } from "@/lib/stampApi";
import { emptyStamps, STAMP_PHOTO_NOTE } from "@/lib/stampLogic";
import { NO_RESIDENT_PHOTO_NOTE } from "@/lib/overseerWalkthroughLogic";

const AT_A = "2026-12-07T17:05:00Z";
const AT_D = "2026-12-07T19:40:00Z";

let root, host, restore, calls, skipSpy, locSpy;
function geo(mode) {
  const waiting = [];
  const g = {
    waiting,
    getCurrentPosition: vi.fn((ok, err) => {
      if (mode === "ok") ok({ coords: { latitude: 38.5, longitude: -121.4, accuracy: 12 } });
      else if (mode === "denied") err({ code: 1 });
      else waiting.push({ ok, err });
    }),
  };
  return g;
}
function Harness({ initial, ...props }) {
  const [value, setValue] = React.useState(initial ?? emptyStamps());
  return <StampPanel {...props} value={value} onChange={(n) => { calls.push(n); setValue((prev) => ({ ...prev, [props.kind]: n[props.kind] })); }} />;
}
async function mount(props) {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => { root.render(<Harness kind="arrival" walkthroughId="wt-1" isPractice={false} guided {...props} />); });
  await act(async () => {});
}
const q = (sel) => host.querySelector(sel);
const text = () => host.textContent;
const button = (t) => [...host.querySelectorAll("button")].find((b) => b.textContent.trim() === t);
async function click(t) {
  const b = button(t);
  if (!b) throw new Error(`no button "${t}" in: ${host.innerHTML}`);
  await act(async () => { b.click(); });
  await act(async () => {});
}
async function takePhoto() {
  const input = q('input[type="file"]');
  Object.defineProperty(input, "files", { value: [new File(["x"], "a.jpg", { type: "image/jpeg" })], configurable: true });
  await act(async () => { input.dispatchEvent(new Event("change", { bubbles: true })); });
  await act(async () => {});
}
async function type(value) {
  const el = q("textarea");
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set.call(el, value);
  await act(async () => { el.dispatchEvent(new Event("input", { bubbles: true })); });
}
const last = () => calls[calls.length - 1];

beforeEach(() => {
  localStorage.clear(); // a typed skip reason is kept per walkthrough and kind; one test's text must not open the next test's skip box
  calls = [];
  portal.stampArrival = vi.fn().mockResolvedValue({ ok: true, arrival_at: AT_A });
  portal.stampDeparture = vi.fn().mockResolvedValue({ ok: true, departure_at: AT_D });
  portal.rpc = vi.fn(async (name, args) => {
    if (name === "walkthrough_stamp_arrival") return { data: await portal.stampArrival(args.p_walkthrough_id, args.p_photo_path), error: null };
    if (name === "walkthrough_stamp_departure") return { data: await portal.stampDeparture(args.p_walkthrough_id, args.p_photo_path), error: null };
    return { data: null, error: { code: "42883", message: "does not exist" } };
  });
  skipSpy = vi.fn(async () => ({ ok: true, at: AT_A }));
  locSpy = vi.fn(async () => ({ ok: true }));
  restore = __setStampApiForTests({ skipStamp: skipSpy, saveLocation: locSpy });
});
afterEach(() => { localStorage.clear(); restore(); if (root) act(() => root.unmount()); if (host) host.remove(); root = host = null; });

describe("guided: wording", () => {
  it("arrival and departure both show the front-door note, the location line and the skip control", async () => {
    for (const kind of ["arrival", "departure"]) {
      await mount({ kind, geolocation: geo("ok") });
      expect(text()).toContain(STAMP_PHOTO_NOTE);
      expect(text()).not.toContain(NO_RESIDENT_PHOTO_NOTE);
      expect(q(`[data-testid="stamp-location-line-${kind}"]`).textContent).toBe("Your location is saved with this photo.");
      expect(button("Skip the photo")).toBeTruthy();
      act(() => root.unmount()); host.remove(); root = host = null;
    }
  });
  it("the skip control disappears once a photo is taken", async () => {
    await mount({ geolocation: geo("ok") });
    await takePhoto();
    expect(button("Skip the photo")).toBeUndefined();
  });
});

describe("guided: photo recorded", () => {
  it("stamps through the real arrival call, reports the server time, then saves the location", async () => {
    const g = geo("ok");
    await mount({ geolocation: g });
    await takePhoto();
    await click("Record arrival");
    expect(portal.stampArrival).toHaveBeenCalledWith("wt-1", "wt-1/photo-1.jpg");
    expect(skipSpy).not.toHaveBeenCalled();
    expect(g.getCurrentPosition).toHaveBeenCalledTimes(1);
    expect(locSpy).toHaveBeenCalledWith("arrival", "wt-1", { status: "saved", lat: 38.5, lng: -121.4, accuracy_m: 12 });
    expect(last().arrival).toEqual({ at: AT_A, photo: "saved", location: "saved" });
    expect(q('[data-testid="stamp-location-status-arrival"]').textContent).toBe("Location saved.");
    expect(text()).toContain("Arrival recorded:");
  });
  it("departure goes through the real departure call and keeps the arrival side as it was", async () => {
    const initial = { arrival: { at: AT_A, photo: "saved", location: "saved" }, departure: { at: null, photo: null, location: null } };
    await mount({ kind: "departure", initial, geolocation: geo("ok") });
    await takePhoto();
    await click("Record departure");
    expect(portal.stampDeparture).toHaveBeenCalledWith("wt-1", "wt-1/photo-1.jpg");
    expect(last().arrival).toEqual(initial.arrival);
    expect(last().departure).toEqual({ at: AT_D, photo: "saved", location: "saved" });
  });
  it("the phone refuses location: 'location_off' is recorded, nothing is blocked", async () => {
    await mount({ geolocation: geo("denied") });
    await takePhoto();
    await click("Record arrival");
    expect(locSpy).toHaveBeenCalledWith("arrival", "wt-1", { status: "location_off" });
    expect(last().arrival).toEqual({ at: AT_A, photo: "saved", location: "location_off" });
    expect(q('[data-testid="stamp-location-status-arrival"]').textContent).toBe("Location off.");
  });
  it("there is no geolocation on this phone: same as refused", async () => {
    await mount({ geolocation: null });
    await takePhoto();
    await click("Record arrival");
    expect(last().arrival.location).toBe("location_off");
  });
  it("a phone that has not answered yet does not hold the stamp up: recorded now, 'Checking location...', answer applied later", async () => {
    const g = geo("hang");
    await mount({ geolocation: g });
    await takePhoto();
    await click("Record arrival");
    expect(last().arrival).toEqual({ at: AT_A, photo: "saved", location: null });
    expect(text()).toContain("Arrival recorded:");
    expect(text()).toContain("Checking location...");
    expect(locSpy).not.toHaveBeenCalled();
    await act(async () => { g.waiting[0].ok({ coords: { latitude: 1, longitude: 2, accuracy: 3 } }); });
    await act(async () => {});
    expect(last().arrival).toEqual({ at: AT_A, photo: "saved", location: "saved" });
  });
  it("a late location answer does not undo the other side", async () => {
    const g = geo("hang");
    const initial = { arrival: emptyStamps().arrival, departure: { at: AT_D, photo: "saved", location: "saved" } };
    await mount({ initial, geolocation: g });
    await takePhoto();
    await click("Record arrival");
    await act(async () => { g.waiting[0].err({ code: 3 }); });
    await act(async () => {});
    expect(last().departure).toEqual(initial.departure);
    expect(last().arrival.location).toBe("location_off");
  });
  it("the location could not be stored: the stamp stands, the location stays null, the screen says so", async () => {
    locSpy.mockResolvedValueOnce({ ok: false, error: "no" });
    await mount({ geolocation: geo("ok") });
    await takePhoto();
    await click("Record arrival");
    expect(last().arrival).toEqual({ at: AT_A, photo: "saved", location: null });
    expect(q('[data-testid="stamp-location-status-arrival"]').textContent).toBe("Your location could not be saved.");
  });
  it("the location is stored only AFTER the matching stamp is accepted (Visit-DB: visit_set_location works after the stamp only)", async () => {
    let release;
    portal.stampArrival.mockImplementationOnce(() => new Promise((r) => { release = () => r({ ok: true, arrival_at: AT_A }); }));
    const g = geo("ok"); // the phone answers at once, long before the stamp does
    await mount({ geolocation: g });
    await takePhoto();
    await click("Record arrival");
    expect(g.getCurrentPosition).toHaveBeenCalledTimes(1);
    expect(locSpy).not.toHaveBeenCalled();
    await act(async () => { release(); });
    await act(async () => {});
    expect(locSpy).toHaveBeenCalledTimes(1);
  });
  it("a refused stamp stores no location at all", async () => {
    portal.stampArrival.mockResolvedValueOnce({ ok: false, error: "The arrival photo is missing or not valid." });
    await mount({ geolocation: geo("ok") });
    await takePhoto();
    await click("Record arrival");
    expect(locSpy).not.toHaveBeenCalled();
  });
  it("a refused stamp shows the server's sentence unchanged and records nothing", async () => {
    portal.stampDeparture.mockResolvedValueOnce({ ok: false, error: "Give the reason this visit ran over, then try again." });
    await mount({ kind: "departure", geolocation: geo("ok") });
    await takePhoto();
    await click("Record departure");
    expect(q('[role="alert"]').textContent).toBe("Give the reason this visit ran over, then try again.");
    expect(calls).toHaveLength(0);
    expect(locSpy).not.toHaveBeenCalled();
    expect(button("Record departure")).toBeTruthy();
  });
  it("two quick presses stamp once", async () => {
    let release;
    portal.stampArrival.mockImplementationOnce(() => new Promise((r) => { release = () => r({ ok: true, arrival_at: AT_A }); }));
    await mount({ geolocation: geo("ok") });
    await takePhoto();
    const b = button("Record arrival");
    await act(async () => { b.click(); b.click(); });
    await act(async () => { release(); });
    await act(async () => {});
    expect(portal.stampArrival).toHaveBeenCalledTimes(1);
  });
});

describe("guided: departure skip when the arrival has no visit row (no_visit), through the real seam", () => {
  const SENTENCE = "There is no visit yet. (stand-in sentence)";
  const arrived = () => ({ ...emptyStamps(), arrival: { at: AT_A, photo: "saved", location: null } });
  it("shows the database's sentence, records nothing, calls nothing else, keeps the typed reason, and lets her try again", async () => {
    restore(); // use the real stampApi (the file's beforeEach had put spies in its place); portal.rpc stands in for the database
    const real = portal.rpc;
    portal.rpc = vi.fn(async (name, args) => (
      name === "visit_skip_departure" ? { data: { ok: false, code: "no_visit", error: SENTENCE }, error: null } : real(name, args)
    ));
    const g = geo("ok");
    await mount({ kind: "departure", initial: arrived(), geolocation: g });
    await click("Skip the photo");
    await type("Phone had no signal at the door");
    await click("Record departure without photo");

    expect(q('[role="alert"]').textContent).toBe(SENTENCE);                      // the sentence reaches the screen unchanged
    expect(calls).toHaveLength(0);                                               // nothing recorded: no onChange at all
    expect(text()).not.toContain("Photo skipped.");
    expect(portal.rpc.mock.calls.map((c) => c[0])).toEqual(["visit_skip_departure"]); // no location store, no stamp, no fallback read
    expect(localStorage.getItem("stamp-skip-reason:wt-1:departure")).toBe("Phone had no signal at the door"); // not saved, so still kept
    expect(button("Record departure without photo").disabled).toBe(false);       // she can try again
  });
});

describe("guided: skipping the photo", () => {
  it("needs 10 characters after trimming; the button stays off until then", async () => {
    await mount({ geolocation: geo("ok") });
    await click("Skip the photo");
    expect(q('[data-testid="stamp-location-line-arrival"]').textContent).toBe("Your location is saved.");
    expect(button("Record arrival without photo").disabled).toBe(true);
    await type("123456789");
    expect(button("Record arrival without photo").disabled).toBe(true);
    await type("   123456789   ");
    expect(button("Record arrival without photo").disabled).toBe(true);
    await type("  1234567890  ");
    expect(button("Record arrival without photo").disabled).toBe(false);
  });
  it("records through the skip call with the trimmed reason, never stamps a photo, and still takes the location", async () => {
    const g = geo("ok");
    await mount({ geolocation: g });
    await click("Skip the photo");
    await type("   No signal at the front door   ");
    await click("Record arrival without photo");
    expect(skipSpy).toHaveBeenCalledWith("arrival", "wt-1", "No signal at the front door");
    expect(portal.stampArrival).not.toHaveBeenCalled();
    expect(g.getCurrentPosition).toHaveBeenCalledTimes(1);
    expect(locSpy).toHaveBeenCalledWith("arrival", "wt-1", expect.objectContaining({ status: "saved" }));
    expect(last().arrival).toEqual({ at: AT_A, photo: "skipped", location: "saved" });
    expect(text()).toContain("Photo skipped.");
    expect(text()).toContain("Arrival recorded:");
  });
  it("the reason box holds at most 500 characters", async () => {
    await mount({ geolocation: geo("ok") });
    await click("Skip the photo");
    expect(q("textarea").getAttribute("maxlength")).toBe("500");
    await type("x".repeat(501));
    expect(button("Record arrival without photo").disabled).toBe(true);
  });
  it("works for departure too", async () => {
    await mount({ kind: "departure", geolocation: geo("ok") });
    await click("Skip the photo");
    await type("The door camera was covered");
    await click("Record departure without photo");
    expect(skipSpy).toHaveBeenCalledWith("departure", "wt-1", "The door camera was covered");
    expect(last().departure.photo).toBe("skipped");
  });
  it("'Take a photo instead' goes back to the photo and clears the reason", async () => {
    await mount({ geolocation: geo("ok") });
    await click("Skip the photo");
    await type("not going to take one");
    await click("Take a photo instead");
    expect(q("textarea")).toBeNull();
    expect(q('input[type="file"]')).toBeTruthy();
    await click("Skip the photo");
    expect(q("textarea").value).toBe("");
  });
  it("a refused skip shows the server's sentence and records nothing", async () => {
    skipSpy.mockResolvedValueOnce({ ok: false, error: "This walkthrough is already submitted." });
    await mount({ geolocation: geo("ok") });
    await click("Skip the photo");
    await type("a reason long enough");
    await click("Record arrival without photo");
    expect(q('[role="alert"]').textContent).toBe("This walkthrough is already submitted.");
    expect(calls).toHaveLength(0);
  });
});

describe("guided: beforeStamp (the form saves answers before the departure stamp)", () => {
  it("a problem stops the stamp, is reported through onError and leaves the panel usable", async () => {
    const onError = vi.fn();
    const beforeStamp = vi.fn().mockResolvedValueOnce("Your answers could not be saved yet. Check your signal and try again.").mockResolvedValueOnce(null);
    await mount({ kind: "departure", geolocation: geo("ok"), beforeStamp, onError });
    await takePhoto();
    await click("Record departure");
    expect(portal.stampDeparture).not.toHaveBeenCalled();
    expect(onError).toHaveBeenLastCalledWith("Your answers could not be saved yet. Check your signal and try again.");
    expect(q('[role="alert"]')).toBeNull(); // onError given: the panel draws no error of its own
    await click("Record departure");
    expect(portal.stampDeparture).toHaveBeenCalledTimes(1);
    expect(last().departure.photo).toBe("saved");
  });
});

describe("Practice", () => {
  it("asks the phone for location but stores nothing, and shows the Practice line", async () => {
    const g = geo("ok");
    await mount({ isPractice: true, geolocation: g });
    expect(q('[data-testid="stamp-location-line-arrival"]').textContent).toBe("Practice: your photo and location are not saved.");
    await takePhoto();
    await click("Record arrival");
    expect(g.getCurrentPosition).toHaveBeenCalledTimes(1);
    expect(locSpy).not.toHaveBeenCalled();
    expect(skipSpy).not.toHaveBeenCalled();
    expect(last().arrival).toEqual({ at: AT_A, photo: "saved", location: null });
    expect(q('[data-testid="stamp-location-status-arrival"]')).toBeNull();
  });
  it("a skip shows, needs the same reason, calls the real skip function, never the location, and keeps the Practice line", async () => {
    const g = geo("ok");
    await mount({ isPractice: true, geolocation: g });
    await click("Skip the photo");
    expect(q('[data-testid="stamp-location-line-arrival"]').textContent).toBe("Practice: your photo and location are not saved.");
    await type("short");
    expect(button("Record arrival without photo").disabled).toBe(true);
    await type("practising the skip");
    await click("Record arrival without photo");
    expect(skipSpy).toHaveBeenCalledWith("arrival", "wt-1", "practising the skip");
    expect(locSpy).not.toHaveBeenCalled();
    expect(portal.stampArrival).not.toHaveBeenCalled();
    expect(g.getCurrentPosition).toHaveBeenCalledTimes(1);
    expect(last().arrival).toEqual({ at: AT_A, photo: "skipped", location: null });
  });
  it("a Practice skip the database refuses (reason too short) shows its sentence and records nothing", async () => {
    skipSpy.mockResolvedValueOnce({ ok: false, code: "reason_too_short", error: "Write at least 10 characters." });
    await mount({ isPractice: true, geolocation: geo("ok") });
    await click("Skip the photo");
    await type("practising the skip");
    await click("Record arrival without photo");
    expect(q('[role="alert"]').textContent).toBe("Write at least 10 characters.");
    expect(calls).toHaveLength(0);
  });
});

describe("guided false or absent: today's behaviour", () => {
  it("no skip control, no location line, no location request, today's wording, and only the photo path", async () => {
    const g = geo("ok");
    await mount({ guided: false, geolocation: g });
    expect(button("Skip the photo")).toBeUndefined();
    expect(q('[data-testid="stamp-location-line-arrival"]')).toBeNull();
    expect(text()).toContain(NO_RESIDENT_PHOTO_NOTE);
    expect(text()).not.toContain(STAMP_PHOTO_NOTE);
    await takePhoto();
    await click("Record arrival");
    expect(portal.stampArrival).toHaveBeenCalledWith("wt-1", "wt-1/photo-1.jpg");
    expect(g.getCurrentPosition).not.toHaveBeenCalled();
    expect(locSpy).not.toHaveBeenCalled();
    expect(last().arrival).toEqual({ at: AT_A, photo: "saved", location: null });
  });
  it("an absent guided prop is the same as false", async () => {
    await mount({ guided: undefined, geolocation: geo("ok") });
    expect(button("Skip the photo")).toBeUndefined();
    expect(text()).toContain(NO_RESIDENT_PHOTO_NOTE);
  });
});

describe("PhotoCapture's new note prop", () => {
  async function renderCapture(props) {
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () => { root.render(<PhotoCapture walkthroughId="wt-1" paths={[]} onChange={() => {}} {...props} />); });
  }
  it("with no note prop it prints today's text, so item photos do not change", async () => {
    await renderCapture({});
    expect(text()).toContain(NO_RESIDENT_PHOTO_NOTE);
  });
  it("with a note prop it prints that text instead", async () => {
    await renderCapture({ note: "Something else." });
    expect(text()).toContain("Something else.");
    expect(text()).not.toContain(NO_RESIDENT_PHOTO_NOTE);
  });
});

// ---------------------------------------------------------------------------------------------------------------------------------
// Phone rules (audit 2026-12-03): tap sizes, and the typed skip reason that survives a closed tab.
// ---------------------------------------------------------------------------------------------------------------------------------
const cls = (el) => el.className.split(/\s+/);

describe("phone rules: tap sizes (guided)", () => {
  it("Record arrival and Record departure are 48px tall (h-12)", async () => {
    for (const [kind, label] of [["arrival", "Record arrival"], ["departure", "Record departure"]]) {
      await mount({ kind, geolocation: geo("ok") });
      expect(cls(button(label))).toContain("h-12");
      act(() => root.unmount()); host.remove(); root = host = null;
    }
  });
  it("the skip-mode Record button is 48px too", async () => {
    await mount({ geolocation: geo("ok") });
    await click("Skip the photo");
    expect(cls(button("Record arrival without photo"))).toContain("h-12");
  });
  it("'Skip the photo' and 'Take a photo instead' are at least 44px (min-h-11)", async () => {
    await mount({ geolocation: geo("ok") });
    expect(cls(button("Skip the photo"))).toContain("min-h-11");
    await click("Skip the photo");
    expect(cls(button("Take a photo instead"))).toContain("min-h-11");
  });
  it("the photo button is 48px and Retake / Remove are 44px targets", async () => {
    await mount({ geolocation: geo("ok") });
    expect(cls(button("Take arrival photo"))).toContain("h-12");
    await takePhoto();
    for (const l of ["Retake photo", "Remove photo"]) {
      expect(cls(q(`button[aria-label="${l}"]`))).toEqual(expect.arrayContaining(["min-h-11", "min-w-11"]));
    }
  });
});

describe("phone rules: NOT guided keeps today's sizes", () => {
  it("no h-12, no min-h-11, no min-w-11 anywhere in either state", async () => {
    await mount({ guided: false });
    expect(host.innerHTML).not.toMatch(/\bh-12\b|min-h-11|min-w-11/);
    await takePhoto();
    expect(host.innerHTML).not.toMatch(/\bh-12\b|min-h-11|min-w-11/);
    await click("Record arrival");
    expect(host.innerHTML).not.toMatch(/\bh-12\b|min-h-11|min-w-11/);
  });
});

describe("typed skip reason survives a closed tab (localStorage, per walkthrough id and kind)", () => {
  const KEY = (wt, kind) => `stamp-skip-reason:${wt}:${kind}`;
  beforeEach(() => { localStorage.clear(); });
  afterEach(() => { localStorage.clear(); vi.restoreAllMocks(); });

  it("what is typed is stored under walkthrough id and kind", async () => {
    await mount({ geolocation: geo("ok") });
    await click("Skip the photo");
    await type("Door was blocked by a delivery");
    expect(localStorage.getItem(KEY("wt-1", "arrival"))).toBe("Door was blocked by a delivery");
    expect(localStorage.length).toBe(1);
  });
  it("arrival and departure, and two walkthroughs, never share an entry", async () => {
    await mount({ kind: "arrival", geolocation: geo("ok") });
    await click("Skip the photo"); await type("arrival reason typed");
    act(() => root.unmount()); host.remove(); root = host = null;
    await mount({ kind: "departure", geolocation: geo("ok") });
    expect(q("textarea")).toBeNull(); // nothing restored for the other kind
    await click("Skip the photo"); await type("departure reason typed");
    act(() => root.unmount()); host.remove(); root = host = null;
    await mount({ kind: "arrival", walkthroughId: "wt-2", geolocation: geo("ok") });
    expect(q("textarea")).toBeNull(); // nothing restored for another walkthrough
    expect(localStorage.getItem(KEY("wt-1", "arrival"))).toBe("arrival reason typed");
    expect(localStorage.getItem(KEY("wt-1", "departure"))).toBe("departure reason typed");
  });
  it("closing the tab and opening the page again brings the text back with the skip box open and Record ready", async () => {
    await mount({ geolocation: geo("ok") });
    await click("Skip the photo"); await type("Front door is being repainted");
    act(() => root.unmount()); host.remove(); root = host = null; // the tab is closed: React state is gone, localStorage stays
    await mount({ geolocation: geo("ok") });
    expect(q("textarea").value).toBe("Front door is being repainted");
    expect(button("Record arrival without photo").disabled).toBe(false);
  });
  it("after the skip is saved the entry is removed and a later visit does not reopen the box", async () => {
    await mount({ geolocation: geo("ok") });
    await click("Skip the photo"); await type("Front door is being repainted");
    await click("Record arrival without photo");
    expect(skipSpy).toHaveBeenCalledWith("arrival", "wt-1", "Front door is being repainted");
    expect(localStorage.getItem(KEY("wt-1", "arrival"))).toBeNull();
    expect(localStorage.length).toBe(0);
  });
  it("a skip the server refuses keeps the typed text stored (nothing was saved)", async () => {
    skipSpy.mockResolvedValueOnce({ ok: false, error: "Not available yet." });
    await mount({ geolocation: geo("ok") });
    await click("Skip the photo"); await type("Front door is being repainted");
    await click("Record arrival without photo");
    expect(q('[role="alert"]').textContent).toBe("Not available yet.");
    expect(localStorage.getItem(KEY("wt-1", "arrival"))).toBe("Front door is being repainted");
  });
  it("'Take a photo instead' removes the entry", async () => {
    await mount({ geolocation: geo("ok") });
    await click("Skip the photo"); await type("Front door is being repainted");
    await click("Take a photo instead");
    expect(localStorage.length).toBe(0);
  });
  it("taking a photo removes the entry", async () => {
    await mount({ geolocation: geo("ok") });
    await click("Skip the photo"); await type("Front door is being repainted");
    await click("Take a photo instead");
    await click("Skip the photo"); await type("another reason typed");
    expect(localStorage.length).toBe(1);
    // the skip box has no photo button; go back to the photo path
    await click("Take a photo instead");
    await takePhoto();
    expect(localStorage.length).toBe(0);
  });
  it("blank or spaces-only text is not stored, and deleting the text removes the entry", async () => {
    await mount({ geolocation: geo("ok") });
    await click("Skip the photo");
    await type("     ");
    expect(localStorage.length).toBe(0);
    await type("a real reason here");
    expect(localStorage.length).toBe(1);
    await type("");
    expect(localStorage.length).toBe(0);
  });
  it("at most 500 characters are stored", async () => {
    await mount({ geolocation: geo("ok") });
    await click("Skip the photo");
    await type("x".repeat(650));
    expect(localStorage.getItem(KEY("wt-1", "arrival")).length).toBe(500);
  });
  it("a side that is already stamped has its leftover entry removed and nothing restored", async () => {
    localStorage.setItem(KEY("wt-1", "arrival"), "left over from before");
    await mount({ initial: { ...emptyStamps(), arrival: { at: AT_A, photo: "skipped", location: null } }, geolocation: geo("ok") });
    expect(localStorage.length).toBe(0);
    expect(q("textarea")).toBeNull();
  });

  it("PRACTICE stores nothing, and restores nothing", async () => {
    await mount({ isPractice: true, geolocation: geo("ok") });
    await click("Skip the photo"); await type("practising the skip");
    expect(localStorage.length).toBe(0);
    act(() => root.unmount()); host.remove(); root = host = null;
    localStorage.setItem(KEY("wt-1", "arrival"), "a real visit's reason");
    await mount({ isPractice: true, geolocation: geo("ok") });
    expect(q("textarea")).toBeNull();
    expect(localStorage.getItem(KEY("wt-1", "arrival"))).toBe("a real visit's reason"); // Practice does not touch it either
  });
  it("NOT guided stores nothing and restores nothing", async () => {
    localStorage.setItem(KEY("wt-1", "arrival"), "something saved earlier");
    await mount({ guided: false });
    expect(q("textarea")).toBeNull();
    expect(localStorage.length).toBe(1); // untouched
  });
  it("a phone whose storage refuses (private mode, full) still lets the person skip", async () => {
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("QuotaExceededError"); });
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => { throw new Error("SecurityError"); });
    await mount({ geolocation: geo("ok") });
    await click("Skip the photo"); await type("Front door is being repainted");
    await click("Record arrival without photo");
    expect(skipSpy).toHaveBeenCalledWith("arrival", "wt-1", "Front door is being repainted");
    expect(last().arrival.photo).toBe("skipped");
  });
});
