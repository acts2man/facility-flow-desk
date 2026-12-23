/**
 * sensitive-doc-access (Supabase Edge Function)
 *
 * The only code path that touches the PRIVATE resident-sensitive-documents
 * bucket. Every action re-checks the user's 6-digit PIN on the server via
 * verify_sensitive_doc_pin() (called with the user's own JWT, so auth.uid(),
 * the role check, the 5-try lockout and the audit row all happen in Postgres).
 * Only after that returns { success: true } does this function use the
 * service role to touch storage or write the document rows.
 *
 * Actions:
 *   view   JSON { action, document_id, pin }
 *          -> { success, signed_url, expires_in: 60 }
 *   upload multipart form: action, resident_id, pin, file  (PDF/PNG/JPEG, <= 10 MB)
 *          -> { success, document_id }
 *   delete JSON { action, document_id, pin }
 *          -> { success }
 *
 * Staff documents (W-9 / ACH Info tabs on the staff profile) use the same PIN,
 * role check and lockout, a separate private bucket and table, and these shapes:
 *   upload multipart form: action=upload, staff_id, doc_type (w9|ach|social_security_card|passport|photo_id), file, pin?
 *          The FIRST file on a tab needs no PIN; once one exists, a PIN is required.
 *   view / delete  JSON { action, target: "staff", document_id, pin }
 *
 * Business failures (wrong PIN, locked, not allowed, bad input) come back as
 * HTTP 200 { success: false, error, attempts_remaining?, locked_until? } so the
 * UI gets the specific message. Only a missing/invalid login is a 401.
 *
 * Audit: the SQL function writes unlock / pin_failed / locked. This function
 * adds view / upload / delete (service role; users can't write the log).
 *
 * Who may open which type: public.can_open_pin_locked_doc(type). The document
 * allow-list opens every type; a Team Lead opens only the SSN-carrying ones
 * (staff W-9 here), never staff ACH Info or a resident ACH / Credit Card form.
 * verify_sensitive_doc_pin() re-checks it from the document row on every view,
 * upload (with a file already on the tab) and delete.
 *
 * Cheema packets and Social Security Card scans (SSN_DOC_TYPES) are VIEW only here: their file
 * stays in `resident-documents` where it was uploaded, locked to every browser by migration
 * 20261216003000, and this function signs it after the same PIN check. Upload and delete of those
 * two types keep their usual screens (the file can never be read or removed from a browser).
 *
 * Deploy with JWT verification ON.
 */

import { createClient } from "jsr:@supabase/supabase-js@2";
import { SSN_DOC_BUCKET, SSN_DOC_TYPES, ssnDocObjectName } from "../_shared/ssnDocs.ts";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const BUCKET = "resident-sensitive-documents";
const SIGNED_URL_SECONDS = 60;
const MAX_BYTES = 10 * 1024 * 1024;
const ALLOWED_MIME: Record<string, string> = {
  "application/pdf": "pdf",
  "image/png": "png",
  "image/jpeg": "jpg",
};
// SYNCED with src/lib/pinLockedDocTypes.js and the guard trigger in
// supabase/migrations/20261007021930_pin_locked_sensitive_documents.sql.
const PIN_LOCKED_TYPES = new Set(["ach_cc_form"]);
const UPLOAD_TYPE = "ach_cc_form";
const UPLOAD_LABEL = "ACH / Credit Card Form";

// Staff documents. SYNCED with src/lib/staffSensitiveDocTypes.js and the
// doc_type CHECK (newest: supabase/migrations/20261216084500_staff_id_documents_locked.sql).
const STAFF_BUCKET = "staff-sensitive-documents";
const STAFF_DOC_TYPES = new Set(["w9", "ach", "social_security_card", "passport", "photo_id"]);

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS, "Content-Type": "application/json" },
  });
}
const fail = (error: string, extra: Record<string, unknown> = {}) =>
  json({ success: false, error, ...extra });

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ success: false, error: "method_not_allowed" }, 405);

  const URL_ = Deno.env.get("SUPABASE_URL")!;
  const ANON = Deno.env.get("SUPABASE_ANON_KEY")!;
  const SVC = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;

  const authHeader = req.headers.get("Authorization") ?? "";
  const jwt = authHeader.replace(/^Bearer\s+/i, "").trim();
  if (!jwt || jwt === ANON || jwt === SVC) return json({ success: false, error: "unauthorized" }, 401);

  // userDb runs as the caller: the PIN check sees their auth.uid().
  const userDb = createClient(URL_, ANON, {
    global: { headers: { Authorization: `Bearer ${jwt}` } },
    auth: { persistSession: false },
  });
  const { data: userData } = await userDb.auth.getUser(jwt);
  const user = userData?.user;
  if (!user) return json({ success: false, error: "unauthorized" }, 401);

  const admin = createClient(URL_, SVC, { auth: { persistSession: false } });

  const audit = (action: string, resident_id: string | null, document_id: string | null) =>
    admin.from("sensitive_doc_access_log").insert({
      user_id: user.id, user_email: user.email ?? null, action, purpose: action,
      resident_id, document_id, success: true,
    });

  const checkPin = async (pin: unknown, purpose: string, resident_id: string | null, document_id: string | null) => {
    const { data, error } = await userDb.rpc("verify_sensitive_doc_pin", {
      p_pin: typeof pin === "string" ? pin : "",
      p_purpose: purpose,
      p_resident_id: resident_id,
      p_document_id: document_id,
    });
    if (error) return { ok: false, res: fail(`pin_check_failed: ${error.message}`) };
    if (!data?.success) {
      return {
        ok: false,
        res: fail(data?.error ?? "INVALID_PIN", {
          attempts_remaining: data?.attempts_remaining,
          locked_until: data?.locked_until,
        }),
      };
    }
    return { ok: true, res: null };
  };

  // Load a PIN-locked document and its private file pointer (service role).
  const loadLockedDoc = async (document_id: unknown) => {
    if (typeof document_id !== "string" || !UUID_RE.test(document_id)) return { error: "invalid_document_id" };
    const { data: doc } = await admin.from("resident_document")
      .select("id, resident_id, document_type").eq("id", document_id).maybeSingle();
    if (!doc || !PIN_LOCKED_TYPES.has(doc.document_type)) return { error: "document_not_found" };
    const { data: sf } = await admin.from("resident_document_secure_file")
      .select("storage_path").eq("document_id", document_id).maybeSingle();
    return { doc, storage_path: sf?.storage_path ?? null };
  };

  // ── staff documents (W-9 / ACH Info) ────────────────────────────────────────
  const staffAudit = (action: string, staff_id: string, document_id: string | null,
                      doc_type: string | null, first_save = false) =>
    admin.from("staff_sensitive_doc_access_log").insert({
      user_id: user.id, user_email: user.email ?? null, action,
      staff_id, document_id, doc_type, first_save, success: true,
    });

  // May this caller open a locked document of THIS type? Asked of Postgres as the
  // caller: public.can_open_pin_locked_doc(type) = the document allow-list, or, for
  // a Team Lead (SSN PIN but not the allow-list), only the SSN-carrying types
  // (w9 here; social_security_card / cheema_packet never reach this function).
  // A Team Lead therefore may add a W-9 but never an ACH Info file.
  //
  // Safe before migration 20261211130500 is applied: while the function does not
  // exist, fall back to the documents-only flag (`can_access_docs`, or
  // `can_access` before 20261211060758), which is false for a Team Lead.
  const canOpenType = async (docType: string) => {
    const { data, error } = await userDb.rpc("can_open_pin_locked_doc", { p_doc_type: docType });
    if (!error && typeof data === "boolean") return data;
    const { data: status } = await userDb.rpc("sensitive_doc_pin_status");
    return (status?.can_access_docs ?? status?.can_access) === true;
  };

  const staffUpload = async (form: FormData) => {
    const staff_id = String(form.get("staff_id") ?? "");
    const doc_type = String(form.get("doc_type") ?? "");
    const file = form.get("file");
    if (!UUID_RE.test(staff_id)) return fail("invalid_staff_id");
    if (!STAFF_DOC_TYPES.has(doc_type)) return fail("invalid_doc_type");
    if (!(file instanceof File)) return fail("file_required");
    const ext = ALLOWED_MIME[file.type];
    if (!ext) return fail("file_type_not_allowed (PDF, PNG or JPEG only)");
    if (file.size <= 0 || file.size > MAX_BYTES) return fail("file_too_large (max 10 MB)");

    if (!(await canOpenType(doc_type))) return fail("not_authorized");

    const { data: staff } = await admin.from("staff").select("id").eq("id", staff_id).maybeSingle();
    if (!staff) return fail("staff_not_found");

    // First file on this tab: no PIN. Any file already there: PIN required.
    const { data: existing, error: cntErr } = await admin.from("staff_sensitive_document")
      .select("id")
      .eq("staff_id", staff_id).eq("doc_type", doc_type).limit(1);
    if (cntErr) return fail(`save_failed: ${cntErr.message}`);
    const firstSave = (existing?.length ?? 0) === 0;
    if (!firstSave) {
      // No PIN sent (the page thought the tab was empty): say so, don't burn a try.
      const sent = form.get("pin");
      if (typeof sent !== "string" || sent === "") return fail("PIN_REQUIRED");
      // The id of a file already on this tab tells the database which TYPE of
      // document this PIN unlocks (verify_sensitive_doc_pin reads it from the row).
      const pin = await checkPin(sent, "upload", null, existing![0].id);
      if (!pin.ok) return pin.res!;
    }

    // The path carries no part of the original file name.
    const storage_path = `${staff_id}/${doc_type}/${crypto.randomUUID()}.${ext}`;
    const up = await admin.storage.from(STAFF_BUCKET).upload(storage_path, file, { contentType: file.type, upsert: false });
    if (up.error) return fail(`upload_failed: ${up.error.message}`);

    const { data: row, error: rowErr } = await admin.from("staff_sensitive_document").insert({
      staff_id,
      doc_type,
      storage_path,
      original_file_name: file.name || null,
      content_type: file.type,
      size_bytes: file.size,
      uploaded_by: user.id,
      uploaded_by_email: user.email ?? null,
    }).select("id").single();
    if (rowErr || !row) {
      await admin.storage.from(STAFF_BUCKET).remove([storage_path]);
      return fail(`save_failed: ${rowErr?.message ?? "no row"}`);
    }

    await staffAudit("upload", staff_id, row.id, doc_type, firstSave);
    return json({ success: true, document_id: row.id, first_save: firstSave });
  };

  const staffViewOrDelete = async (action: "view" | "delete", body: Record<string, unknown>) => {
    const document_id = body.document_id;
    if (typeof document_id !== "string" || !UUID_RE.test(document_id)) return fail("invalid_document_id");
    const { data: doc } = await admin.from("staff_sensitive_document")
      .select("id, staff_id, doc_type, storage_path").eq("id", document_id).maybeSingle();
    if (!doc) return fail("document_not_found");

    const pin = await checkPin(body.pin, action, null, doc.id);
    if (!pin.ok) return pin.res!;

    if (action === "view") {
      const { data: signed, error } = await admin.storage.from(STAFF_BUCKET)
        .createSignedUrl(doc.storage_path, SIGNED_URL_SECONDS);
      if (error || !signed?.signedUrl) return fail(`sign_failed: ${error?.message ?? "no url"}`);
      await staffAudit("view", doc.staff_id, doc.id, doc.doc_type);
      return json({ success: true, signed_url: signed.signedUrl, expires_in: SIGNED_URL_SECONDS });
    }

    // delete: file first, then the row.
    const rm = await admin.storage.from(STAFF_BUCKET).remove([doc.storage_path]);
    if (rm.error) return fail(`delete_failed: ${rm.error.message}`);
    const { error: delErr } = await admin.from("staff_sensitive_document").delete().eq("id", doc.id);
    if (delErr) return fail(`delete_failed: ${delErr.message}`);
    await staffAudit("delete", doc.staff_id, doc.id, doc.doc_type);
    return json({ success: true });
  };

  const contentType = req.headers.get("content-type") ?? "";

  // ── upload (multipart) ──────────────────────────────────────────────────────
  if (contentType.startsWith("multipart/form-data")) {
    let form: FormData;
    try { form = await req.formData(); } catch { return fail("invalid_form"); }
    if (form.get("action") !== "upload") return fail("invalid_action");
    if (form.get("staff_id") !== null) return await staffUpload(form);
    const resident_id = String(form.get("resident_id") ?? "");
    const file = form.get("file");
    if (!UUID_RE.test(resident_id)) return fail("invalid_resident_id");
    if (!(file instanceof File)) return fail("file_required");
    const ext = ALLOWED_MIME[file.type];
    if (!ext) return fail("file_type_not_allowed (PDF, PNG or JPEG only)");
    if (file.size <= 0 || file.size > MAX_BYTES) return fail("file_too_large (max 10 MB)");

    const { data: resident } = await admin.from("resident").select("id").eq("id", resident_id).maybeSingle();
    if (!resident) return fail("resident_not_found");

    const pin = await checkPin(form.get("pin"), "upload", resident_id, null);
    if (!pin.ok) return pin.res!;

    // The path carries no part of the original file name.
    const storage_path = `${resident_id}/${crypto.randomUUID()}.${ext}`;
    const up = await admin.storage.from(BUCKET).upload(storage_path, file, { contentType: file.type, upsert: false });
    if (up.error) return fail(`upload_failed: ${up.error.message}`);

    const { data: row, error: rowErr } = await admin.from("resident_document").insert({
      resident_id,
      document_type: UPLOAD_TYPE,
      document_name: UPLOAD_LABEL,
      file_url: null,
      uploaded_at: new Date().toISOString(),
      uploaded_by: user.email ?? null,
    }).select("id").single();
    if (rowErr || !row) {
      await admin.storage.from(BUCKET).remove([storage_path]);
      return fail(`save_failed: ${rowErr?.message ?? "no row"}`);
    }

    const { error: sfErr } = await admin.from("resident_document_secure_file").insert({
      document_id: row.id,
      storage_path,
      original_file_name: file.name || null,
      content_type: file.type,
      size_bytes: file.size,
      uploaded_by: user.id,
    });
    if (sfErr) {
      await admin.from("resident_document").delete().eq("id", row.id);
      await admin.storage.from(BUCKET).remove([storage_path]);
      return fail(`save_failed: ${sfErr.message}`);
    }

    await audit("upload", resident_id, row.id);
    return json({ success: true, document_id: row.id });
  }

  // ── view / delete (JSON) ────────────────────────────────────────────────────
  let body: Record<string, unknown>;
  try { body = await req.json(); } catch { return fail("invalid_json"); }
  const action = body.action;
  if (action !== "view" && action !== "delete") return fail("invalid_action");
  if (body.target === "staff") return await staffViewOrDelete(action, body);

  // ── Cheema packet / Social Security Card: view only ──────────────────────────
  if (typeof body.document_id === "string" && UUID_RE.test(body.document_id)) {
    const { data: ssnDoc } = await admin.from("resident_document")
      .select("id, resident_id, document_type, file_url").eq("id", body.document_id).maybeSingle();
    if (ssnDoc && SSN_DOC_TYPES.has(ssnDoc.document_type)) {
      if (action !== "view") return fail("not_supported");
      // verify_sensitive_doc_pin reads the type from this row: can_open_pin_locked_doc decides.
      const pin = await checkPin(body.pin, "view", ssnDoc.resident_id, ssnDoc.id);
      if (!pin.ok) return pin.res!;
      const objectName = ssnDocObjectName(ssnDoc.file_url, URL_);
      if (!objectName) return fail("file_missing");
      const { data: signed, error } = await admin.storage.from(SSN_DOC_BUCKET)
        .createSignedUrl(objectName, SIGNED_URL_SECONDS);
      if (error || !signed?.signedUrl) return fail(`sign_failed: ${error?.message ?? "no url"}`);
      await audit("view", ssnDoc.resident_id, ssnDoc.id);
      return json({ success: true, signed_url: signed.signedUrl, expires_in: SIGNED_URL_SECONDS });
    }
  }

  const loaded = await loadLockedDoc(body.document_id);
  if ("error" in loaded) return fail(loaded.error!);
  const { doc, storage_path } = loaded;

  const pin = await checkPin(body.pin, action, doc.resident_id, doc.id);
  if (!pin.ok) return pin.res!;

  if (action === "view") {
    if (!storage_path) return fail("file_missing");
    const { data: signed, error } = await admin.storage.from(BUCKET)
      .createSignedUrl(storage_path, SIGNED_URL_SECONDS);
    if (error || !signed?.signedUrl) return fail(`sign_failed: ${error?.message ?? "no url"}`);
    await audit("view", doc.resident_id, doc.id);
    return json({ success: true, signed_url: signed.signedUrl, expires_in: SIGNED_URL_SECONDS });
  }

  // delete: file first, then the rows (secure_file cascades from resident_document).
  if (storage_path) {
    const rm = await admin.storage.from(BUCKET).remove([storage_path]);
    if (rm.error) return fail(`delete_failed: ${rm.error.message}`);
  }
  const { error: delErr } = await admin.from("resident_document").delete().eq("id", doc.id);
  if (delErr) return fail(`delete_failed: ${delErr.message}`);
  await audit("delete", doc.resident_id, doc.id);
  return json({ success: true });
});
