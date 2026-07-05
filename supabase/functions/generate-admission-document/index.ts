/**
 * generate-admission-document (Supabase Edge Function) — Admission Packet
 * Generator, piece 2.
 *
 * Fills a versioned DOCX merge template (public.document_template) for a selected
 * resident, saves the filled DOCX to the `resident-documents` bucket, and records
 * a public.resident_document row. Piece 2 supports the LIC 604 admission
 * agreement only; the forms loop and per-form handler map are structured so the
 * other four forms (+ full packet) drop in trivially in piece 2b.
 *
 * Invoked from the React app directly via supabase.functions.invoke (NOT the
 * base44 strangler dispatcher), from
 *   src/components/documents/AdmissionAgreement604Generator.jsx
 *
 *   supabase.functions.invoke("generate-admission-document", {
 *     body: { resident_id, forms: ["lic_604"], replace_confirmed?, replace_reason?, uploaded_by? }
 *   })
 *
 * WHY AN EDGE FUNCTION (not an RPC): it must (a) read the PRIVATE
 * `document-templates` bucket, (b) run docxtemplater (JS) to fill the DOCX, and
 * (c) upload bytes + insert with the service role. A Postgres RPC can do none of
 * those. Runs with the service role, so it reads the private template bucket and
 * bypasses RLS for the insert (writes are backend-only by design).
 *
 * Auth/secrets (auto-injected into the Edge runtime):
 *   SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY — service role for all DB + Storage.
 *
 * VARIANT DERIVATION (see PR description for the full rationale + caveats):
 *   private_pay  — the resident's ONLY active billing profiles resolve to a
 *                  private-pay payer alias (Private Pay Full or Resident's
 *                  Portion) and there is NO active program payer.
 *   program_funded — any active program payer (MasterCare/ASC/Alta/Kaiser/…),
 *                    or the payer can't be resolved (low confidence — the UI
 *                    surfaces the guess for the operator to confirm before use).
 *   The response always returns { variant, variant_reason, variant_confidence }.
 *
 * CONTRACT
 *   Request  : { resident_id: uuid, forms?: string[], replace_confirmed?: bool,
 *                replace_reason?: string, uploaded_by?: string }
 *   Response : {
 *     success, variant, variant_reason, variant_confidence,
 *     // convenience fields for the single-form (lic_604) case:
 *     file_url?, resident_document_id?, document_type?,
 *     // OR, when a current doc already exists and replace wasn't confirmed:
 *     requires_replace_confirmation?: true, existing?: {...},
 *     // per-form breakdown (future-proof for the packet):
 *     results?: [{ form, status, file_url?, resident_document_id?, error? }],
 *     error?: string,
 *   }
 *   Every response is HTTP 200 with a `success` flag so
 *   supabase.functions.invoke never raises a generic FunctionsHttpError and the
 *   specific message reaches the operator's toast.
 */

import { createClient } from "jsr:@supabase/supabase-js@2";
import PizZip from "https://esm.sh/pizzip@3.1.7";
import Docxtemplater from "https://esm.sh/docxtemplater@3.50.0";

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

const DOCX_MIME =
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
const TEMPLATE_BUCKET_DEFAULT = "document-templates";
const OUTPUT_BUCKET = "resident-documents";

// Private-pay payer canonicals (mirrors src/lib/payerCanonical.js — Deno cannot
// import from src/). PP_FULL = Private Pay (Full); PP_RESIDENT = Private Pay
// (Resident's Portion). Both are "the resident self-pays"; neither is a program.
const PP_FULL = "private_pay_full_private_pay";
const PP_RESIDENT = "private_pay";
const isPrivateCanon = (c: string) => c === PP_FULL || c === PP_RESIDENT;
const isCharityCanon = (c: string) => c.includes("charity");

// PDFs / legal docs use the clean facility name — strip the internal UI-only
// "#NN " prefix (CLAUDE.md rule 8). Only a TRUE leading "#<digits> " prefix
// (hash, digits, at least one space) is removed; names that legitimately contain
// "#" elsewhere are left untouched. e.g. "#13 Golden Heritage Senior Care" ->
// "Golden Heritage Senior Care"; "Legacy Lane Senior Living" -> unchanged.
const cleanFacilityName = (n: string | null | undefined) =>
  String(n || "").replace(/^#\d+\s+/, "").trim();

// Best-effort split of a single free-text US address into street / city_state /
// zip. Falls back to putting the whole thing in `street` (city_state/zip blank)
// when it can't parse — never throws, so unresolved parts render blank.
function splitAddress(addr: string | null | undefined) {
  const s = String(addr || "").trim();
  if (!s) return { street: "", city_state: "", zip: "" };
  const zipM = s.match(/(\d{5})(-\d{4})?\s*$/);
  const zip = zipM ? zipM[1] : "";
  const rest = (zipM ? s.slice(0, zipM.index).trim() : s).replace(/,\s*$/, "");
  const parts = rest.split(",").map((p) => p.trim()).filter(Boolean);
  if (parts.length >= 2) {
    return { street: parts[0], city_state: parts.slice(1).join(", "), zip };
  }
  return { street: rest, city_state: "", zip };
}

const residentFullName = (r: Record<string, unknown>) =>
  [r.first_name, r.middle_name, r.last_name]
    .map((v) => String(v || "").trim())
    .filter(Boolean)
    .join(" ")
    .trim() || "Resident";

const safeName = (s: string) => s.replace(/[^a-zA-Z0-9]+/g, "_").replace(/^_+|_+$/g, "") || "Resident";

const todayISODate = () => new Date().toISOString().slice(0, 10);

type Supa = ReturnType<typeof createClient>;

// Derive the packet variant from the resident's ACTIVE billing profiles.
// Returns { variant, reason, confidence, active_payers }.
async function deriveVariant(supa: Supa, residentId: string) {
  const { data: profiles, error } = await supa
    .from("billing_profile")
    .select("id, payer_alias_id, status, is_primary, is_soft_deleted, payer_name")
    .eq("resident_id", residentId);
  if (error) throw error;

  const active = (profiles || []).filter(
    (p) => p.status === "active" && p.is_soft_deleted !== true,
  );
  if (active.length === 0) {
    return {
      variant: "program_funded",
      reason: "No active billing profile on file — defaulted to Program-Funded. Please confirm before use.",
      confidence: "low",
      active_payers: [] as string[],
    };
  }

  // Resolve each active profile's payer alias canonical.
  const aliasIds = [...new Set(active.map((p) => p.payer_alias_id).filter(Boolean))] as string[];
  const aliasById: Record<string, { canonical: string; alias: string }> = {};
  if (aliasIds.length) {
    const { data: aliases, error: aErr } = await supa
      .from("payer_alias")
      .select("id, canonical, alias")
      .in("id", aliasIds);
    if (aErr) throw aErr;
    for (const a of aliases || []) {
      aliasById[a.id] = {
        canonical: String(a.canonical || "").toLowerCase(),
        alias: String(a.alias || ""),
      };
    }
  }

  const missingAlias = active.some((p) => !p.payer_alias_id || !aliasById[p.payer_alias_id as string]);
  const canons = active
    .map((p) => (p.payer_alias_id ? aliasById[p.payer_alias_id as string]?.canonical : ""))
    .filter(Boolean) as string[];
  const labels = active
    .map((p) => (p.payer_alias_id ? aliasById[p.payer_alias_id as string]?.alias : "") || String(p.payer_name || ""))
    .filter(Boolean);

  const programCanons = canons.filter((c) => !isPrivateCanon(c) && !isCharityCanon(c));
  const privateCanons = canons.filter((c) => isPrivateCanon(c));

  if (programCanons.length > 0) {
    return {
      variant: "program_funded",
      reason: `Active program payer(s): ${labels.join(", ") || programCanons.join(", ")}.`,
      confidence: missingAlias ? "low" : "high",
      active_payers: labels,
    };
  }
  if (privateCanons.length > 0 && !missingAlias) {
    return {
      variant: "private_pay",
      reason: `Only private-pay payer(s) active (${labels.join(", ") || privateCanons.join(", ")}); no program payer.`,
      confidence: "high",
      active_payers: labels,
    };
  }
  // Active profiles exist but no alias resolved (legacy rows missing
  // payer_alias_id) — can't derive reliably.
  return {
    variant: "program_funded",
    reason: "Active billing profile(s) present but the payer alias could not be resolved — defaulted to Program-Funded. Please confirm.",
    confidence: "low",
    active_payers: labels,
  };
}

// Build the merge-token object for the LIC 604 from the FACILITY only.
//
// Owner rule: licensee block mirrors facility info; real licensee names must
// never appear on a 604. The "Name of Licensee" sub-block in Section 1 is
// therefore filled with the SAME facility values as the facility block at the
// top of Section 1 — the llc table (which holds the real licensee person name)
// is intentionally NOT read here, so no code path can write llc.licensee to the
// document.
//
// Any field that can't be resolved is left as "" (docxtemplater nullGetter also
// blanks anything we miss).
function buildLic604Tokens(
  resident: Record<string, unknown>,
  facility: Record<string, unknown> | null,
) {
  const fac = facility || {};
  // Parse facility.address ("street, city, ST zip") ONCE and reuse for BOTH the
  // facility_* and licensee_* tokens.
  const facAddr = splitAddress(fac.address as string);
  const facilityName = cleanFacilityName(fac.name as string);
  const facilityStreet = facAddr.street || String(fac.address || "");
  const facilityPhone = String(fac.phone || "");
  return {
    resident_name: residentFullName(resident),
    facility_name: facilityName,
    facility_license_number: String(fac.care_home_license_number || ""),
    facility_phone: facilityPhone,
    facility_address: facilityStreet,
    facility_city_state: facAddr.city_state,
    facility_zip: facAddr.zip,
    // Licensee block MIRRORS the facility info above (owner rule — never the
    // real licensee name from the llc table).
    licensee_name: facilityName,
    licensee_phone: facilityPhone,
    licensee_mailing_address: facilityStreet,
    licensee_city_state: facAddr.city_state,
    licensee_zip: facAddr.zip,
    // Payment/remit address = the facility's physical address on file.
    facility_payment_address: String(fac.address || ""),
  };
}

// Per-form handler registry. Adding a form later = add an entry here + a token
// builder; the loop in the handler stays unchanged.
const FORM_HANDLERS: Record<
  string,
  {
    form_type: string;
    document_type: string;
    label: string;
    buildTokens: (
      resident: Record<string, unknown>,
      facility: Record<string, unknown> | null,
    ) => Record<string, string>;
  }
> = {
  lic_604: {
    form_type: "lic_604",
    document_type: "lic_604a",
    label: "LIC 604 Admission Agreement",
    buildTokens: buildLic604Tokens,
  },
};

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });

  try {
    const payload = await req.json().catch(() => ({}));
    const residentId = payload?.resident_id;
    const forms: string[] = Array.isArray(payload?.forms) && payload.forms.length
      ? payload.forms
      : ["lic_604"];
    const replaceConfirmed = payload?.replace_confirmed === true;
    const replaceReason = String(payload?.replace_reason || "").trim();
    const uploadedBy = payload?.uploaded_by ? String(payload.uploaded_by) : null;

    if (!residentId) return json({ success: false, error: "resident_id is required" });

    const supabaseUrl = Deno.env.get("SUPABASE_URL");
    const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
    if (!supabaseUrl || !serviceKey) {
      return json({ success: false, error: "Server misconfigured: missing Supabase service-role env." });
    }
    const supa = createClient(supabaseUrl, serviceKey);

    // a. Load resident.
    const { data: resident, error: rErr } = await supa
      .from("resident").select("*").eq("id", residentId).single();
    if (rErr || !resident) return json({ success: false, error: "Resident not found." });
    const residentName = residentFullName(resident);

    // b. Derive variant from the resident's active payer(s).
    const variantInfo = await deriveVariant(supa, residentId);

    // Preview mode: return the derived variant WITHOUT generating anything.
    // The UI calls this on resident-select to show the read-only variant badge.
    if (payload?.preview === true) {
      return json({
        success: true,
        preview: true,
        variant: variantInfo.variant,
        variant_reason: variantInfo.reason,
        variant_confidence: variantInfo.confidence,
        active_payers: variantInfo.active_payers,
      });
    }

    // Resolve the facility once for all forms. The llc table is intentionally
    // NOT read: the licensee block mirrors facility info (owner rule — real
    // licensee names must never appear on a 604).
    const facility = resident.assigned_facility_id
      ? (await supa.from("facility").select("*").eq("id", resident.assigned_facility_id).single()).data
      : null;

    const results: Record<string, unknown>[] = [];

    for (const formKey of forms) {
      const handler = FORM_HANDLERS[formKey];
      if (!handler) {
        results.push({ form: formKey, status: "skipped", error: "Unsupported form (piece 2 supports lic_604 only)." });
        continue;
      }

      // e. REPLACE GUARD — one current doc of this type per resident.
      const { data: existingRows, error: exErr } = await supa
        .from("resident_document")
        .select("id, document_name, file_url, uploaded_at, created_at")
        .eq("resident_id", residentId)
        .eq("document_type", handler.document_type)
        .order("created_at", { ascending: false })
        .limit(1);
      if (exErr) throw exErr;
      const existing = existingRows && existingRows[0];
      if (existing && !replaceConfirmed) {
        // Do NOT generate. Ask the UI to confirm replacement first.
        return json({
          success: false,
          requires_replace_confirmation: true,
          form: formKey,
          existing: {
            id: existing.id,
            document_name: existing.document_name,
            file_url: existing.file_url,
            uploaded_at: existing.uploaded_at || existing.created_at,
          },
          variant: variantInfo.variant,
          variant_reason: variantInfo.reason,
          variant_confidence: variantInfo.confidence,
        });
      }

      // c. Load the current template row + download the DOCX from the private bucket.
      const { data: tpl, error: tErr } = await supa
        .from("document_template")
        .select("*")
        .eq("form_type", handler.form_type)
        .eq("variant", variantInfo.variant)
        .eq("is_current", true)
        .limit(1)
        .maybeSingle();
      if (tErr) throw tErr;
      if (!tpl) {
        results.push({
          form: formKey,
          status: "error",
          error: `No current template for ${handler.form_type} / ${variantInfo.variant}. Upload + seed it first.`,
        });
        continue;
      }

      const bucket = tpl.storage_bucket || TEMPLATE_BUCKET_DEFAULT;
      const { data: tplBlob, error: dlErr } = await supa.storage.from(bucket).download(tpl.storage_path);
      if (dlErr || !tplBlob) {
        results.push({
          form: formKey,
          status: "error",
          error: `Template file not found in bucket '${bucket}' at '${tpl.storage_path}'. ${dlErr?.message || ""}`.trim(),
        });
        continue;
      }
      const tplBytes = new Uint8Array(await tplBlob.arrayBuffer());

      // d + f. Build tokens and fill with docxtemplater ({{ }} delimiters).
      const tokens = handler.buildTokens(resident, facility);
      let outBytes: Uint8Array;
      try {
        const zip = new PizZip(tplBytes);
        const doc = new Docxtemplater(zip, {
          delimiters: { start: "{{", end: "}}" },
          paragraphLoop: true,
          linebreaks: true,
          nullGetter: () => "",
        });
        doc.render(tokens);
        outBytes = doc.getZip().generate({ type: "uint8array" });
      } catch (fillErr) {
        results.push({
          form: formKey,
          status: "error",
          error: `Template fill failed: ${(fillErr as Error)?.message || String(fillErr)}`,
        });
        continue;
      }

      // g. Upload the filled DOCX (only after a successful fill).
      const path = `${residentId}/${Date.now()}-LIC604_${safeName(residentName)}.docx`;
      const up = await supa.storage.from(OUTPUT_BUCKET).upload(path, outBytes, {
        contentType: DOCX_MIME,
        upsert: false,
      });
      if (up.error) {
        results.push({ form: formKey, status: "error", error: `Upload failed: ${up.error.message}` });
        continue;
      }
      const fileUrl = supa.storage.from(OUTPUT_BUCKET).getPublicUrl(path).data.publicUrl;

      // h. Insert the resident_document row (only after a successful upload).
      const dateStr = todayISODate();
      let documentName = `${handler.label} — ${residentName} — ${dateStr}`;
      if (replaceConfirmed && existing && replaceReason) {
        documentName += ` (replaces prior; reason: ${replaceReason})`;
      }
      const { data: inserted, error: insErr } = await supa
        .from("resident_document")
        .insert({
          resident_id: residentId,
          document_type: handler.document_type,
          document_name: documentName,
          file_url: fileUrl,
          uploaded_at: new Date().toISOString(),
          ...(uploadedBy ? { uploaded_by: uploadedBy } : {}),
        })
        .select("id")
        .single();
      if (insErr) {
        results.push({ form: formKey, status: "error", error: `Record insert failed: ${insErr.message}` });
        continue;
      }

      results.push({
        form: formKey,
        status: "generated",
        document_type: handler.document_type,
        file_url: fileUrl,
        resident_document_id: inserted.id,
        replaced: !!(replaceConfirmed && existing),
      });
    }

    // i. Success envelope. Surface the single-form (lic_604) result at the top
    // level for the current UI while keeping the per-form breakdown for the packet.
    const primary = results.find((r) => r.status === "generated");
    const anyError = results.every((r) => r.status !== "generated");
    return json({
      success: !anyError,
      variant: variantInfo.variant,
      variant_reason: variantInfo.reason,
      variant_confidence: variantInfo.confidence,
      active_payers: variantInfo.active_payers,
      file_url: primary?.file_url,
      resident_document_id: primary?.resident_document_id,
      document_type: primary?.document_type,
      results,
      ...(anyError ? { error: results.map((r) => r.error).filter(Boolean).join("; ") || "Generation failed." } : {}),
    });
  } catch (err) {
    return json({ success: false, error: `Unexpected error: ${(err as Error)?.message || String(err)}` });
  }
});
