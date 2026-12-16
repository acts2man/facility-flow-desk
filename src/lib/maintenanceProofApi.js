/**
 * Maintenance proof photos: every database / storage call in one place (private walkthrough-photos bucket, signed links only).
 * Never throws: resolves to { ok:true, ... } or { ok:false, error, notAvailable? }.
 */
import { supabase } from "@/lib/supabaseClient";
import { shrinkImage } from "@/lib/photoShrink";
import { proofFileProblem, proofSizeProblem } from "@/lib/maintenanceProofLogic";

export const PROOF_BUCKET = "walkthrough-photos";
const NOT_AVAILABLE = "Not available yet.";
const NO_ACCESS = "You do not have access to this.";

/** Any thrown / returned failure -> { ok:false, error }. A missing RPC (migration not applied yet) is "Not available yet.". */
export function normaliseProofError(error) {
  if (!error) return { ok: false, error: "Something went wrong. Please try again." };
  const text = `${error.code || ""} ${error.message || ""}`;
  if (/PGRST202|42883|Could not find the function|does not exist|404/i.test(text)) return { ok: false, error: NOT_AVAILABLE, notAvailable: true };
  if (error.code === "42501" || /permission denied|row-level security|not authorized/i.test(text)) return { ok: false, error: NO_ACCESS };
  return { ok: false, error: error.message || "Something went wrong. Please try again." };
}

async function rpc(name, args = {}) {
  try {
    const { data, error } = await supabase.rpc(name, args);
    if (error) return normaliseProofError(error);
    if (!data || typeof data !== "object") return { ok: false, error: "Not available yet.", notAvailable: true };
    if (data.ok === false) return { ok: false, error: data.error || "That could not be done." };
    return { ...data, ok: true };
  } catch (e) {
    return normaliseProofError(e);
  }
}

export const proofEnabled = () => rpc("maintenance_proof_enabled");
export const proofStatus = (taskId) => rpc("maintenance_proof_status", { p_task_id: taskId });
export const proofSubmit = (taskId, note = null) => rpc("maintenance_proof_submit", { p_task_id: taskId, p_note: note });
export const proofReview = (taskId, decision, note = null) =>
  rpc("maintenance_proof_review", { p_task_id: taskId, p_decision: decision, p_note: note });
export const proofReviewQueue = () => rpc("maintenance_proof_review_queue");

function randomId() {
  if (typeof crypto !== "undefined" && crypto.randomUUID) return crypto.randomUUID();
  const h = () => Math.floor(Math.random() * 0x10000).toString(16).padStart(4, "0");
  return `${h()}${h()}-${h()}-4${h().slice(1)}-a${h().slice(1)}-${h()}${h()}${h()}`;
}

/** Shrink, upload to <task_id>/<uuid>.jpg, then register it with the task. -> { ok } | { ok:false, error } */
export async function uploadProofPhoto(taskId, file) {
  const problem = proofFileProblem(file);
  if (problem) return { ok: false, error: problem };
  let small;
  try { small = await shrinkImage(file); } catch (e) { return { ok: false, error: e.message }; }
  const sizeProblem = proofSizeProblem(small);
  if (sizeProblem) return { ok: false, error: sizeProblem };
  const path = `${taskId}/${randomId()}.jpg`;
  try {
    const { error } = await supabase.storage.from(PROOF_BUCKET).upload(path, small, { contentType: "image/jpeg", upsert: false, cacheControl: "0" });
    if (error) return normaliseProofError(error);
  } catch (e) {
    return normaliseProofError(e);
  }
  return rpc("maintenance_proof_add", { p_task_id: taskId, p_path: path });
}

/** Signed links (5 minutes) for the photos a reader may see. -> { ok, urls: { [path]: url } } */
export async function proofPhotoUrls(paths) {
  if (!paths || !paths.length) return { ok: true, urls: {} };
  try {
    const { data, error } = await supabase.storage.from(PROOF_BUCKET).createSignedUrls(paths, 300);
    if (error) return normaliseProofError(error);
    const urls = {};
    for (const row of data || []) if (row.signedUrl) urls[row.path] = row.signedUrl;
    return { ok: true, urls };
  } catch (e) {
    return normaliseProofError(e);
  }
}
