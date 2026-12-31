// Calls for the Licensing & Ombudsman visits tab. Reads go through the same visit tables the Operations > Licensing tab
// uses; every write goes through the one database function facility_visit_save().
import { supabase } from "@/lib/supabaseClient";
import { buildStoragePath, FACILITY_DOCUMENTS_BUCKET } from "@/lib/facilityDocumentsData";
import { shrinkImage } from "@/lib/photoShrink";

const LIMIT = 500;

export async function listVisitsForHome(facilityId) {
  const { data: visits, error } = await supabase
    .from("facility_licensing_visit")
    // "*" so civil_penalty_imposed (migration 20261230161500) is read once it is live, without breaking before.
    .select("*")
    .eq("facility_id", facilityId)
    .order("visit_date", { ascending: false })
    .limit(LIMIT);
  if (error) throw error;
  if (!visits?.length) return [];
  const { data: cites, error: e2 } = await supabase
    .from("facility_licensing_deficiency")
    // "*" so the screen keeps working whether or not responsible_staff_id (migration 20261230104500) is live yet.
    .select("*")
    .in("visit_id", visits.map(v => v.id))
    .order("created_at", { ascending: true })
    .limit(LIMIT * 4);
  if (e2) throw e2;
  const by = new Map();
  for (const c of cites || []) {
    if (!by.has(c.visit_id)) by.set(c.visit_id, []);
    by.get(c.visit_id).push(c);
  }
  return visits.map(v => ({ ...v, deficiencies: by.get(v.id) || [] }));
}

export async function listResponsibleCandidates(facilityId) {
  const { data, error } = await supabase.rpc("facility_visit_responsible_candidates", { p_facility: facilityId });
  if (error) throw error;
  return data || [];
}

/** The home's licensee(s), administrator(s) and caregivers listed as staff: the "who was on site" pick list. */
export async function listOnsiteCandidates(facilityId) {
  const { data, error } = await supabase.rpc("facility_visit_onsite_candidates", { p_facility: facilityId });
  if (error) throw error;
  return data || [];
}

/** Who was recorded as on site for one visit. */
export async function listVisitOnsite(visitId) {
  const { data, error } = await supabase.rpc("facility_visit_onsite_list", { p_visit: visitId });
  if (error) throw error;
  return data || [];
}

/** Replace the visit's on-site list (staff ids). Returns how many are saved. */
export async function setVisitOnsite(visitId, staffIds) {
  const { data, error } = await supabase.rpc("facility_visit_set_onsite", { p_visit: visitId, p_staff: staffIds });
  if (error) throw error;
  return data;
}

export async function saveVisit({ facilityId, visitId = null, visit, citations = [], remove = [] }) {
  const { data, error } = await supabase.rpc("facility_visit_save", {
    p_facility: facilityId,
    p_visit_id: visitId,
    p_visit: visit,
    p_citations: citations,
    p_remove: remove,
  });
  if (error) throw error;
  return data;
}

/**
 * Photos and documents picked on the visit form (owner request 2026-12-29). Each file is uploaded to
 * <home>/licensing_visit/ in the private facility-documents bucket, then recorded on the visit by
 * facility_visit_attach_document(), which an Administrator Overseer may call for her own homes.
 * Returns { added, failed: [{ name, message }] }; one bad file never stops the others.
 */
export async function attachVisitFiles({ facilityId, visitId, files }) {
  const out = { added: 0, failed: [] };
  for (const file of Array.from(files || [])) {
    try {
      const path = buildStoragePath(facilityId, "licensing_visit", file.name || "photo.jpg");
      const { error: upErr } = await supabase.storage.from(FACILITY_DOCUMENTS_BUCKET)
        .upload(path, file, { upsert: false, contentType: file.type || "application/octet-stream" });
      if (upErr) throw upErr;
      const { error } = await supabase.rpc("facility_visit_attach_document", {
        p_visit: visitId, p_storage_path: path, p_file_name: file.name || "photo.jpg",
        p_mime_type: file.type || null, p_file_size: Number.isFinite(file.size) ? file.size : null, p_document_type: null,
      });
      if (error) throw error;
      out.added += 1;
    } catch (e) {
      out.failed.push({ name: file.name || "file", message: e?.message || String(e) });
    }
  }
  return out;
}

// The edge function refuses anything over 4.5 MB (supabase/functions/_shared/visitReportRead.ts MAX_REPORT_BYTES).
const MAX_SCAN_BYTES = Math.floor(4.5 * 1024 * 1024);
const SCAN_REASONS = {
  not_a_visit_report: "That file does not look like a licensing or ombudsman visit report.",
  rate_limited: "Too many scans in the last hour. Try again later, or type it in.",
  file_too_large: "That file is too large to read. Use a smaller scan or a photo of each page.",
  unsupported_file: "Use a photo (JPG or PNG) or a PDF.",
  not_allowed: "You cannot use visits for this home.",
  timeout: "The scan took too long to read. Try again, or type it in.",
};

/**
 * Upload a scanned visit report to <home>/licensing_visit/ and ask the AI to read it (edge function read-visit-report).
 * Returns { ok: true, read, path, file } or { ok: false, message, path? }. Never throws. The uploaded file is attached to
 * the visit after Save, like any other file picked on the form.
 */
export async function scanVisitReport({ facilityId, file }, timeoutMs = 90000) {
  let toSend = file;
  try {
    const isImage = /^image\//.test(file?.type || "");
    if (isImage && file.size > MAX_SCAN_BYTES) toSend = await shrinkImage(file);
    if (!isImage && file?.type !== "application/pdf" && !/\.pdf$/i.test(file?.name || "")) {
      return { ok: false, message: SCAN_REASONS.unsupported_file };
    }
    if (toSend.size > MAX_SCAN_BYTES) return { ok: false, message: SCAN_REASONS.file_too_large };
  } catch (e) {
    return { ok: false, message: e?.message || "That photo could not be read." };
  }
  const name = toSend.name && /\.(png|jpe?g|webp|pdf)$/i.test(toSend.name) ? toSend.name : (isPdf(toSend) ? "report.pdf" : "report.jpg");
  const path = buildStoragePath(facilityId, "licensing_visit", name);
  const { error: upErr } = await supabase.storage.from(FACILITY_DOCUMENTS_BUCKET)
    .upload(path, toSend, { upsert: false, contentType: toSend.type || "application/octet-stream" });
  if (upErr) return { ok: false, message: upErr.message || "The scan did not upload." };
  let timer;
  try {
    const call = supabase.functions.invoke("read-visit-report", { body: { facility_id: facilityId, file_path: path } });
    const timeout = new Promise((resolve) => { timer = setTimeout(() => resolve({ data: { ok: false, reason: "timeout" }, error: null }), timeoutMs); });
    const { data, error } = await Promise.race([call, timeout]);
    if (!error && data?.ok && data.read) return { ok: true, read: data.read, path, file: toSend };
    const reason = data?.reason || (error?.context?.status === 429 ? "rate_limited" : error?.context?.status === 403 ? "not_allowed" : "");
    return { ok: false, path, file: toSend, message: SCAN_REASONS[reason] || "The scan could not be read. You can still type the visit in." };
  } catch {
    return { ok: false, path, file: toSend, message: "The scan could not be read. You can still type the visit in." };
  } finally {
    clearTimeout(timer);
  }
}

function isPdf(f) {
  return f?.type === "application/pdf" || /\.pdf$/i.test(f?.name || "");
}

/** Record files that are ALREADY uploaded to <home>/licensing_visit/ (a scanned report) as documents on the visit. */
export async function attachUploadedVisitFiles({ visitId, uploads }) {
  const out = { added: 0, failed: [] };
  for (const u of uploads || []) {
    const { error } = await supabase.rpc("facility_visit_attach_document", {
      p_visit: visitId, p_storage_path: u.path, p_file_name: u.name || "report",
      p_mime_type: u.type || null, p_file_size: Number.isFinite(u.size) ? u.size : null, p_document_type: null,
    });
    if (error) out.failed.push({ name: u.name || "report", message: error.message });
    else out.added += 1;
  }
  return out;
}

// ── Civil penalties (owner request 2026-12-29) ─────────────────────────────────────────────────────────────────────
// The penalty rows have no direct client grant; every read and write is a database function.

/** The civil penalties on this home's visits (Visits tab). Empty when the migration is not live yet. */
export async function listPenaltiesForHome(facilityId) {
  const { data, error } = await supabase.rpc("facility_visit_penalties_for_home", { p_facility: facilityId });
  if (error) {
    if (error.code === "PGRST202" || error.code === "42883") return [];
    throw error;
  }
  return data || [];
}

/**
 * Upload photos of the penalty notice or invoice to <home>/civil_penalty/<penalty>/ in the private facility-documents
 * bucket, then record each with facility_visit_penalty_attach(). kind = "notice" | "invoice" | "receipt".
 * Returns { added, failed: [{ name, message }] }; one bad file never stops the others.
 */
export async function attachPenaltyFiles({ facilityId, penaltyId, kind, files }) {
  const out = { added: 0, failed: [] };
  for (const file of Array.from(files || [])) {
    try {
      const path = buildStoragePath(facilityId, `civil_penalty/${penaltyId}`, file.name || "photo.jpg");
      const { error: upErr } = await supabase.storage.from(FACILITY_DOCUMENTS_BUCKET)
        .upload(path, file, { upsert: false, contentType: file.type || "application/octet-stream" });
      if (upErr) throw upErr;
      const { error } = await supabase.rpc("facility_visit_penalty_attach", {
        p_penalty: penaltyId, p_kind: kind, p_storage_path: path, p_file_name: file.name || "photo.jpg",
        p_mime_type: file.type || null, p_file_size: Number.isFinite(file.size) ? file.size : null,
      });
      if (error) throw error;
      out.added += 1;
    } catch (e) {
      out.failed.push({ name: file.name || "file", message: e?.message || String(e) });
    }
  }
  return out;
}

/** Every civil penalty, for the Civil Penalties page (accounting, executives, office manager). */
export async function listCivilPenalties() {
  const { data, error } = await supabase.rpc("civil_penalty_list");
  if (error) throw error;
  return data || [];
}

/** Accounting records that a penalty was paid. A record only: no payment or check row is written. */
export async function markCivilPenaltyPaid({ penaltyId, paidOn, note }) {
  const { data, error } = await supabase.rpc("civil_penalty_mark_paid", { p_penalty: penaltyId, p_paid_on: paidOn, p_note: note });
  if (error) throw error;
  return data;
}

/**
 * Delete one visit through facility_visit_delete() (migration 20261230161700): licensing seats only, refused while its
 * civil penalty is being paid. It cancels the visit's open tasks and removes its document rows; the files themselves are
 * then removed from the private bucket here, best effort (a file that cannot be removed stays private and unlinked).
 * Returns the function's answer: { ok, error?, tasks_cancelled, documents_removed, storage_paths, files_left }.
 */
export async function deleteVisit(visitId) {
  const { data, error } = await supabase.rpc("facility_visit_delete", { p_visit: visitId });
  if (error) throw error;
  const out = { ...(data || {}), files_left: 0 };
  const paths = Array.isArray(out.storage_paths) ? out.storage_paths.filter(Boolean) : [];
  if (out.ok && paths.length) {
    const { data: removed, error: rmErr } = await supabase.storage.from(FACILITY_DOCUMENTS_BUCKET).remove(paths);
    out.files_left = rmErr ? paths.length : Math.max(0, paths.length - (removed?.length || 0));
  }
  return out;
}

/** Newest visit first; two visits on the same day keep the newer entry on top. */
export function sortVisitsByDate(visits) {
  return [...(visits || [])].sort((a, b) =>
    String(b.visit_date || "").localeCompare(String(a.visit_date || "")) ||
    String(b.created_at || "").localeCompare(String(a.created_at || "")));
}

/** The repeat window in months (overseer_rule 'citation_repeat_window_months', read by the database). Null when it cannot be read. */
export async function fetchRepeatWindowMonths() {
  const { data, error } = await supabase.rpc("citation_repeat_window_months");
  if (error) return null;
  return typeof data === "number" ? data : null;
}
