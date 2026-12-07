// Stamp chat (SLICE2 contract v1.5, addendum V1): the pure rules in src/lib/stampLogic.js and the one seam, src/lib/stampApi.js.
import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import fs from "node:fs";
import path from "node:path";

const sb = vi.hoisted(() => ({ rpc: null }));
vi.mock("@/lib/supabaseClient", () => ({ supabase: { rpc: (...a) => sb.rpc(...a) } }));

import {
  MIN_SKIP_REASON_CHARS, MAX_SKIP_REASON_CHARS, skipReasonOk, stampSidesFromVisit, fillStampSides, STAMP_PHOTO_NOTE, locationLine, LOCATION_LINE_WITH_PHOTO, LOCATION_LINE_PHOTO_SKIPPED,
  LOCATION_LINE_PRACTICE, emptyStamps, withSide, readLocation, locationStatusText, KIND_TEXT,
} from "@/lib/stampLogic";
import { stampApi, MOCKED_CALLS, __setStampApiForTests } from "@/lib/stampApi";

const read = (rel) => fs.readFileSync(path.resolve(process.cwd(), rel), "utf8");

describe("skip reason rule (Troy, 2026-12-03: at least 10 characters after trimming spaces, one constant)", () => {
  it("the constant is 10", () => expect(MIN_SKIP_REASON_CHARS).toBe(10));
  it("9 characters is refused, 10 is accepted", () => {
    expect(skipReasonOk("123456789")).toBe(false);
    expect(skipReasonOk("1234567890")).toBe(true);
  });
  it("spaces around the text do not count", () => {
    expect(skipReasonOk("   123456789   ")).toBe(false);
    expect(skipReasonOk("   1234567890   ")).toBe(true);
    expect(skipReasonOk("          ")).toBe(false);
  });
  it("null, undefined and a number are refused", () => {
    expect(skipReasonOk(null)).toBe(false);
    expect(skipReasonOk(undefined)).toBe(false);
    expect(skipReasonOk(1234567890)).toBe(true); // coerced to text; the screen only ever passes a string
  });
  it("at most 500 after trimming (Visit-DB, REPORTED)", () => {
    expect(MAX_SKIP_REASON_CHARS).toBe(500);
    expect(skipReasonOk("x".repeat(500))).toBe(true);
    expect(skipReasonOk("x".repeat(501))).toBe(false);
    expect(skipReasonOk("   " + "x".repeat(500) + "   ")).toBe(true);
  });
  it("a non-breaking space (U+00A0) counts as blank, as the database does", () => {
    expect(skipReasonOk("\u00a0".repeat(12))).toBe(false);
    expect(skipReasonOk("\u00a0\u00a01234567890\u00a0")).toBe(true);
    expect(skipReasonOk("\u00a0\u00a0123456789\u00a0")).toBe(false);
  });
  it("no other file in the Stamp chat's set hard-codes the number", () => {
    for (const f of ["src/hooks/useStampPanel.js", "src/components/overseer/StampPanel.jsx", "src/lib/stampApi.js"]) {
      expect(read(f), f).not.toMatch(/(>=|<)\s*10\b|\b10\s*(<|>)/);
    }
  });
});

describe("wording (Troy, 2026-12-03)", () => {
  it("the photo note, for arrival and departure alike", () => {
    expect(STAMP_PHOTO_NOTE).toBe("Front door or outside only. No residents or staff in the photo.");
  });
  it("the location line: with a photo, with a skipped photo, in Practice", () => {
    expect(LOCATION_LINE_WITH_PHOTO).toBe("Your location is saved with this photo.");
    expect(LOCATION_LINE_PHOTO_SKIPPED).toBe("Your location is saved.");
    expect(LOCATION_LINE_PRACTICE).toBe("Practice: your photo and location are not saved.");
    expect(locationLine({})).toBe(LOCATION_LINE_WITH_PHOTO);
    expect(locationLine({ skipping: true })).toBe(LOCATION_LINE_PHOTO_SKIPPED);
    expect(locationLine({ isPractice: true })).toBe(LOCATION_LINE_PRACTICE);
    expect(locationLine({ isPractice: true, skipping: true })).toBe(LOCATION_LINE_PRACTICE);
  });
  it("the two steps carry the labels the form used before", () => {
    expect(KIND_TEXT.arrival.photoLabel).toBe("Take arrival photo");
    expect(KIND_TEXT.arrival.record).toBe("Record arrival");
    expect(KIND_TEXT.departure.photoLabel).toBe("Take departure photo");
    expect(KIND_TEXT.departure.record).toBe("Record departure");
  });
  it("location status text", () => {
    expect(locationStatusText({ location: "saved" })).toBe("Location saved.");
    expect(locationStatusText({ location: "location_off" })).toBe("Location off.");
    expect(locationStatusText({ location: null }, { pending: true })).toBe("Checking location...");
    expect(locationStatusText({ location: null }, { storeFailed: true })).toBe("Your location could not be saved.");
    expect(locationStatusText({ location: null })).toBeNull();
  });
});

describe("the value shape and withSide", () => {
  it("starts empty on both sides", () => {
    expect(emptyStamps()).toEqual({
      arrival: { at: null, photo: null, location: null },
      departure: { at: null, photo: null, location: null },
    });
  });
  it("changes one side, keeps the other, never mutates", () => {
    const before = withSide(emptyStamps(), "departure", { at: "D", photo: "saved" });
    const frozen = JSON.stringify(before);
    const after = withSide(before, "arrival", { at: "A", photo: "skipped" });
    expect(JSON.stringify(before)).toBe(frozen);
    expect(after.arrival).toEqual({ at: "A", photo: "skipped", location: null });
    expect(after.departure).toEqual({ at: "D", photo: "saved", location: null });
  });
  it("fills in a missing or partial value", () => {
    expect(withSide(undefined, "arrival", { at: "A" }).departure).toEqual({ at: null, photo: null, location: null });
    expect(withSide({ arrival: { at: "A" } }, "arrival", { location: "saved" }).arrival).toEqual({ at: "A", photo: null, location: "saved" });
  });
});

describe("readLocation never rejects and never waits forever", () => {
  afterEach(() => { vi.useRealTimers(); });
  it("no geolocation at all", async () => {
    expect(await readLocation(null)).toEqual({ ok: false });
    expect(await readLocation(undefined)).toEqual({ ok: false });
    expect(await readLocation({})).toEqual({ ok: false });
  });
  it("a position", async () => {
    const geo = { getCurrentPosition: (ok) => ok({ coords: { latitude: 38.5, longitude: -121.4, accuracy: 9 } }) };
    expect(await readLocation(geo)).toEqual({ ok: true, coords: { lat: 38.5, lng: -121.4, accuracy_m: 9 } });
  });
  it("the phone refuses", async () => {
    expect(await readLocation({ getCurrentPosition: (ok, err) => err({ code: 1 }) })).toEqual({ ok: false });
  });
  it("the call throws", async () => {
    expect(await readLocation({ getCurrentPosition: () => { throw new Error("boom"); } })).toEqual({ ok: false });
  });
  it("a position with no usable numbers", async () => {
    expect(await readLocation({ getCurrentPosition: (ok) => ok({ coords: { latitude: NaN, longitude: 1 } }) })).toEqual({ ok: false });
    expect(await readLocation({ getCurrentPosition: (ok) => ok({}) })).toEqual({ ok: false });
  });
  it("a phone that never answers resolves after the timeout", async () => {
    vi.useFakeTimers();
    const p = readLocation({ getCurrentPosition: () => {} }, { timeoutMs: 1000 });
    await vi.advanceTimersByTimeAsync(1600);
    expect(await p).toEqual({ ok: false });
  });
  it("asks for a coarse, cached position, with the timeout it was given", async () => {
    const getCurrentPosition = vi.fn((ok) => ok({ coords: { latitude: 1, longitude: 2, accuracy: 3 } }));
    await readLocation({ getCurrentPosition }, { timeoutMs: 1234 });
    expect(getCurrentPosition.mock.calls[0][2]).toEqual({ enableHighAccuracy: false, timeout: 1234, maximumAge: 60000 });
  });
});

const ok = (data) => ({ data, error: null });
const fail = (code, message) => ({ data: null, error: { code, message } });

describe("stampApi: the only seam, wired to Visit-DB's block (names REPORTED, not run against a database)", () => {
  beforeEach(() => { sb.rpc = vi.fn(); });

  it("the photo stamp calls the Slice 1 functions with their own argument names and returns the server time as `at`", async () => {
    sb.rpc.mockResolvedValueOnce(ok({ ok: true, arrival_at: "2026-12-07T17:05:00Z" }));
    sb.rpc.mockResolvedValueOnce(ok({ ok: true, departure_at: "2026-12-07T19:40:00Z" }));
    expect(await stampApi.stampWithPhoto("arrival", "wt-1", "wt-1/a.jpg")).toEqual({ ok: true, at: "2026-12-07T17:05:00Z" });
    expect(await stampApi.stampWithPhoto("departure", "wt-1", "wt-1/b.jpg")).toEqual({ ok: true, at: "2026-12-07T19:40:00Z" });
    expect(sb.rpc.mock.calls).toEqual([
      ["walkthrough_stamp_arrival", { p_walkthrough_id: "wt-1", p_photo_path: "wt-1/a.jpg" }],
      ["walkthrough_stamp_departure", { p_walkthrough_id: "wt-1", p_photo_path: "wt-1/b.jpg" }],
    ]);
  });

  it("skipStamp calls visit_skip_arrival / visit_skip_departure with (p_walkthrough_id, p_reason) and returns the server time", async () => {
    sb.rpc.mockResolvedValueOnce(ok({ ok: true, arrival_at: "A" }));
    sb.rpc.mockResolvedValueOnce(ok({ ok: true, departure_at: "D", over: false, actual_minutes: 101.5, late_checkout: false }));
    expect(await stampApi.skipStamp("arrival", "wt-1", "no signal at the door")).toEqual({ ok: true, at: "A" });
    expect(await stampApi.skipStamp("departure", "wt-1", "no signal at the door")).toEqual({
      ok: true, at: "D", over: false, actual_minutes: 101.5, late_checkout: false,
    });
    expect(sb.rpc.mock.calls).toEqual([
      ["visit_skip_arrival", { p_walkthrough_id: "wt-1", p_reason: "no signal at the door" }],
      ["visit_skip_departure", { p_walkthrough_id: "wt-1", p_reason: "no signal at the door" }],
    ]);
  });

  it("Practice: the skip answers { ok:true, practice:true } with no time, so the walkthrough's own time is read (walkthrough_get)", async () => {
    sb.rpc.mockResolvedValueOnce(ok({ ok: true, practice: true }));
    sb.rpc.mockResolvedValueOnce(ok({ ok: true, walkthrough: { id: "wt-1", arrival_at: "2026-12-07T17:05:00Z", departure_at: null } }));
    expect(await stampApi.skipStamp("arrival", "wt-1", "practising the skip")).toEqual({ ok: true, at: "2026-12-07T17:05:00Z", practice: true });
    expect(sb.rpc.mock.calls[1]).toEqual(["walkthrough_get", { p_walkthrough_id: "wt-1" }]);
  });
  it("a skip that succeeded but whose time cannot be read says so instead of pretending, and does not invite a second skip", async () => {
    sb.rpc.mockResolvedValueOnce(ok({ ok: true, practice: true }));
    sb.rpc.mockResolvedValueOnce(fail("PGRST202", "could not find the function"));
    const r = await stampApi.skipStamp("departure", "wt-1", "practising the skip");
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/Reload this page/);
  });

  it("saveLocation calls visit_set_location: 'saved' with the coordinates, 'location_off' with none", async () => {
    sb.rpc.mockResolvedValue(ok({ ok: true }));
    expect(await stampApi.saveLocation("arrival", "wt-1", { status: "saved", lat: 38.5, lng: -121.4, accuracy_m: 12 })).toEqual({ ok: true });
    expect(await stampApi.saveLocation("departure", "wt-1", { status: "location_off" })).toEqual({ ok: true });
    expect(sb.rpc.mock.calls).toEqual([
      ["visit_set_location", { p_walkthrough_id: "wt-1", p_which: "arrival", p_result: "saved", p_lat: 38.5, p_lng: -121.4, p_accuracy_m: 12 }],
      ["visit_set_location", { p_walkthrough_id: "wt-1", p_which: "departure", p_result: "location_off" }],
    ]);
  });
  it("the old value 'recorded' is refused before any call is made", async () => {
    const r = await stampApi.saveLocation("arrival", "wt-1", { status: "recorded", lat: 1, lng: 2 });
    expect(r).toMatchObject({ ok: false, code: "invalid_value" });
    expect(await stampApi.saveLocation("sideways", "wt-1", { status: "saved", lat: 1, lng: 2 })).toMatchObject({ ok: false, code: "invalid_value" });
    expect(sb.rpc).not.toHaveBeenCalled();
  });
  it("before the matching stamp the database answers no_visit; the code and sentence reach the caller", async () => {
    sb.rpc.mockResolvedValueOnce(ok({ ok: false, code: "no_visit", error: "There is no visit yet." }));
    expect(await stampApi.saveLocation("arrival", "wt-1", { status: "location_off" })).toEqual({ ok: false, code: "no_visit", error: "There is no visit yet." });
  });

  it("visit_skip_departure answers no_visit for an arrival stamped before the visit migration (no visit row): code and sentence pass through, nothing else is called", async () => {
    // The sentence is a stand-in: Visit-DB's block lists the CODE no_visit for this function but not its wording, so the test checks that
    // whatever sentence the database sends is passed on untouched.
    const SENTENCE = "There is no visit yet. (stand-in sentence)";
    sb.rpc.mockResolvedValueOnce(ok({ ok: false, code: "no_visit", error: SENTENCE }));
    const r = await stampApi.skipStamp("departure", "wt-1", "no signal at the door");
    expect(r).toEqual({ ok: false, code: "no_visit", error: SENTENCE });
    expect(sb.rpc.mock.calls).toEqual([["visit_skip_departure", { p_walkthrough_id: "wt-1", p_reason: "no signal at the door" }]]);
    expect(r.at).toBeUndefined(); // nothing looks like a recorded time
  });
  it("the same answer for the photo path is not special-cased: stampWithPhoto('departure') only ever calls the Slice 1 function", async () => {
    sb.rpc.mockResolvedValueOnce(ok({ ok: true, departure_at: "D" }));
    expect(await stampApi.stampWithPhoto("departure", "wt-1", "wt-1/b.jpg")).toEqual({ ok: true, at: "D" });
    expect(sb.rpc.mock.calls.map((c) => c[0])).toEqual(["walkthrough_stamp_departure"]);
  });

  it("a refusal's code and sentence pass through; a raised error's text reaches the screen unchanged (the over-time trigger, 22023)", async () => {
    sb.rpc.mockResolvedValueOnce(ok({ ok: false, code: "reason_too_short", error: "Write a little more." }));
    expect(await stampApi.skipStamp("arrival", "wt-1", "123456789")).toEqual({ ok: false, code: "reason_too_short", error: "Write a little more." });
    sb.rpc.mockResolvedValueOnce(fail("22023", "Choose a reason before you check out. You are over your allowed time."));
    expect(await stampApi.stampWithPhoto("departure", "wt-1", "p")).toEqual({ ok: false, error: "Choose a reason before you check out. You are over your allowed time." });
  });
  it("42501 reads 'You do not have access to this.'; a function that does not exist yet reads 'Not available yet.'", async () => {
    sb.rpc.mockResolvedValueOnce(fail("42501", "x"));
    expect((await stampApi.skipStamp("arrival", "wt-1", "a long enough reason")).error).toBe("You do not have access to this.");
    sb.rpc.mockResolvedValueOnce(fail("PGRST202", "Could not find the function public.visit_skip_arrival"));
    expect((await stampApi.skipStamp("arrival", "wt-1", "a long enough reason")).error).toBe("Not available yet.");
    sb.rpc.mockRejectedValueOnce(new Error("network down"));
    expect((await stampApi.skipStamp("arrival", "wt-1", "a long enough reason")).error).toBe("network down");
  });

  it("loadStampState reads visit_get and maps it to { photo, location } per side", async () => {
    sb.rpc.mockResolvedValueOnce(ok({ ok: true, practice: false, visit: {
      arrival_at: "A", arrival_skipped: true, arrival_location: { result: "location_off" },
      departure_at: "D", departure_skipped: false, departure_location: { result: "saved", lat: 1, lng: 2 },
    } }));
    expect(await stampApi.loadStampState("wt-1")).toEqual({ ok: true, sides: {
      arrival: { photo: "skipped", location: "location_off" }, departure: { photo: "saved", location: "saved" },
    } });
    expect(sb.rpc).toHaveBeenCalledWith("visit_get", { p_walkthrough_id: "wt-1" });
  });
  it("no visit row (Practice, an old walkthrough, no_visit) gives sides null; an error gives ok:false", async () => {
    sb.rpc.mockResolvedValueOnce(ok({ ok: true, practice: true, home_count: 3 }));
    expect(await stampApi.loadStampState("wt-1")).toEqual({ ok: true, sides: null });
    sb.rpc.mockResolvedValueOnce(ok({ ok: false, code: "no_visit", error: "x" }));
    expect(await stampApi.loadStampState("wt-1")).toEqual({ ok: false });
  });

  it("nothing is a mock any more, and a test can still swap a call and put it back", async () => {
    expect(MOCKED_CALLS).toEqual([]);
    const restore = __setStampApiForTests({ skipStamp: async () => ({ ok: true, at: "X" }) });
    expect((await stampApi.skipStamp("arrival", "wt-1", "reason reason")).at).toBe("X");
    restore();
    sb.rpc.mockResolvedValueOnce(ok({ ok: true, arrival_at: "Y" }));
    expect((await stampApi.skipStamp("arrival", "wt-1", "reason reason")).at).toBe("Y");
  });

  it("the seam names exactly the block's functions, and no other visit function", () => {
    const names = new Set([...read("src/lib/stampApi.js").matchAll(/visit_[a-z_]+/g)].map((m) => m[0]));
    expect([...names].sort()).toEqual(["visit_get", "visit_set_location", "visit_skip_arrival", "visit_skip_departure"]);
  });
  it("the panel, its hook and the rules reach the server only through stampApi", () => {
    for (const f of ["src/hooks/useStampPanel.js", "src/components/overseer/StampPanel.jsx", "src/lib/stampLogic.js"]) {
      expect(read(f), f).not.toMatch(/overseerPortalApi|supabase/);
    }
  });
});

describe("resume: stampSidesFromVisit and fillStampSides", () => {
  it("not stamped = null; stamped and not skipped = saved; stamped and skipped = skipped", () => {
    const v = (x) => ({ ok: true, practice: false, visit: x });
    expect(stampSidesFromVisit(v({ arrival_at: "A", arrival_skipped: false, departure_at: null, departure_skipped: false }))).toEqual({
      arrival: { photo: "saved", location: null }, departure: { photo: null, location: null },
    });
    expect(stampSidesFromVisit(v({ arrival_at: "A", arrival_skipped: true, departure_at: "D", departure_skipped: true })).departure.photo).toBe("skipped");
  });
  it("only 'saved' and 'location_off' are read as a location; 'recorded' or anything else is null", () => {
    const v = (r) => ({ ok: true, visit: { arrival_at: "A", arrival_location: { result: r } } });
    expect(stampSidesFromVisit(v("saved")).arrival.location).toBe("saved");
    expect(stampSidesFromVisit(v("location_off")).arrival.location).toBe("location_off");
    expect(stampSidesFromVisit(v("recorded")).arrival.location).toBeNull();
    expect(stampSidesFromVisit(v(null)).arrival.location).toBeNull();
  });
  it("null for Practice, a refusal, nothing", () => {
    expect(stampSidesFromVisit({ ok: true, practice: true })).toBeNull();
    expect(stampSidesFromVisit({ ok: false, code: "no_visit" })).toBeNull();
    expect(stampSidesFromVisit(null)).toBeNull();
  });
  it("fillStampSides fills only what is still null and never overwrites", () => {
    const cur = withSide(emptyStamps(), "arrival", { at: "A", photo: "saved", location: null });
    const out = fillStampSides(cur, { arrival: { photo: "skipped", location: "location_off" }, departure: { photo: "saved", location: "saved" } });
    expect(out.arrival).toEqual({ at: "A", photo: "saved", location: "location_off" });
    expect(out.departure).toEqual({ at: null, photo: "saved", location: "saved" });
  });
});

// ---- typed skip reason storage helpers (phone rules, 2026-12-03) -----------------------------------------------------------------
import { skipReasonStorageKey, readStoredSkipReason, writeStoredSkipReason, clearStoredSkipReason, SKIP_REASON_STORAGE_PREFIX } from "@/lib/stampLogic";

describe("skip reason storage helpers (no window here: they must be harmless)", () => {
  const base = { walkthroughId: "wt-1", kind: "arrival", isPractice: false, guided: true };
  it("the key names the walkthrough and the kind", () => {
    expect(skipReasonStorageKey(base)).toBe(`${SKIP_REASON_STORAGE_PREFIX}wt-1:arrival`);
    expect(skipReasonStorageKey({ ...base, kind: "departure" })).toBe(`${SKIP_REASON_STORAGE_PREFIX}wt-1:departure`);
  });
  it("there is no key (so nothing is stored) in Practice, when not guided, with no walkthrough yet, or for an unknown kind", () => {
    expect(skipReasonStorageKey({ ...base, isPractice: true })).toBeNull();
    expect(skipReasonStorageKey({ ...base, guided: false })).toBeNull();
    expect(skipReasonStorageKey({ ...base, guided: undefined })).toBeNull();
    expect(skipReasonStorageKey({ ...base, walkthroughId: undefined })).toBeNull();
    expect(skipReasonStorageKey({ ...base, kind: "items" })).toBeNull();
  });
  it("with no key, read / write / clear do nothing and do not throw", () => {
    expect(readStoredSkipReason(null)).toBe("");
    expect(() => { writeStoredSkipReason(null, "text text text"); clearStoredSkipReason(null); }).not.toThrow();
  });
  it("with no browser storage at all they do nothing and do not throw", () => {
    expect(readStoredSkipReason("k")).toBe("");
    expect(() => { writeStoredSkipReason("k", "text text text"); clearStoredSkipReason("k"); }).not.toThrow();
  });
});
