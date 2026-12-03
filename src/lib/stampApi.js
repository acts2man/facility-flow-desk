// THE ONLY SEAM between the stamp panel and the server (Stamp chat, SLICE2 contract v1.5 addendum V1).
//
// Three calls. Everything else in the panel, its hook and its tests talks to these three and nothing else.
//
//   stampWithPhoto(kind, walkthroughId, photoPath)        REAL. The Slice 1 functions walkthrough_stamp_arrival / _departure, through
//                                                         overseerPortalApi.js (which this file imports and does not edit).
//   skipStamp(kind, walkthroughId, reason)                MOCK until Visit-DB's final interface block arrives.
//   saveLocation(kind, walkthroughId, location)           MOCK until Visit-DB's final interface block arrives.
//
// WHEN THE REAL NAMES ARRIVE: edit ONLY the two functions marked MOCK below (and delete them from MOCKED_CALLS). Do not invent a name before
// then: V1 calls every visit function name PROPOSED, and Visit-DB's block is the single list.
//
// THE MOCKS STORE NOTHING. They answer ok so the screen can be built and tested, and they stamp the PHONE's clock, which the real calls must
// never do (V1: "Arrival and departure times come ONLY from the server"). They must not be merged to run for real people: the panel only
// shows skip and location when `guided` is true, and nothing passes `guided` yet, but wire the real calls first.
import { stampArrival, stampDeparture } from "@/lib/overseerPortalApi";

const NOT_AVAILABLE = "Not available yet.";

/** Names of the calls below that are still mocks. The PR description lists these; a test pins that nothing else is. */
export const MOCKED_CALLS = ["skipStamp", "saveLocation"];

// ---- REAL ---------------------------------------------------------------------------------------------------------------------------
async function realStampWithPhoto(kind, walkthroughId, photoPath) {
  const call = kind === "departure" ? stampDeparture : stampArrival;
  const r = await call(walkthroughId, photoPath);
  if (!r?.ok) return { ok: false, error: r?.error || NOT_AVAILABLE };
  return { ok: true, at: (kind === "departure" ? r.departure_at : r.arrival_at) ?? null };
}

// ---- MOCK ---------------------------------------------------------------------------------------------------------------------------
async function mockSkipStamp(kind, walkthroughId, reason) {
  void kind; void walkthroughId; void reason;
  return { ok: true, at: new Date().toISOString(), mock: true };
}
/** @param {{status:'saved', lat:number, lng:number, accuracy_m:number|null}|{status:'location_off'}} location  (status values per Visit-DB, REPORTED) */
async function mockSaveLocation(kind, walkthroughId, location) {
  void kind; void walkthroughId; void location;
  return { ok: true, mock: true };
}

let impl = { stampWithPhoto: realStampWithPhoto, skipStamp: mockSkipStamp, saveLocation: mockSaveLocation };

export const stampApi = {
  stampWithPhoto: (kind, walkthroughId, photoPath) => impl.stampWithPhoto(kind, walkthroughId, photoPath),
  skipStamp: (kind, walkthroughId, reason) => impl.skipStamp(kind, walkthroughId, reason),
  saveLocation: (kind, walkthroughId, location) => impl.saveLocation(kind, walkthroughId, location),
};

/** Tests only: replace some or all of the three calls. Returns a function that puts the previous ones back. */
export function __setStampApiForTests(next) {
  const prev = impl;
  impl = { ...impl, ...next };
  return () => { impl = prev; };
}
