import { supabase } from "@/lib/supabaseClient";
import { shrinkImage, PhotoShrinkError } from "@/lib/photoShrink";

// Where each home's main shutoffs are, with one photo each (Home Setup tab > Shutoffs).
// The database decides who may read or change a home: home_shutoff_read / home_shutoff_save and the private bucket's
// policies all ask maintenance_review_scope_ok() (leadership, Maintenance, an overseer for her own homes).
export const SHUTOFF_BUCKET = "home-shutoff-photos";
export const SHUTOFF_KINDS = [
  { kind: "water_main", label: "Water main" },
  { kind: "irrigation", label: "Irrigation (sprinklers)" },
  { kind: "electrical_main", label: "Electrical main (breaker panel)" },
  { kind: "gas", label: "Gas" },
];
export const SHUTOFF_SIGNED_URL_SECONDS = 300;

/** Rows from the server keyed by kind; kinds with no row get an empty entry. */
export function shutoffsByKind(rows) {
  const byKind = Object.fromEntries((Array.isArray(rows) ? rows : []).map((r) => [r.kind, r]));
  return Object.fromEntries(SHUTOFF_KINDS.map(({ kind }) => [kind, {
    location: byKind[kind]?.location || "",
    photo_path: byKind[kind]?.photo_path || "",
  }]));
}

/** The upload path the bucket policy accepts: <facility_id>/<uuid>.jpg */
export function shutoffPhotoPath(facilityId, id) {
  return `${facilityId}/${id}.jpg`;
}

export async function readShutoffs(facilityId) {
  const { data, error } = await supabase.rpc("home_shutoff_read", { p_facility_id: facilityId });
  if (error) throw error;
  return data || [];
}

export async function saveShutoff(facilityId, kind, location, photoPath) {
  const { data, error } = await supabase.rpc("home_shutoff_save", {
    p_facility_id: facilityId, p_kind: kind, p_location: location || null, p_photo_path: photoPath || null,
  });
  if (error) return { ok: false, error: error.message };
  return data?.ok ? { ok: true } : { ok: false, error: data?.error || "Could not save." };
}

export async function uploadShutoffPhoto(facilityId, file) {
  try {
    const small = await shrinkImage(file);
    const path = shutoffPhotoPath(facilityId, crypto.randomUUID());
    const { error } = await supabase.storage.from(SHUTOFF_BUCKET).upload(path, small, { contentType: "image/jpeg", upsert: false });
    if (error) return { ok: false, error: error.message };
    return { ok: true, path };
  } catch (e) {
    if (e instanceof PhotoShrinkError) return { ok: false, error: e.message };
    return { ok: false, error: e?.message || "The photo could not be uploaded." };
  }
}

export async function shutoffPhotoUrl(path) {
  if (!path) return null;
  const { data, error } = await supabase.storage.from(SHUTOFF_BUCKET).createSignedUrl(path, SHUTOFF_SIGNED_URL_SECONDS);
  if (error) return null;
  return data?.signedUrl || null;
}
