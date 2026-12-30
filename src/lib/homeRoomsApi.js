import { supabase } from "@/lib/supabaseClient";
import { shrinkImage, PhotoShrinkError } from "@/lib/photoShrink";

// Who is in each room of a home, and the picture of the home's facility sketch (Home Setup tab).
// The database decides who may read or change a home (home_room_* and home_sketch_* functions, private bucket policies).
export const SKETCH_BUCKET = "home-sketches";
export const SKETCH_SIGNED_URL_SECONDS = 300;

export async function readRoomOccupants(facilityId) {
  const { data, error } = await supabase.rpc("home_room_occupants", { p_facility_id: facilityId });
  if (error) throw error;
  return data && Array.isArray(data.rooms) ? data : { can_edit: false, rooms: [], residents: [], unplaced: [] };
}

/** Preview first (dryRun true, the default): says whether it is a move or a swap and lists any warnings. Nothing is written. */
export async function moveResident(facilityId, residentId, bedId, dryRun = true, expect = null) {
  const { data, error } = await supabase.rpc("home_room_move", {
    p_facility_id: facilityId, p_resident_id: residentId, p_bed_id: bedId, p_dry_run: dryRun,
    p_expect_kind: expect?.kind ?? null, p_expect_other: expect?.other_id ?? null, p_expect_from: expect?.from_bed_id ?? null,
  });
  if (error) return { ok: false, error: error.message };
  return data?.ok ? data : { ok: false, error: data?.error || "Could not move." };
}

export async function readRoomLog(facilityId, limit = 50) {
  const { data, error } = await supabase.rpc("home_room_log", { p_facility_id: facilityId, p_limit: limit });
  if (error) throw error;
  return Array.isArray(data) ? data : [];
}

/** Resident name for a dropdown. */
export function residentName(r) {
  return [r?.first_name, r?.last_name].filter(Boolean).join(" ").trim() || "Unnamed";
}

export function sketchPhotoPath(facilityId, id) {
  return `${facilityId}/${id}.jpg`;
}

export async function readSketches(facilityId) {
  const { data, error } = await supabase.rpc("home_sketch_list", { p_facility_id: facilityId });
  if (error) throw error;
  return Array.isArray(data) ? data : [];
}

export async function addSketch(facilityId, label, photoPath, note) {
  const { data, error } = await supabase.rpc("home_sketch_add", {
    p_facility_id: facilityId, p_label: label || null, p_photo_path: photoPath, p_note: note || null,
  });
  if (error) return { ok: false, error: error.message };
  return data?.ok ? { ok: true } : { ok: false, error: data?.error || "Could not save." };
}

export async function removeSketch(facilityId, sketchId) {
  const { data, error } = await supabase.rpc("home_sketch_remove", { p_facility_id: facilityId, p_sketch_id: sketchId });
  if (error) return { ok: false, error: error.message };
  return data?.ok ? { ok: true } : { ok: false, error: data?.error || "Could not remove." };
}

export async function uploadSketchPhoto(facilityId, file) {
  try {
    const small = await shrinkImage(file);
    const path = sketchPhotoPath(facilityId, crypto.randomUUID());
    const { error } = await supabase.storage.from(SKETCH_BUCKET).upload(path, small, { contentType: "image/jpeg", upsert: false });
    if (error) return { ok: false, error: error.message };
    return { ok: true, path };
  } catch (e) {
    if (e instanceof PhotoShrinkError) return { ok: false, error: e.message };
    return { ok: false, error: e?.message || "The picture could not be uploaded." };
  }
}

export async function sketchPhotoUrl(path) {
  if (!path) return null;
  const { data, error } = await supabase.storage.from(SKETCH_BUCKET).createSignedUrl(path, SKETCH_SIGNED_URL_SECONDS);
  if (error) return null;
  return data?.signedUrl || null;
}
