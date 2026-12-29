// Anthem Recuperative Care: every database and storage call the card and the outside-homes dialog make. The tables have
// no client grant, so every read and write goes through the SECURITY DEFINER functions of migration
// 20261229153500_anthem_recup_track.sql; files go to the private bucket recup-home-documents (signed links only).
import { supabase } from "@/lib/supabaseClient";
import { RECUP_HOME_BUCKET, fileExt, homeDocPath } from "@/lib/recupTrack";

function unwrap({ data, error }) {
  if (error) throw error;
  return data;
}

export const getTrack = async (leadId) => unwrap(await supabase.rpc("recup_track_get", { p_lead_id: leadId }));
export const saveTrack = async (leadId, p) => unwrap(await supabase.rpc("recup_track_save", { p_lead_id: leadId, p }));
export const saveAuthorization = async (leadId, p) =>
  unwrap(await supabase.rpc("recup_authorization_save", { p_lead_id: leadId, p }));
export const recordDuty = async (leadId, kind, on = null, notes = null) =>
  unwrap(await supabase.rpc("recup_record", { p_lead_id: leadId, p_kind: kind, p_on: on, p_notes: notes }));
export const recordDischarge = async (leadId, date, kind, notes = null) =>
  unwrap(await supabase.rpc("recup_discharge", { p_lead_id: leadId, p_date: date, p_kind: kind, p_notes: notes }));

export const homesOverview = async () => unwrap(await supabase.rpc("recup_homes_overview"));
export const saveHome = async (p) => unwrap(await supabase.rpc("recup_home_save", { p }));
export const addHomeDocument = async (homeId, kind, path, label = null) =>
  unwrap(await supabase.rpc("recup_home_document_add", { p_home: homeId, p_kind: kind, p_path: path, p_label: label }));
export const addInspection = async (homeId, p) => unwrap(await supabase.rpc("recup_home_inspection_add", { p_home: homeId, p }));
export const saveCorrectiveAction = async (homeId, p) =>
  unwrap(await supabase.rpc("recup_corrective_action_save", { p_home: homeId, p }));

/** Upload a file under the home's folder; returns the stored path. */
export async function uploadHomeFile(homeId, kind, file) {
  const ext = fileExt(file?.name);
  if (!ext) throw new Error("Upload a PDF or a picture (PNG, JPG or WebP).");
  if (file.size > 20 * 1024 * 1024) throw new Error("That file is over 20 MB. Compress it and try again.");
  const path = homeDocPath(homeId, kind, crypto.randomUUID(), ext);
  unwrap(await supabase.storage.from(RECUP_HOME_BUCKET).upload(path, file, {
    contentType: file.type || undefined, upsert: false, cacheControl: "0",
  }));
  return path;
}

/** Open a stored file in a new tab through a short signed link. */
export async function openHomeFile(path) {
  const tab = window.open("about:blank", "_blank");
  try {
    const d = unwrap(await supabase.storage.from(RECUP_HOME_BUCKET).createSignedUrl(path, 120));
    if (tab) tab.location.href = d.signedUrl;
    else window.location.assign(d.signedUrl);
  } catch (e) {
    if (tab) tab.close();
    throw e;
  }
}
