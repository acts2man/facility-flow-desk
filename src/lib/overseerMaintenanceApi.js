/**
 * Maintenance group and repair queue: every database call, in one place.
 * Only the contract RPCs and the private walkthrough-photos bucket are used;
 * no table is touched. Every function resolves to { ok:true, ... } or
 * { ok:false, error, notAvailable? } and never throws, so a missing RPC (the
 * migration not merged yet) shows "Not available yet." instead of crashing.
 * Contract: docs/overseer-portal/CONTRACT.md sections 5 and 6.
 */
import { supabase } from "@/lib/supabaseClient";
import { NOT_AVAILABLE, NO_ACCESS } from "@/lib/overseerMaintenanceLogic";

export const PHOTO_BUCKET = "walkthrough-photos";

function isMissingRpc(error) {
  const text = `${error?.code || ""} ${error?.message || ""}`;
  return /PGRST202|42883|Could not find the function|does not exist|404/i.test(text);
}

/** Turn any thrown/returned failure into { ok:false, error }. */
export function normaliseError(error) {
  if (!error) return { ok: false, error: "Something went wrong. Please try again." };
  if (isMissingRpc(error)) return { ok: false, error: NOT_AVAILABLE, notAvailable: true };
  if (error.code === "42501" || /permission denied/i.test(error.message || "")) {
    return { ok: false, error: NO_ACCESS };
  }
  return { ok: false, error: error.message || "Something went wrong. Please try again." };
}

async function rpc(name, args = {}) {
  try {
    const { data, error } = await supabase.rpc(name, args);
    if (error) return normaliseError(error);
    if (!data || typeof data !== "object") return { ok: false, error: NOT_AVAILABLE, notAvailable: true };
    if (data.ok === false) return { ok: false, error: data.error || "That could not be done." };
    return { ...data, ok: true };
  } catch (e) {
    return normaliseError(e);
  }
}

export const listMembers = () => rpc("maintenance_members_list");
export const addMember = (userId) => rpc("maintenance_member_add", { p_user_id: userId });
export const setPrimary = (userId) => rpc("maintenance_member_set_primary", { p_user_id: userId });
export const removeMember = (userId) => rpc("maintenance_member_remove", { p_user_id: userId });

export const listRepairs = (status = "open") => rpc("maintenance_repair_list", { p_status: status });
export const markOnIt = (taskId) => rpc("maintenance_mark_on_it", { p_task_id: taskId });
export const takeOver = (taskId) => rpc("maintenance_take_over", { p_task_id: taskId });
/** Leadership only: hand a walkthrough repair to an active Maintenance member. */
export const reassignRepair = (taskId, userId) =>
  rpc("walkthrough_task_reassign", { p_task_id: taskId, p_new_assignee: userId });
/** The holder of a repair (or leadership) asks the person who submitted the finding a question. Changes nothing on the task. */
export const askQuestion = (taskId, question) =>
  rpc("walkthrough_task_ask", { p_task_id: taskId, p_question: question });
/** Maintenance member: flag a large item (30-day deadline starts today) and say fix or buy new. Buy new opens one buy task. */
export const setRepairPlan = (taskId, large, plan, note = null) =>
  rpc("maintenance_set_repair_plan", { p_task_id: taskId, p_large: !!large, p_plan: plan, p_note: note });
export const closeRepair = (taskId, note, photoPath = null) =>
  rpc("maintenance_close", { p_task_id: taskId, p_note: note, p_photo_path: photoPath });

/** -> { ok, setting: "optional" | "required" }. Failure falls back to optional on the screen. */
export const getClosePhotoSetting = () => rpc("maintenance_close_photo_setting");

function randomId() {
  if (typeof crypto !== "undefined" && crypto.randomUUID) return crypto.randomUUID();
  return `${Date.now().toString(16)}-${Math.random().toString(16).slice(2)}`;
}

/**
 * Upload the closing photo to <task_id>/<uuid>.jpg in the private bucket.
 * photoShrink.js (owned by the walkthrough builder) did not exist when this was
 * written, so the file is uploaded as chosen; the bucket policy caps it at 1 MB.
 * -> { ok, path } | { ok:false, error }
 */
export async function uploadClosingPhoto(taskId, file) {
  if (!file) return { ok: false, error: "Choose a photo first." };
  if (file.size && file.size > 1024 * 1024) {
    return { ok: false, error: "That photo is too big (over 1 MB). Take it again at a lower quality." };
  }
  const path = `${taskId}/${randomId()}.jpg`;
  try {
    const { error } = await supabase.storage.from(PHOTO_BUCKET).upload(path, file, {
      contentType: file.type || "image/jpeg",
      upsert: false,
      cacheControl: "0",
    });
    if (error) return normaliseError(error);
    return { ok: true, path };
  } catch (e) {
    return normaliseError(e);
  }
}

/** Active CRM logins for the member picker (same source as the internal chat picker). */
export async function listPickableUsers(base44) {
  try {
    const res = await base44.functions.invoke("listInternalChatUsers", {});
    return { ok: true, users: res?.data?.users || [] };
  } catch (e) {
    return normaliseError(e);
  }
}
