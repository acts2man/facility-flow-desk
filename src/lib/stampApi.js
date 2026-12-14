// THE ONLY SEAM between the stamp panel and the server (Stamp chat, SLICE2 contract v1.5 addendum V1).
//
// Names, arguments and answer shapes follow Visit-DB's interface block WITH its "changes made after the block" list (that list wins):
//   stampWithPhoto   walkthrough_stamp_arrival / walkthrough_stamp_departure   (Slice 1, already live in the base; called through overseerPortalApi's stampArrival / stampDeparture)
//   skipStamp        visit_skip_arrival / visit_skip_departure                 (p_walkthrough_id, p_reason)
//   saveLocation     visit_set_location                                         (p_walkthrough_id, p_which, p_result, p_lat, p_lng, p_accuracy_m)
//   loadStampState   visit_get                                                  (p_walkthrough_id)  -> how each stamp was made, on resume
//
// STATUS: wired to the block's names, NOT run against any database. The functions below that start with visit_ come from Visit-DB's migration,
// which is not in this branch. Until it is applied they answer "Not available yet." (the panel shows that and nothing is recorded); nothing
// is faked. If the block changes, edit this file only.
//
// Imports `supabase` directly: overseerPortalApi.js (S10's file, not edited here) does not export its `rpc` helper. normalizeError below is
// the same rule as that file's, copied so an error reads the same on screen.
import { supabase } from "@/lib/supabaseClient";
import { stampSidesFromVisit } from "@/lib/stampLogic";
import { stampArrival, stampDeparture } from "@/lib/overseerPortalApi";

const NOT_AVAILABLE = "Not available yet.";
const NO_ACCESS = "You do not have access to this.";

function normalizeError(error) {
  if (!error) return { ok: false, error: NOT_AVAILABLE };
  if (error.code === "42501") return { ok: false, error: NO_ACCESS };
  const msg = String(error.message || "");
  if (error.code === "42883" || error.code === "PGRST202" || /could not find the function|does not exist/i.test(msg)) {
    return { ok: false, error: NOT_AVAILABLE };
  }
  // Anything else, including the departure trigger's 22023 ("Choose a reason before you check out. ..."), reaches the screen unchanged.
  return { ok: false, error: msg || "Something went wrong. Please try again." };
}

async function rpc(name, args) {
  try {
    const { data, error } = await supabase.rpc(name, args);
    if (error) return normalizeError(error);
    if (data && typeof data === "object") return data;
    return { ok: false, error: NOT_AVAILABLE };
  } catch (e) {
    return normalizeError(e);
  }
}

// The plain photo stamp is main's own call (overseerPortalApi), not a second copy of it: same function, same arguments.
const STAMP_CALL = { arrival: stampArrival, departure: stampDeparture };
const SKIP_FN = { arrival: "visit_skip_arrival", departure: "visit_skip_departure" };
const TIME_FIELD = { arrival: "arrival_at", departure: "departure_at" };
const LOCATION_RESULTS = ["saved", "location_off"]; // Visit-DB, after the block was written: NOT "recorded"

const refusal = (r) => ({ ok: false, error: r?.error || NOT_AVAILABLE, ...(r?.code ? { code: r.code } : {}) });

/** The walkthrough's own stamp time. Only used when a skip answered without one (Practice answers { ok:true, practice:true }). */
async function stampTimeFromWalkthrough(kind, walkthroughId) {
  const r = await rpc("walkthrough_get", { p_walkthrough_id: walkthroughId });
  return r?.ok ? (r.walkthrough?.[TIME_FIELD[kind]] ?? null) : null;
}

async function stampWithPhoto(kind, walkthroughId, photoPath) {
  if (!STAMP_CALL[kind]) return { ok: false, code: "invalid_value", error: NOT_AVAILABLE };
  const r = await STAMP_CALL[kind](walkthroughId, photoPath);
  if (!r?.ok) return refusal(r);
  return { ok: true, at: r[TIME_FIELD[kind]] ?? null };
}

/**
 * Skips the photo with a typed reason (the database wants at least 10 and at most 500 characters after trimming). The skip still stamps the
 * walkthrough's own time. In Practice the same function is called: it stamps the walkthrough's times, stores no skip, reason or location, and
 * answers practice true.
 * @returns {Promise<{ok:true, at:string, practice?:boolean, over?:boolean, actual_minutes?:number, late_checkout?:boolean}|{ok:false, error:string, code?:string}>}
 */
async function skipStamp(kind, walkthroughId, reason) {
  if (!SKIP_FN[kind]) return { ok: false, code: "invalid_value", error: NOT_AVAILABLE };
  const r = await rpc(SKIP_FN[kind], { p_walkthrough_id: walkthroughId, p_reason: reason });
  if (!r?.ok) return refusal(r);
  const at = r[TIME_FIELD[kind]] ?? (await stampTimeFromWalkthrough(kind, walkthroughId));
  if (!at) return { ok: false, error: "Your skip was saved, but the time could not be read. Reload this page to carry on." };
  const out = { ok: true, at };
  if (r.practice) out.practice = true;
  if (kind === "departure") {
    for (const k of ["over", "actual_minutes", "late_checkout"]) if (r[k] !== undefined) out[k] = r[k];
  }
  return out;
}

/**
 * Stores where the phone was, or that it was off. Call it AFTER the matching stamp has been accepted: before that the database answers
 * no_visit. Never call it in Practice.
 * @param {{status:'saved', lat:number, lng:number, accuracy_m:number|null}|{status:'location_off'}} location
 */
async function saveLocation(kind, walkthroughId, location) {
  const result = location?.status;
  if (!SKIP_FN[kind] || !LOCATION_RESULTS.includes(result)) return { ok: false, code: "invalid_value", error: NOT_AVAILABLE };
  const args = { p_walkthrough_id: walkthroughId, p_which: kind, p_result: result };
  if (result === "saved") {
    args.p_lat = location.lat;
    args.p_lng = location.lng;
    args.p_accuracy_m = location.accuracy_m ?? null;
  }
  const r = await rpc("visit_set_location", args);
  return r?.ok ? { ok: true } : refusal(r);
}

/**
 * On resume: how each stamp was made and where the phone was, from visit_get. { ok:true, sides:null } when there is nothing to read (a
 * Practice walkthrough, or one stamped before the visit table existed): the caller keeps null.
 * @returns {Promise<{ok:true, sides:{arrival:{photo,location}, departure:{photo,location}}|null}|{ok:false}>}
 */
async function readStampState(walkthroughId) {
  const r = await rpc("visit_get", { p_walkthrough_id: walkthroughId });
  if (!r?.ok) return { ok: false };
  return { ok: true, sides: stampSidesFromVisit(r) };
}

/** Calls that are still mocks. Empty now: all four go to the block's functions. A test pins it. */
export const MOCKED_CALLS = [];

let impl = { stampWithPhoto, skipStamp, saveLocation, loadStampState: readStampState };

export const stampApi = {
  stampWithPhoto: (kind, walkthroughId, photoPath) => impl.stampWithPhoto(kind, walkthroughId, photoPath),
  skipStamp: (kind, walkthroughId, reason) => impl.skipStamp(kind, walkthroughId, reason),
  saveLocation: (kind, walkthroughId, location) => impl.saveLocation(kind, walkthroughId, location),
  loadStampState: (walkthroughId) => impl.loadStampState(walkthroughId),
};
export const loadStampState = (walkthroughId) => stampApi.loadStampState(walkthroughId);

/** Tests only: replace some or all of the calls. Returns a function that puts the previous ones back. */
export function __setStampApiForTests(next) {
  const prev = impl;
  impl = { ...impl, ...next };
  return () => { impl = prev; };
}
