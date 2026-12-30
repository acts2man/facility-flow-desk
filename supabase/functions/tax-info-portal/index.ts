import { createClient } from "npm:@supabase/supabase-js@2";
import { CERT_TEXT, CERT_VERSION, CLASSIFICATIONS, W9_MAX_BYTES, W9_TYPES, isToken, sha256Hex } from "../_shared/taxInfoW9.ts";

// ============================================================================
// tax-info-portal: the page behind /tax-info/<token> (electronic Form W-9).
//
// Public (verify_jwt = false): the person paid on a 1099 has no CRM login. The
// ONLY identity is the one-time link token; this function hashes it and every
// database call takes the hash (tax_info_portal_* are service_role only).
//
// Actions (JSON body, or multipart for submit with a file):
//   open        { token }                      -> { state, cert_text, cert_version }
//   check_name  { token, last_name }           -> { ok, is_business } | { ok:false, error, tries_left }
//   submit      { token, last_name, ...fields, file? } -> { ok, outcome }
//
// It never returns anything stored about the person: no name, no tax ID, no
// address. A submission that disagrees with a tax ID or legal name on file is
// held for the office (outcome "needs_review") and changes nothing.
// ============================================================================

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (b: unknown, status = 200) =>
  new Response(JSON.stringify(b), { status, headers: { ...CORS, "Content-Type": "application/json" } });

const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
  auth: { persistSession: false },
});

const W9_BUCKET = "tax-info-w9";
const STAFF_BUCKET = "staff-sensitive-documents";

function clientIp(req: Request): string | null {
  const xf = req.headers.get("x-forwarded-for");
  return xf ? xf.split(",")[0].trim().slice(0, 100) : null;
}

const str = (v: unknown, max = 200) => (typeof v === "string" ? v.slice(0, max) : "");

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ ok: false, error: "method_not_allowed" }, 405);

  let body: Record<string, unknown> = {};
  let file: File | null = null;
  try {
    const ct = req.headers.get("content-type") ?? "";
    if (ct.startsWith("multipart/form-data")) {
      const form = await req.formData();
      for (const [k, v] of form.entries()) {
        if (k === "file" && v instanceof File) file = v;
        else if (typeof v === "string") body[k] = v;
      }
    } else {
      body = await req.json();
    }
  } catch {
    return json({ ok: false, error: "bad_request" }, 400);
  }

  const action = str(body.action, 20);
  const token = body.token;
  if (!isToken(token)) return json({ ok: false, state: "not_found", error: "not_found" });
  const tokenHash = await sha256Hex(token);

  if (action === "open") {
    const { data, error } = await admin.rpc("tax_info_portal_open", { p_token_hash: tokenHash });
    if (error) return json({ ok: false, error: "server_error" }, 500);
    return json({ ok: true, ...(data as object), cert_text: CERT_TEXT, cert_version: CERT_VERSION });
  }

  if (action === "check_name") {
    const { data, error } = await admin.rpc("tax_info_portal_check_name", {
      p_token_hash: tokenHash,
      p_last_name: str(body.last_name, 100),
    });
    if (error) return json({ ok: false, error: "server_error" }, 500);
    return json(data);
  }

  if (action !== "submit") return json({ ok: false, error: "unknown_action" }, 400);

  const classification = str(body.classification, 20);
  if (!(CLASSIFICATIONS as readonly string[]).includes(classification)) {
    return json({ ok: false, error: "classification_required" });
  }

  // Check the name before storing any file, so a stranger cannot fill the bucket.
  const nameCheck = await admin.rpc("tax_info_portal_check_name", {
    p_token_hash: tokenHash,
    p_last_name: str(body.last_name, 100),
  });
  if (nameCheck.error) return json({ ok: false, error: "server_error" }, 500);
  if (!(nameCheck.data as { ok?: boolean })?.ok) return json(nameCheck.data);

  let w9Path: string | null = null;
  if (file && file.size > 0) {
    const ext = W9_TYPES[file.type];
    if (!ext) return json({ ok: false, error: "file_type" });
    if (file.size > W9_MAX_BYTES) return json({ ok: false, error: "file_too_big" });
    w9Path = `${crypto.randomUUID()}/w9.${ext}`;
    const up = await admin.storage.from(W9_BUCKET).upload(w9Path, file, { contentType: file.type, upsert: false });
    if (up.error) return json({ ok: false, error: "upload_failed" }, 500);
  }

  const payload = {
    token_hash: tokenHash,
    last_name: str(body.last_name, 100),
    legal_name: str(body.legal_name),
    business_name: str(body.business_name),
    classification,
    classification_other: str(body.classification_other, 100),
    exempt_payee_code: str(body.exempt_payee_code, 2),
    tin_type: str(body.tin_type, 4),
    tin: str(body.tin, 20),
    street: str(body.street),
    city: str(body.city, 100),
    state: str(body.state, 2),
    zip: str(body.zip, 10),
    backup_withholding: body.backup_withholding === true || body.backup_withholding === "true",
    certified: body.certified === true || body.certified === "true",
    signature_name: str(body.signature_name),
    cert_version: CERT_VERSION,
    cert_text: CERT_TEXT,
    ip: clientIp(req),
    user_agent: str(req.headers.get("user-agent"), 500),
    w9_storage_path: w9Path,
    w9_file_name: file ? str(file.name) : null,
    w9_content_type: file ? file.type : null,
    w9_size_bytes: file ? String(file.size) : null,
  };

  const { data, error } = await admin.rpc("tax_info_portal_submit", { p: payload });
  const result = data as { ok?: boolean; outcome?: string; staff_id?: string | null } | null;
  if (error || !result?.ok) {
    if (w9Path) await admin.storage.from(W9_BUCKET).remove([w9Path]);
    if (error) return json({ ok: false, error: "server_error" }, 500);
    return json(result);
  }

  // A staff member's upload also goes on their W-9 tab (PIN-locked, as today).
  // Only when the submission was applied; a held one stays in the W-9 bucket.
  // Run after the reply (waitUntil) so the answer takes the same time either
  // way and does not hint whether the form was applied or held.
  if (w9Path && file && result.staff_id && result.outcome === "applied") {
    const copy = (async () => {
      try {
        const staffPath = `${result.staff_id}/w9/${crypto.randomUUID()}.${W9_TYPES[file.type]}`;
        const up = await admin.storage.from(STAFF_BUCKET).upload(staffPath, file, { contentType: file.type, upsert: false });
        if (!up.error) {
          await admin.from("staff_sensitive_document").insert({
            staff_id: result.staff_id,
            doc_type: "w9",
            storage_path: staffPath,
            original_file_name: str(file.name),
            content_type: file.type,
            size_bytes: file.size,
            uploaded_by: null,
            uploaded_by_email: "tax info link",
          });
        }
      } catch {
        // The submission is saved either way; the file stays in the W-9 bucket.
      }
    })();
    // deno-lint-ignore no-explicit-any
    const rt = (globalThis as any).EdgeRuntime;
    if (rt?.waitUntil) rt.waitUntil(copy);
    else await copy;
  }

  // The outcome (applied or held for review) is NOT returned: the page says only
  // "received", so the link cannot be used to learn whether a tax ID is on file.
  return json({ ok: true });
});
