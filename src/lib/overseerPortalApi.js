// Overseer portal calls (walkthrough side). Every call returns the RPC's jsonb,
// or { ok:false, error } on any failure (including an RPC that does not exist yet).
import { supabase } from "@/lib/supabaseClient";
import { shrinkImage, PhotoShrinkError } from "@/lib/photoShrink";

export const PHOTO_BUCKET = "walkthrough-photos";
const NOT_AVAILABLE = "Not available yet.";
const NO_ACCESS = "You do not have access to this.";

function normalizeError(error) {
  if (!error) return { ok: false, error: NOT_AVAILABLE };
  if (error.code === "42501") return { ok: false, error: NO_ACCESS };
  const msg = String(error.message || "");
  if (error.code === "42883" || error.code === "PGRST202" || /could not find the function|does not exist/i.test(msg)) {
    return { ok: false, error: NOT_AVAILABLE };
  }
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

export const walkthroughItemsList = () => rpc("walkthrough_items_list");
export const walkthroughStart = (facilityId, date, clientKey) =>
  rpc("walkthrough_start", { p_facility_id: facilityId || null, p_walkthrough_date: date, p_client_key: clientKey });
export const stampArrival = (walkthroughId, photoPath) =>
  rpc("walkthrough_stamp_arrival", { p_walkthrough_id: walkthroughId, p_photo_path: photoPath });
export const stampDeparture = (walkthroughId, photoPath) =>
  rpc("walkthrough_stamp_departure", { p_walkthrough_id: walkthroughId, p_photo_path: photoPath });
export const saveAnswers = (walkthroughId, answers) =>
  rpc("walkthrough_save_answers", { p_walkthrough_id: walkthroughId, p_answers: answers });
export const getWalkthrough = (walkthroughId) => rpc("walkthrough_get", { p_walkthrough_id: walkthroughId });
export const submitWalkthrough = (walkthroughId) => rpc("walkthrough_submit", { p_walkthrough_id: walkthroughId });
/** Who fixes each finding and the caregiver list's own lines (walkthrough_set_fix_plan). Sent right before Submit. */
export const setWalkthroughFixPlan = (walkthroughId, plan, extras) =>
  rpc("walkthrough_set_fix_plan", { p_walkthrough_id: walkthroughId, p_plan: plan || [], p_extras: extras || [] });
export const listForHome = (facilityId, limit = 20) =>
  rpc("walkthrough_list_for_home", { p_facility_id: facilityId || null, p_limit: limit });
export const overseerToday = (facilityId = null) => rpc("overseer_today", { p_facility_id: facilityId || null });
// The Tuesday priority-home ranking (migration 20261207055500). Read-only; { ok:false, error } on any failure, which hides the section.
export const overseerTuesdayRanking = () => rpc("overseer_tuesday_ranking");
// Duties issued before their due day (migration 20261216091000): walkthrough the Friday before, scorecards the day before.
// Read-only; { ok:false, error } on any failure, which hides the "Coming up" section.
export const overseerUpcomingDuties = () => rpc("overseer_upcoming_duties");
export const photoUrl = (path) => rpc("walkthrough_photo_url", { p_path: path });
// The guided visit (migration 20261203183000). visit_get answers { ok, visit } (or { ok, practice }); visit_set_over_reason stores the
// over-time reason on the visit before the departure is stamped.
export const visitGet = (walkthroughId) => rpc("visit_get", { p_walkthrough_id: walkthroughId });
export const visitSetOverReason = (walkthroughId, reasonCode, reasonText) =>
  rpc("visit_set_over_reason", { p_walkthrough_id: walkthroughId, p_reason_code: reasonCode, p_reason_text: reasonText ?? null });

function newId() {
  if (typeof crypto !== "undefined" && crypto.randomUUID) return crypto.randomUUID();
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    return (c === "x" ? r : (r & 0x3) | 0x8).toString(16);
  });
}
export const newClientKey = newId;

/** Shrinks, uploads to <walkthroughId>/<uuid>.jpg, returns { ok, path } or { ok:false, error }. */
export async function uploadWalkthroughPhoto(walkthroughId, file) {
  try {
    const small = await shrinkImage(file);
    const path = `${walkthroughId}/${newId()}.jpg`;
    const { error } = await supabase.storage.from(PHOTO_BUCKET).upload(path, small, {
      contentType: "image/jpeg", upsert: false, cacheControl: "0",
    });
    if (error) return normalizeError(error);
    return { ok: true, path };
  } catch (e) {
    // A photo that cannot be read or cannot be made small enough will fail the same way every time, so the screen must not offer
    // "Retry" for it (that re-shrinks the same file). needsNewPhoto tells PhotoCapture to ask for a different photo instead.
    if (e instanceof PhotoShrinkError) return { ok: false, error: e.message, needsNewPhoto: true };
    return { ok: false, error: e?.message || "The photo could not be uploaded." };
  }
}
