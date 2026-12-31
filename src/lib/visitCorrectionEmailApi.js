// Calls for the proof-of-correction email (migration 20261230235500). Every read and write is a database function
// gated by can_use_facility_visits(home); the email itself goes out through the crm-send-messages edge function from
// the company's general address, saved on the conversation the database prepared.
import { base44 } from "@/api/base44Client";
import { supabase } from "@/lib/supabaseClient";
import { FACILITY_DOCUMENTS_BUCKET } from "@/lib/facilityDocumentsData";
import { assertCrmSendOk } from "@/lib/crmSendResult";
import { shrinkImage } from "@/lib/photoShrink";
import { correctionFilePath, isImageFile } from "@/lib/visitCorrectionEmail";

async function rpc(name, args) {
  const { data, error } = await supabase.rpc(name, args);
  if (error) throw new Error(error.message || "That did not work.");
  return data;
}

export const getCorrectionEmail = (deficiencyId) => rpc("facility_visit_correction_get", { p_deficiency: deficiencyId });
export const setCorrectionInspector = (visitId, email, name = null) =>
  rpc("facility_visit_correction_set_inspector", { p_visit: visitId, p_email: email, p_name: name });
export const setCorrectionNote = (deficiencyId, note) => rpc("facility_visit_correction_set_note", { p_deficiency: deficiencyId, p_note: note });
export const addCorrectionFile = (deficiencyId, documentId, kind) =>
  rpc("facility_visit_correction_add_file", { p_deficiency: deficiencyId, p_document: documentId, p_kind: kind });
export const removeCorrectionFile = (deficiencyId, documentId) =>
  rpc("facility_visit_correction_remove_file", { p_deficiency: deficiencyId, p_document: documentId });

/** Upload one file to the visit (facility_visit_attach_document), returning the new document id. */
export async function uploadVisitFile({ facilityId, visitId, file, documentType = null }) {
  let body = file;
  if (isImageFile(file) && file.size > 1.5 * 1024 * 1024) {
    try { body = await shrinkImage(file); } catch { body = file; }
  }
  const path = correctionFilePath(facilityId, body.name || file.name || "photo.jpg");
  const { error: upErr } = await supabase.storage.from(FACILITY_DOCUMENTS_BUCKET)
    .upload(path, body, { upsert: false, contentType: body.type || "application/octet-stream" });
  if (upErr) throw new Error(upErr.message || "The file did not upload.");
  return rpc("facility_visit_attach_document", {
    p_visit: visitId, p_storage_path: path, p_file_name: body.name || file.name || "file",
    p_mime_type: body.type || null, p_file_size: Number.isFinite(body.size) ? body.size : null, p_document_type: documentType,
  });
}

/** Upload proof photos / documents and attach each to the citation's email. Returns { added, failed }. */
export async function addProofFiles({ facilityId, visitId, deficiencyId, files }) {
  const out = { added: 0, failed: [] };
  for (const file of Array.from(files || [])) {
    try {
      const docId = await uploadVisitFile({ facilityId, visitId, file });
      await addCorrectionFile(deficiencyId, docId, isImageFile(file) ? "photo" : "document");
      out.added += 1;
    } catch (e) {
      out.failed.push({ name: file?.name || "file", message: e?.message || String(e) });
    }
  }
  return out;
}

/** A signed statement PDF (Blob) uploaded to the visit and recorded as the citation's statement. */
export async function addSignedStatement({ facilityId, visitId, deficiencyId, personName, signedOn, pdfBlob, staffId = null }) {
  const safe = String(personName || "statement").replace(/[^\w ]+/g, "").trim().replace(/\s+/g, "_") || "statement";
  const file = new File([pdfBlob], `Training_statement_${safe}.pdf`, { type: "application/pdf" });
  const docId = await uploadVisitFile({ facilityId, visitId, file, documentType: "poc_statement" });
  return rpc("facility_visit_correction_add_statement", {
    p_deficiency: deficiencyId, p_person_name: personName, p_document: docId, p_signed_on: signedOn, p_staff_id: staffId,
  });
}

/** Signed links for one file (view) - private bucket. */
export async function signedFileUrl(storagePath, expiresIn = 3600) {
  const { data, error } = await supabase.storage.from(FACILITY_DOCUMENTS_BUCKET).createSignedUrl(storagePath, expiresIn);
  if (error) throw new Error(error.message || "That file could not be opened.");
  return data.signedUrl;
}

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Send it: the database prepares the conversation and the exact email, crm-send-messages sends it from the company's
 * general address and saves the copy on that conversation, then the database records the send (citation marked proof
 * submitted, its task closed). Returns { recorded, sentCount }. Throws with a plain sentence when the send fails.
 */
export async function sendCorrectionEmail(deficiencyId) {
  const prep = await rpc("facility_visit_correction_prepare", { p_deficiency: deficiencyId });
  const attachment_urls = [];
  for (const f of prep.files || []) attachment_urls.push(await signedFileUrl(f.storage_path));
  const res = await base44.functions.invoke("crmSendMessage", {
    type: "email",
    to_email: prep.to_email,
    subject: prep.subject,
    body_html: prep.body_html,
    text: prep.body_text,
    from_email: prep.from_email,
    from_display_name: prep.from_name || undefined,
    reply_to_email: prep.reply_to,
    attachment_urls,
    thread_id: prep.thread_id,
    // The person previewed this exact email and pressed Send: it must reach the evaluator.
    bypass_sandbox: true,
  });
  assertCrmSendOk(res);
  const body = res && typeof res === "object" && "data" in res ? res.data : res;
  const resendId = body?.resend_id;
  // The saved copy is written by the send function just before it answers; give it a moment if needed.
  let lastErr = null;
  for (let i = 0; i < 4; i += 1) {
    try {
      const r = await rpc("facility_visit_correction_record_sent", { p_deficiency: deficiencyId, p_resend_id: resendId });
      return { recorded: true, sentCount: r?.sent_count ?? null };
    } catch (e) {
      lastErr = e;
      await wait(1500 * (i + 1));
    }
  }
  return { recorded: false, resendId, error: lastErr?.message || "The email went out, but the CRM could not mark it sent." };
}

/** Mark a send that already went out (used when the first try to record it failed). Never sends again. */
export const recordCorrectionSent = (deficiencyId, resendId) =>
  rpc("facility_visit_correction_record_sent", { p_deficiency: deficiencyId, p_resend_id: resendId });
