/**
 * Lawsuits — data layer (legal_* tables, the review RPCs, the private
 * legal-documents bucket). Pure helpers live in src/lib/legalCases.js.
 *
 * ACCESS lives in the database: every table, the bucket and the RPCs are gated
 * by public.is_legal_exec(). A seat without it gets zero rows / "Not
 * authorized", whatever this module is asked to do.
 *
 * RULES
 *  1. Create, Log update, Move stage and Resolve go through the RPCs — they
 *     keep the case, its history and its ONE review task in step in a single
 *     transaction. A direct write of legal_case.stage/task_id is refused.
 *  2. The bucket is private. Bytes are read only through a ~60s signed URL;
 *     rows store storage_path, never a URL.
 *  3. Documents are soft-deleted (deleted_at). Nothing is hard-deleted.
 *  4. Every read carries an explicit limit.
 *  5. Parties and court dates are written ONLY through the legal_party_* /
 *     legal_court_date_* RPCs (a direct write is refused by a trigger) and are
 *     soft-deleted (Remove).
 *  6. "Our strategy" is written ONLY through legal_case_set_strategy
 *     (setStrategy). It is never in CASE_FIELDS, so updateCase cannot send it.
 */

import { supabase } from "@/lib/supabaseClient";
import { LEGAL_DOCUMENTS_BUCKET, MAX_DOCUMENT_BYTES, SIGNED_URL_SECONDS, withCaseNumbers } from "@/lib/legalCases";
import { SYSTEM_ROLES } from "@/lib/userVisibility";

export const ROW_LIMIT = 500;

/** Editable legal_case columns (Overview tab / Add case). */
export const CASE_FIELDS = [
  "nickname", "legal_name", "case_number", "court", "llc_id", "discovery_turn", "status_summary",
  "served_on", "individuals_named", "individuals_removed", "individuals_removed_on",
  "attorney_name", "attorney_firm", "amount_claimed", "review_every_days", "review_weekday", "notes",
  "settlement_total", "settlement_lump_sum", "settlement_installment_amount", "settlement_installment_count",
  "resolution_text", "judge", "department", "also_known_as", "court_url",
];

/** Header fields legal_case_create does not take; createCase saves them right after. */
const CASE_HEADER_FIELDS = ["judge", "department", "also_known_as", "court_url"];

const unwrap = ({ data, error }) => {
  if (error) throw new Error(error.message || "Request failed");
  return data;
};

// ── Reads ────────────────────────────────────────────────────────────────────

/** List rows. The view has no case_number, so it is read from legal_case (two columns only) and joined on. */
export async function listCaseSummaries() {
  const [summaries, numbers] = await Promise.all([
    supabase.from("legal_case_summary").select("*").order("nickname").limit(ROW_LIMIT),
    supabase.from("legal_case").select("id, case_number").limit(ROW_LIMIT),
  ]);
  return withCaseNumbers(unwrap(summaries) || [], unwrap(numbers) || []);
}

export async function getCase(id) {
  return unwrap(await supabase.from("legal_case").select("*").eq("id", id).maybeSingle());
}

export async function getCaseSummary(id) {
  return unwrap(await supabase.from("legal_case_summary").select("*").eq("id", id).maybeSingle());
}

export async function listStageEvents(caseId) {
  return unwrap(await supabase.from("legal_case_stage_event").select("*")
    .eq("case_id", caseId).order("created_at", { ascending: true }).limit(ROW_LIMIT)) || [];
}

export async function listUpdates(caseId) {
  return unwrap(await supabase.from("legal_case_update").select("*")
    .eq("case_id", caseId).order("update_date", { ascending: false })
    .order("created_at", { ascending: false }).limit(ROW_LIMIT)) || [];
}

export async function listPayments(caseId) {
  return unwrap(await supabase.from("legal_payment").select("*")
    .eq("case_id", caseId).order("paid_on", { ascending: false }).limit(ROW_LIMIT)) || [];
}

export async function listDocuments(caseId) {
  return unwrap(await supabase.from("legal_document").select("*")
    .eq("case_id", caseId).is("deleted_at", null)
    .order("uploaded_at", { ascending: false }).limit(ROW_LIMIT)) || [];
}

export async function listParties(caseId) {
  return unwrap(await supabase.from("legal_party").select("*")
    .eq("case_id", caseId).is("deleted_at", null)
    .order("created_at", { ascending: true }).limit(ROW_LIMIT)) || [];
}

export async function listCourtDates(caseId) {
  return unwrap(await supabase.from("legal_court_date").select("*")
    .eq("case_id", caseId).is("deleted_at", null)
    .order("event_date", { ascending: true }).limit(ROW_LIMIT)) || [];
}

/** LLC rows for pickers and labels (names, never bare codes on screen). */
export async function listLlcs() {
  return unwrap(await supabase.from("llc").select("llc_id, name, dba_name, status").order("name").limit(ROW_LIMIT)) || [];
}

/**
 * People for author labels — only the ids actually shown — plus their
 * functional role, so a SYSTEM-role author renders as "CRM Admin".
 * @param {string[]} ids
 */
export async function listAuthorDirectory(ids) {
  const unique = [...new Set((ids || []).filter(Boolean))];
  if (!unique.length) return { userById: {}, roleRows: [] };
  const userRows = unwrap(await supabase.from("user_profile")
    .select("id, first_name, last_name, display_name, email").in("id", unique).limit(ROW_LIMIT)) || [];
  // Every SYSTEM-role assignment (a handful of rows). Matched to the profiles by
  // case-insensitive email inside isSystemUser — never an exact-case .in() on
  // email, which would miss a differently-cased address and fail OPEN (show
  // the real name).
  const roleRows = unwrap(await supabase.from("functional_assignment").select("user_email, assigned_role")
    .in("assigned_role", SYSTEM_ROLES).limit(ROW_LIMIT)) || [];
  return { userById: Object.fromEntries(userRows.map((u) => [u.id, u])), roleRows };
}

/**
 * Dashboard tile source. Returns [] for any seat whose source predicates all
 * fail — the database returns no rows, not even a count.
 */
export async function listReviewDueItems() {
  return unwrap(await supabase.rpc("review_due_items")) || [];
}

// ── Writes (RPCs) ────────────────────────────────────────────────────────────

const clean = (obj) => Object.fromEntries(
  Object.entries(obj || {})
    .filter(([k]) => CASE_FIELDS.includes(k) || k === "stage" || k === "stage_reached_on")
    .map(([k, v]) => [k, v === "" ? null : v]),
);

export async function createCase(fields) {
  const row = unwrap(await supabase.rpc("legal_case_create", { p_case: clean(fields) }));
  // legal_case_create predates judge / department / also-known-as / court link;
  // save any that were filled with a normal (RLS-gated, audited) update.
  const header = Object.fromEntries(CASE_HEADER_FIELDS
    .filter((k) => fields?.[k] !== undefined && fields?.[k] !== null && String(fields[k]).trim() !== "")
    .map((k) => [k, String(fields[k]).trim()]));
  if (row?.id && Object.keys(header).length) {
    const { error } = await supabase.from("legal_case").update(header).eq("id", row.id);
    if (error) throw new Error(`The case was added, but judge / department / court link were not saved: ${error.message}`);
  }
  return row;
}

export async function logUpdate({ caseId, note, updateDate, nextReviewDate }) {
  return unwrap(await supabase.rpc("legal_case_log_update", {
    p_case_id: caseId,
    p_note: note,
    p_update_date: updateDate || null,
    p_next_review_date: nextReviewDate || null,
  }));
}

export async function moveStage({ caseId, stage, reachedOn }) {
  return unwrap(await supabase.rpc("legal_case_move_stage", {
    p_case_id: caseId, p_stage: stage, p_reached_on: reachedOn || null,
  }));
}

export async function resolveCase({ caseId, resolutionType, resolutionText, amountPaid, resolvedOn }) {
  return unwrap(await supabase.rpc("legal_case_resolve", {
    p_case_id: caseId,
    p_resolution_type: resolutionType,
    p_resolution_text: resolutionText || null,
    p_amount_paid: Number(amountPaid),
    p_resolved_on: resolvedOn || null,
  }));
}

/**
 * "Our strategy" — saved ONLY through legal_case_set_strategy (the stamp
 * trigger refuses a direct write of our_strategy / strategy_updated_*). The
 * RPC trims, stores blank as NULL and stamps who/when. Last save wins.
 */
export async function setStrategy({ caseId, strategy }) {
  return unwrap(await supabase.rpc("legal_case_set_strategy", {
    p_case_id: caseId,
    p_strategy: strategy ?? "",
  }));
}

// ── Parties & court dates (RPCs only) ───────────────────────────────────────

const PARTY_FIELDS = ["name", "side", "is_our_side", "attorney_name", "attorney_firm",
  "default_status", "default_status_date", "notes"];
const COURT_DATE_FIELDS = ["event_type", "event_date", "event_time", "department", "location", "status", "notes"];
const pick = (fields, obj) => Object.fromEntries(
  fields.map((k) => [k, obj?.[k] === "" || obj?.[k] === undefined ? null : obj[k]]),
);

export async function addParty(caseId, party) {
  return unwrap(await supabase.rpc("legal_party_add", { p_case_id: caseId, p_party: pick(PARTY_FIELDS, party) }));
}
export async function updateParty(id, party) {
  return unwrap(await supabase.rpc("legal_party_update", { p_party_id: id, p_party: pick(PARTY_FIELDS, party) }));
}
/** Soft delete (kept in the table and the case audit). */
export async function removeParty(id) {
  return unwrap(await supabase.rpc("legal_party_remove", { p_party_id: id }));
}

export async function addCourtDate(caseId, courtDate) {
  return unwrap(await supabase.rpc("legal_court_date_add", { p_case_id: caseId, p_court_date: pick(COURT_DATE_FIELDS, courtDate) }));
}
export async function updateCourtDate(id, courtDate) {
  return unwrap(await supabase.rpc("legal_court_date_update", { p_court_date_id: id, p_court_date: pick(COURT_DATE_FIELDS, courtDate) }));
}
/** Soft delete (kept in the table and the case audit). */
export async function removeCourtDate(id) {
  return unwrap(await supabase.rpc("legal_court_date_remove", { p_court_date_id: id }));
}

// ── Writes (direct, RLS-gated) ───────────────────────────────────────────────

export async function updateCase(id, fields) {
  const patch = clean(fields);
  delete patch.stage;
  delete patch.stage_reached_on;
  return unwrap(await supabase.from("legal_case").update(patch).eq("id", id).select("*").maybeSingle());
}

const PAYMENT_FIELDS = ["paid_on", "payee", "payment_type", "amount", "paid_by_llc_id", "memo"];
const cleanPayment = (p) => Object.fromEntries(
  PAYMENT_FIELDS.map((k) => [k, p?.[k] === "" ? null : p?.[k] ?? null]),
);

export async function addPayment(caseId, payment) {
  return unwrap(await supabase.from("legal_payment").insert({ case_id: caseId, ...cleanPayment(payment) }).select("*").maybeSingle());
}

export async function updatePayment(id, payment) {
  return unwrap(await supabase.from("legal_payment").update(cleanPayment(payment)).eq("id", id).select("*").maybeSingle());
}

/** Removes a mistaken payment entry (audited in legal_audit). */
export async function removePayment(id) {
  unwrap(await supabase.from("legal_payment").delete().eq("id", id));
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

/** `{case_id}/{uuid}-{sanitized_file_name}` */
export function buildLegalStoragePath(caseId, fileName) {
  return `${caseId}/${randomId()}-${sanitizeFileName(fileName)}`;
}

/**
 * Upload one file and write its legal_document row. The object goes first; the
 * row only once the bytes exist. (The bucket has no delete policy — files are
 * kept — so a row-insert failure leaves an unreferenced object visible only to
 * the same executive seats; the error is surfaced so it can be retried.)
 */
export async function uploadDocument({ caseId, file, documentType, title, documentDate }) {
  if (!file) throw new Error("No file selected.");
  if (file.size > MAX_DOCUMENT_BYTES) throw new Error(`${file.name} is larger than 50 MB.`);
  const path = buildLegalStoragePath(caseId, file.name);
  const { error: upErr } = await supabase.storage.from(LEGAL_DOCUMENTS_BUCKET)
    .upload(path, file, { upsert: false, contentType: file.type || "application/octet-stream" });
  if (upErr) throw new Error(upErr.message);
  return unwrap(await supabase.from("legal_document").insert({
    case_id: caseId,
    document_type: documentType,
    title: title || null,
    file_name: file.name || "file",
    storage_path: path,
    mime_type: file.type || null,
    file_size_bytes: Number.isFinite(file.size) ? file.size : null,
    document_date: documentDate || null,
  }).select("*").maybeSingle());
}

/** A ~60-second signed URL — the ONLY way to open a legal document. */
export async function getDocumentSignedUrl(doc) {
  if (!doc?.storage_path) throw new Error("This document has no file on record.");
  const { data, error } = await supabase.storage.from(LEGAL_DOCUMENTS_BUCKET)
    .createSignedUrl(doc.storage_path, SIGNED_URL_SECONDS);
  if (error) throw new Error(error.message);
  if (!data?.signedUrl) throw new Error("Could not open this document.");
  return data.signedUrl;
}

export async function softDeleteDocument(id) {
  return unwrap(await supabase.from("legal_document")
    .update({ deleted_at: new Date().toISOString() }).eq("id", id).select("id").maybeSingle());
}
