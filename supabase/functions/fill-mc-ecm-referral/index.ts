/**
 * fill-mc-ecm-referral (Supabase Edge Function) — MasterCare ECM Referral, slice 1.
 *
 * Fills the blank MasterCare ECM Referral fillable PDF (a 48-field AcroForm) with
 * the values the rep reviewed in the generator, flattens it so the result is a
 * fixed document, and returns the bytes (base64) to the caller. The caller
 * (src/components/documents/MasterCareECMReferralGenerator.jsx) then durably saves
 * the PDF via the SAME frontend path the LIC 603 generator uses
 * (uploadFileToSupabase -> resident_document), so nothing about durable storage
 * changes here — this function is a pure, stateless PDF filler.
 *
 * WHY AN EDGE FUNCTION: it must read the PRIVATE `document-templates` bucket (the
 * blank template) with the service role and run pdf-lib (JS) to fill + flatten the
 * AcroForm — neither is possible from a Postgres RPC, and the blank template must
 * not be exposed publicly.
 *
 * TEMPLATE LOCATION (see README.md in this folder): the blank fillable PDF lives
 * in Storage at
 *     bucket:  document-templates   (private)
 *     path:    mc-ecm-referral/mastercare-ecm-referral-blank.pdf
 * Overridable per-call via { template_bucket, template_path } or via the env vars
 * MC_ECM_TEMPLATE_BUCKET / MC_ECM_TEMPLATE_PATH. Upload the blank template to that
 * path once (Dashboard -> Storage) before using the generator.
 *
 * Invoked directly via supabase.functions.invoke (NOT the base44 dispatcher):
 *   supabase.functions.invoke("fill-mc-ecm-referral", {
 *     body: { text_fields: {<acroName>: string}, checkboxes: {<acroName>: bool},
 *             template_bucket?, template_path? }
 *   })
 *
 * CONTRACT
 *   Request  : { text_fields?: Record<string,string>, checkboxes?: Record<string,boolean>,
 *                template_bucket?: string, template_path?: string }
 *   Response : { success, pdf_base64?, mime?, missing_fields?: string[], error? }
 *   Every response is HTTP 200 with a `success` flag so supabase.functions.invoke
 *   never raises a generic FunctionsHttpError and the specific message reaches the
 *   operator's toast. `missing_fields` lists any requested field name absent from
 *   the template (surfaced as a warning so a template/field-name mismatch is
 *   obvious instead of silently dropped).
 *
 * Auth/secrets (auto-injected into the Edge runtime):
 *   SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY — service role for the private read.
 *
 * Deploy: Supabase Dashboard (Edge Functions) or `supabase functions deploy
 * fill-mc-ecm-referral`.
 */

import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.0";
import { PDFDocument } from "https://esm.sh/pdf-lib@1.17.1";
import { decodeBase64, encodeBase64 } from "jsr:@std/encoding/base64";
import { BLANK_TEMPLATE_BASE64 } from "./blankTemplate.ts";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

function json(body: Record<string, unknown>) {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { ...CORS, "Content-Type": "application/json" },
  });
}

const PDF_MIME = "application/pdf";
const TEMPLATE_BUCKET_DEFAULT =
  Deno.env.get("MC_ECM_TEMPLATE_BUCKET") || "document-templates";
const TEMPLATE_PATH_DEFAULT =
  Deno.env.get("MC_ECM_TEMPLATE_PATH") || "mc-ecm-referral/mastercare-ecm-referral-blank.pdf";

// Where the blank fillable form actually sits in the private bucket (read 2026-12-20).
const TEMPLATE_FALLBACK_PATHS = [
  "mc-ecm-referral//21443289.pdf",
  "mc-ecm-referral/21443289.pdf",
];

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });

  try {
    const payload = await req.json().catch(() => ({}));
    const textFields: Record<string, unknown> =
      payload?.text_fields && typeof payload.text_fields === "object" ? payload.text_fields : {};
    const checkboxes: Record<string, unknown> =
      payload?.checkboxes && typeof payload.checkboxes === "object" ? payload.checkboxes : {};
    const bucket = String(payload?.template_bucket || TEMPLATE_BUCKET_DEFAULT);
    const path = String(payload?.template_path || TEMPLATE_PATH_DEFAULT);

    const supabaseUrl = Deno.env.get("SUPABASE_URL");
    const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
    if (!supabaseUrl || !serviceKey) {
      return json({ success: false, error: "Server misconfigured: missing Supabase service-role env." });
    }
    const supa = createClient(supabaseUrl, serviceKey);

    // Load the blank AcroForm template from the private bucket.
    // The blank form was uploaded as 'mc-ecm-referral//21443289.pdf', not the documented name, so the
    // documented path alone never found it. Try the requested path, then the known stored object.
    const candidates = [path, ...TEMPLATE_FALLBACK_PATHS.filter((p) => p !== path)];
    let tplBlob: Blob | null = null;
    let dlErr: { message?: string } | null = null;
    for (const candidate of candidates) {
      const r = await supa.storage.from(bucket).download(candidate);
      if (!r.error && r.data) { tplBlob = r.data; dlErr = null; break; }
      dlErr = r.error || dlErr;
    }
    let tplBytes: Uint8Array;
    if (tplBlob) {
      tplBytes = new Uint8Array(await tplBlob.arrayBuffer());
    } else if (!payload?.template_bucket && !payload?.template_path) {
      // No stored copy could be read: use the blank form kept with this function (owner sent it 2026-12-28).
      tplBytes = decodeBase64(BLANK_TEMPLATE_BASE64);
    } else {
      return json({
        success: false,
        error:
          `Blank template not found in bucket '${bucket}' at '${path}'. ` +
          `Upload the MasterCare ECM Referral fillable PDF there first (see the function README). ${dlErr?.message || ""}`.trim(),
      });
    }

    let pdfDoc: PDFDocument;
    let form;
    try {
      pdfDoc = await PDFDocument.load(tplBytes);
      form = pdfDoc.getForm();
    } catch (loadErr) {
      return json({
        success: false,
        error: `Template is not a loadable AcroForm PDF: ${(loadErr as Error)?.message || String(loadErr)}`,
      });
    }

    const missing: string[] = [];

    // Text fields — set verbatim; a name absent from the template is recorded, not fatal.
    for (const [name, raw] of Object.entries(textFields)) {
      const value = raw == null ? "" : String(raw);
      try {
        form.getTextField(name).setText(value);
      } catch {
        missing.push(name);
      }
    }

    // Checkboxes — check/uncheck by the AcroForm's own on/off states.
    for (const [name, on] of Object.entries(checkboxes)) {
      try {
        const cb = form.getCheckBox(name);
        if (on === true) cb.check();
        else cb.uncheck();
      } catch {
        missing.push(name);
      }
    }

    // Flatten so the filled values become a fixed, non-editable document.
    try {
      form.flatten();
    } catch (flatErr) {
      return json({
        success: false,
        error: `Failed to flatten the filled form: ${(flatErr as Error)?.message || String(flatErr)}`,
        missing_fields: missing,
      });
    }

    const outBytes = await pdfDoc.save();
    return json({
      success: true,
      pdf_base64: encodeBase64(outBytes),
      mime: PDF_MIME,
      ...(missing.length ? { missing_fields: missing } : {}),
    });
  } catch (err) {
    return json({ success: false, error: `Unexpected error: ${(err as Error)?.message || String(err)}` });
  }
});
