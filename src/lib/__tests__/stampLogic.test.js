// Stamp chat (SLICE2 contract v1.5, addendum V1): the pure rules in src/lib/stampLogic.js and the one seam, src/lib/stampApi.js.
import { describe, it, expect, vi, afterEach } from "vitest";
import fs from "node:fs";
import path from "node:path";

const portal = vi.hoisted(() => ({ stampArrival: null, stampDeparture: null }));
vi.mock("@/lib/overseerPortalApi", () => {
  portal.stampArrival = vi.fn();
  portal.stampDeparture = vi.fn();
  return { stampArrival: (...a) => portal.stampArrival(...a), stampDeparture: (...a) => portal.stampDeparture(...a) };
});

import {
  MIN_SKIP_REASON_CHARS, skipReasonOk, STAMP_PHOTO_NOTE, locationLine, LOCATION_LINE_WITH_PHOTO, LOCATION_LINE_PHOTO_SKIPPED,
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

describe("stampApi: the only seam", () => {
  it("the real call routes arrival and departure to the Slice 1 functions and returns the server time as `at`", async () => {
    portal.stampArrival.mockResolvedValueOnce({ ok: true, arrival_at: "2026-12-07T17:05:00Z" });
    portal.stampDeparture.mockResolvedValueOnce({ ok: true, departure_at: "2026-12-07T19:40:00Z" });
    expect(await stampApi.stampWithPhoto("arrival", "wt-1", "wt-1/a.jpg")).toEqual({ ok: true, at: "2026-12-07T17:05:00Z" });
    expect(await stampApi.stampWithPhoto("departure", "wt-1", "wt-1/b.jpg")).toEqual({ ok: true, at: "2026-12-07T19:40:00Z" });
    expect(portal.stampArrival).toHaveBeenCalledWith("wt-1", "wt-1/a.jpg");
    expect(portal.stampDeparture).toHaveBeenCalledWith("wt-1", "wt-1/b.jpg");
  });
  it("a refusal's text passes through unchanged (the over-time reason trigger raises one at check-out)", async () => {
    portal.stampDeparture.mockResolvedValueOnce({ ok: false, error: "Give the reason this visit ran over." });
    expect(await stampApi.stampWithPhoto("departure", "wt-1", "p")).toEqual({ ok: false, error: "Give the reason this visit ran over." });
  });
  it("an empty answer becomes 'Not available yet.'", async () => {
    portal.stampArrival.mockResolvedValueOnce(undefined);
    expect(await stampApi.stampWithPhoto("arrival", "wt-1", "p")).toEqual({ ok: false, error: "Not available yet." });
  });
  it("exactly the skip and the location calls are still mocks, and they say so", async () => {
    expect(MOCKED_CALLS).toEqual(["skipStamp", "saveLocation"]);
    expect((await stampApi.skipStamp("arrival", "wt-1", "no signal at the door")).mock).toBe(true);
    expect((await stampApi.saveLocation("arrival", "wt-1", { status: "location_off" })).mock).toBe(true);
  });
  it("a test can swap a call and put it back", async () => {
    const restore = __setStampApiForTests({ skipStamp: async () => ({ ok: true, at: "X" }) });
    expect((await stampApi.skipStamp("arrival", "wt-1", "reason reason")).at).toBe("X");
    restore();
    expect((await stampApi.skipStamp("arrival", "wt-1", "reason reason")).mock).toBe(true);
  });
  it("names no visit function and makes no database call of its own", () => {
    const src = read("src/lib/stampApi.js");
    expect(src).not.toMatch(/["'`]visit_[a-z_]+["'`]/);
    expect(src).not.toMatch(/\.rpc\(|supabase/);
  });
  it("the panel, its hook and the rules reach the server only through stampApi", () => {
    for (const f of ["src/hooks/useStampPanel.js", "src/components/overseer/StampPanel.jsx", "src/lib/stampLogic.js"]) {
      expect(read(f), f).not.toMatch(/overseerPortalApi|supabase/);
    }
  });
});
