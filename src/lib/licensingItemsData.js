/**
 * Licensing — data layer (licensing_* tables, the licensing_item_* RPCs,
 * the private licensing-documents bucket). Pure helpers live in
 * src/lib/licensingItems.js.
 *
 * ACCESS lives in the database: every table, the bucket and the RPCs are gated
 * by public.is_licensing_access() (Remove: is_licensing_admin()). A seat without it gets zero rows /
 * "Not authorized", whatever this module is asked to do.
 *
 * RULES
 *  1. Create, Log update, Move stage, Resolve and Remove go through the RPCs —
 *     they keep the item, its history and its ONE review task in step in a
 *     single transaction. A direct write of stage/task_id/resolution/removal is
 *     refused.
 *  2. The bucket is private. Bytes are read only through a ~60s signed URL;
 *     rows store storage_path, never a URL.
 *  3. Items and documents are soft-deleted. Nothing is hard-deleted.
 *  4. Every read carries an explicit limit.
 */

import { supabase } from "@/lib/supabaseClient";
import { LICENSING_DOCUMENTS_BUCKET, MAX_DOCUMENT_BYTES, SIGNED_URL_SECONDS } from "@/lib/licensingItems";
import { SYSTEM_ROLES } from "@/lib/userVisibility";

export const ROW_LIMIT = 500;

/** Editable licensing_item columns (Overview tab / Add item). llc_id is derived when a facility is set. */
export const ITEM_FIELDS = [
  "kind", "nickname", "description", "enforcement_action_type", "facility_id", "llc_id", "licensee_name",
  "ccld_number", "address", "status_summary", "responsible_person", "responsible_user_id", "next_deadline_date", "target_date",
  "review_every_days", "review_weekday", "notes", "resolution_text",
];

const unwrap = ({ data, error }) => {
  if (error) throw new Error(error.message || "Request failed");
  return data;
};

// ── Reads ────────────────────────────────────────────────────────────────────

/** List rows. Removed items are excluded here (and in filterItems). */
export async function listItemSummaries() {
  return unwrap(await supabase.from("licensing_item_summary").select("*")
    .is("deleted_at", null).order("nickname").limit(ROW_LIMIT)) || [];
}

/** Open and resolved licensing items for one home (care-home Facility Licensing tab). Removed items excluded. */
export async function listItemSummariesForFacility(facilityId) {
  return unwrap(await supabase.from("licensing_item_summary").select("*")
    .eq("facility_id", facilityId).is("deleted_at", null)
    .order("next_deadline_date", { ascending: true, nullsFirst: false }).limit(ROW_LIMIT)) || [];
}

export async function getItem(id) {
  return unwrap(await supabase.from("licensing_item").select("*").eq("id", id).maybeSingle());
}

export async function getItemSummary(id) {
  return unwrap(await supabase.from("licensing_item_summary").select("*").eq("id", id).maybeSingle());
}

export async function listStageEvents(itemId) {
  return unwrap(await supabase.from("licensing_stage_event").select("*")
    .eq("item_id", itemId).order("created_at", { ascending: true }).limit(ROW_LIMIT)) || [];
}

export async function listUpdates(itemId) {
  return unwrap(await supabase.from("licensing_update").select("*")
    .eq("item_id", itemId).order("update_date", { ascending: false })
    .order("created_at", { ascending: false }).limit(ROW_LIMIT)) || [];
}

export async function listDocuments(itemId) {
  return unwrap(await supabase.from("licensing_document").select("*")
    .eq("item_id", itemId).is("deleted_at", null)
    .order("uploaded_at", { ascending: false }).limit(ROW_LIMIT)) || [];
}

/** LLC rows for pickers and labels (names, never bare codes on screen). */
export async function listLlcs() {
  return unwrap(await supabase.from("llc").select("llc_id, name, dba_name, status").order("name").limit(ROW_LIMIT)) || [];
}

/** Facility rows for the optional "home" picker; llc_id drives the item's LLC. */
export async function listFacilities() {
  return unwrap(await supabase.from("facility").select("id, name, home_number, llc_id, status")
    .order("name").limit(ROW_LIMIT)) || [];
}

/**
 * People for author labels — only the ids actually shown — plus every
 * SYSTEM-role assignment, so a system-role author renders as "CRM Admin".
 * Matched by case-insensitive email inside isSystemUser (never an exact-case
 * .in() on email, which would fail OPEN and show the real name).
 * @param {string[]} ids
 */
export async function listAuthorDirectory(ids) {
  const unique = [...new Set((ids || []).filter(Boolean))];
  if (!unique.length) return { userById: {}, roleRows: [] };
  const userRows = unwrap(await supabase.from("user_profile")
    .select("id, first_name, last_name, display_name, email").in("id", unique).limit(ROW_LIMIT)) || [];
  const roleRows = unwrap(await supabase.from("functional_assignment").select("user_email, assigned_role")
    .in("assigned_role", SYSTEM_ROLES).limit(ROW_LIMIT)) || [];
  return { userById: Object.fromEntries(userRows.map((u) => [u.id, u])), roleRows };
}

// ── Writes (RPCs) ────────────────────────────────────────────────────────────

const clean = (obj) => Object.fromEntries(
  Object.entries(obj || {})
    .filter(([k]) => ITEM_FIELDS.includes(k) || k === "stage" || k === "stage_reached_on")
    .map(([k, v]) => [k, v === "" ? null : v]),
);

export async function createItem(fields) {
  return unwrap(await supabase.rpc("licensing_item_create", { p_item: clean(fields) }));
}

export async function logUpdate({ itemId, note, updateDate, nextReviewDate }) {
  return unwrap(await supabase.rpc("licensing_item_log_update", {
    p_item_id: itemId,
    p_note: note,
    p_update_date: updateDate || null,
    p_next_review_date: nextReviewDate || null,
  }));
}

export async function moveStage({ itemId, stage, reachedOn }) {
  return unwrap(await supabase.rpc("licensing_item_move_stage", {
    p_item_id: itemId, p_stage: stage, p_reached_on: reachedOn || null,
  }));
}

export async function resolveItem({ itemId, outcome, resolutionText, resolvedOn }) {
  return unwrap(await supabase.rpc("licensing_item_resolve", {
    p_item_id: itemId,
    p_outcome: outcome,
    p_resolution_text: resolutionText || null,
    p_resolved_on: resolvedOn || null,
  }));
}

/** Tick a deadline / target-date task done (its assignee, or an Executive Director / App Manager; enforced in the RPC). */
export async function markDatedTaskDone(taskId) {
  return unwrap(await supabase.rpc("licensing_task_mark_done", { p_task_id: taskId }));
}

/** Soft delete (executive_director / app_manager only — enforced in the RPC): the item leaves the list, the tile and every queue; its task is cancelled; history stays. */
export async function removeItem({ itemId, reason }) {
  return unwrap(await supabase.rpc("licensing_item_remove", { p_item_id: itemId, p_reason: reason || null }));
}

// ── Writes ───────────────────────────────────────────────

/**
 * Overview "Save" → licensing_item_update. An RPC, not a table write: the
 * responsible person and the two dates each own a task, and the RPC keeps the
 * tasks in step (the database refuses a direct write of those columns).
 */
export async function updateItem(id, fields) {
  const patch = clean(fields);
  delete patch.kind; // fixed after creation (the database refuses a change)
  delete patch.stage;
  delete patch.stage_reached_on;
  return unwrap(await supabase.rpc("licensing_item_update", { p_item_id: id, p_fields: patch }));
}

// ── Documents ────────────────────────────────────────────────────────────────

export function sanitizeFileName(name) {
  const safe = String(name || "file").replace(/[^a-zA-Z0-9._-]/g, "_");
  return safe.length > 120 ? safe.slice(-120) : safe;
}

function randomId() {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") return crypto.randomUUID();
  return `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

/** `{item_id}/{uuid}-{sanitized_file_name}` */
export function buildLicensingStoragePath(itemId, fileName) {
  return `${itemId}/${randomId()}-${sanitizeFileName(fileName)}`;
}

/**
 * Upload one file and write its licensing_document row. The object goes first;
 * the row only once the bytes exist. (The bucket has no delete policy, so a
 * row-insert failure leaves an unreferenced object visible only to the same
 * executive seats; the error is surfaced so it can be retried.)
 */
export async function uploadDocument({ itemId, file, documentType, title, documentDate }) {
  if (!file) throw new Error("No file selected.");
  if (file.size > MAX_DOCUMENT_BYTES) throw new Error(`${file.name} is larger than 50 MB.`);
  const path = buildLicensingStoragePath(itemId, file.name);
  const { error: upErr } = await supabase.storage.from(LICENSING_DOCUMENTS_BUCKET)
    .upload(path, file, { upsert: false, contentType: file.type || "application/octet-stream" });
  if (upErr) throw new Error(upErr.message);
  return unwrap(await supabase.from("licensing_document").insert({
    item_id: itemId,
    document_type: documentType,
    title: title || null,
    file_name: file.name || "file",
    storage_path: path,
    mime_type: file.type || null,
    file_size_bytes: Number.isFinite(file.size) ? file.size : null,
    document_date: documentDate || null,
  }).select("*").maybeSingle());
}

/** A ~60-second signed URL — the ONLY way to open a licensing document. */
export async function getDocumentSignedUrl(doc) {
  if (!doc?.storage_path) throw new Error("This document has no file on record.");
  const { data, error } = await supabase.storage.from(LICENSING_DOCUMENTS_BUCKET)
    .createSignedUrl(doc.storage_path, SIGNED_URL_SECONDS);
  if (error) throw new Error(error.message);
  if (!data?.signedUrl) throw new Error("Could not open this document.");
  return data.signedUrl;
}

export async function softDeleteDocument(id) {
  return unwrap(await supabase.from("licensing_document")
    .update({ deleted_at: new Date().toISOString() }).eq("id", id).select("id").maybeSingle());
}
