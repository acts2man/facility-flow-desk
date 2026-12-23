// analyze-med-list (Supabase Edge Function) — AI reading of hospital med lists.
//
// ─────────────────────────────────────────────────────────────────────────────
// README
// ─────────────────────────────────────────────────────────────────────────────
// PURPOSE
//   Reads one or more uploaded documents (photos/PDFs of hospital transfer
//   reports, home-med lists, discharge instructions) with the Anthropic API
//   (Claude vision) and lands the extracted medications in STAGING tables for a
//   human to review and commit later (PR 2). This is the "MAR Import from
//   Document" feature, PR 1 of 2.
//
//   ⚠️ ABSOLUTELY NO WRITES TO THE LIVE MAR. This function inserts ONLY into
//   `med_import_batch` and `med_import_line`. It NEVER inserts / updates /
//   deletes `medication`, `medication_log`, or any resident clinical table. The
//   live med list is READ (for cross-checking) but never mutated here — a human
//   commits accepted staged lines into `medication` via the PR-2 review UI.
//
// REQUIRED SECRET (Supabase Dashboard → Project Settings → Edge Functions):
//   ANTHROPIC_API_KEY         — Anthropic API key (x-api-key auth). SAME secret
//                               the analyze-receipt function uses.
//   SUPABASE_URL              — provided automatically by the platform
//   SUPABASE_SERVICE_ROLE_KEY — provided automatically by the platform
//
// AUTH
//   Called from INSIDE the app by a logged-in staff member (not a public token
//   flow). The caller's Supabase session JWT must ride on the Authorization
//   header; we validate it with supabase.auth.getUser() and 401 otherwise. This
//   mirrors the send-mastercare-report edge function's auth pattern.
//
// INPUT (POST JSON):
//   {
//     "resident_id": "<uuid>",                       // required
//     "file_paths": ["<storage object path>", ...]   // 1-10 images and/or PDFs
//   }
//   file_paths are paths inside the `resident-documents` bucket (a full Supabase
//   Storage object URL is also accepted and normalized).
//
// OUTPUT (the contract PR 2 consumes):
//   success             : HTTP 200 { ok:true,  batch_id, line_count, doc_summary }
//   analysis failed     : HTTP 200 { ok:false, reason:"analysis_failed", batch_id }
//                         (batch is marked status='discarded' with error_reason;
//                          the frontend offers "retry" = a fresh batch)
//   not authenticated   : HTTP 401 { ok:false, reason:"unauthenticated" }
//   bad input           : HTTP 400 { ok:false, reason:"invalid_input", error }
//   resident not found  : HTTP 404 { ok:false, reason:"resident_not_found" }
//   file too large (>8MB): HTTP 413 { ok:false, reason:"file_too_large", batch_id }
//
//   Staged rows (for PR 2's review screen), per med_import_line:
//     drug_name, strength, dose, route, frequency, prn, prn_indication,
//     quantity, refills, start_date, prescriber, pharmacy, source_snippet,
//     source_page, classification (new | duplicate_in_document | already_on_mar
//     | conflict | excluded), classification_note, matched_medication_id (a real
//     medication.id for already_on_mar/conflict, else null), confidence
//     (high|medium|low), include_by_default.
//
// DEPLOYMENT: manual, via the Supabase Dashboard (Edge Functions → Deploy).
//   The migration DDL (supabase/migrations/20260703000000_med_import_staging.sql)
//   must be run manually in the Supabase SQL editor before this function is used.
// ─────────────────────────────────────────────────────────────────────────────

import { createClient } from "jsr:@supabase/supabase-js@2";

// Documents live in the resident-documents bucket (BUCKETS.RESIDENT_DOCUMENTS).
const DOC_BUCKET = "resident-documents";

// Claude vision accepts these image types; PDFs go through a document block.
const SUPPORTED_MEDIA = new Set(["image/jpeg", "image/png", "image/webp", "application/pdf"]);

// Per-file ceiling: 8 MB of raw (decoded) bytes.
const MAX_BYTES = 8 * 1024 * 1024;
const MAX_FILES = 10;
const MAX_LINES = 200; // defensive cap on staged rows

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

const json = (b: Record<string, unknown>, status = 200) =>
  new Response(JSON.stringify(b), { status, headers: { ...CORS, "Content-Type": "application/json" } });

// Infer a supported media type from a file path/extension.
function mediaFromPath(path: string): string | null {
  const ext = (path.split("?")[0].split(".").pop() || "").toLowerCase();
  if (ext === "jpg" || ext === "jpeg") return "image/jpeg";
  if (ext === "png") return "image/png";
  if (ext === "webp") return "image/webp";
  if (ext === "pdf") return "application/pdf";
  return null;
}

// Normalize an incoming path to an object key INSIDE the resident-documents
// bucket. Callers usually store a bucket-relative path, but sometimes hand us a
// full Storage URL — strip everything up to and including the bucket segment.
function normalizeObjectPath(raw: string): string {
  let p = String(raw || "").trim();
  const marker = `/${DOC_BUCKET}/`;
  const idx = p.indexOf(marker);
  if (idx !== -1) p = p.slice(idx + marker.length);
  if (p.startsWith(`${DOC_BUCKET}/`)) p = p.slice(DOC_BUCKET.length + 1);
  return p.replace(/^\/+/, "").split("?")[0];
}

// Base64-encode a byte array without blowing the call stack on large files.
function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

// Keep only strict YYYY-MM-DD dates (a Postgres date column rejects "" / junk).
function cleanDate(v: unknown): string | null {
  const s = String(v ?? "").trim();
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : null;
}

function cleanInt(v: unknown): number | null {
  const n = Number(v);
  return Number.isInteger(n) ? n : null;
}

function str(v: unknown): string | null {
  const s = String(v ?? "").trim();
  return s ? s : null;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });

  // Tracked so error paths after batch creation can report/flag the batch.
  let batchId: string | null = null;
  let supabase: ReturnType<typeof createClient> | null = null;

  try {
    const supabaseUrl = Deno.env.get("SUPABASE_URL");
    const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
    if (!supabaseUrl || !serviceKey) {
      return json({ ok: false, reason: "server_misconfigured", error: "missing Supabase service-role env" }, 500);
    }
    supabase = createClient(supabaseUrl, serviceKey);

    // ── 1a. Require an authenticated caller. ──────────────────────────────────
    const authHeader = req.headers.get("Authorization") || "";
    const token = authHeader.replace(/^Bearer\s+/i, "").trim();
    if (!token) return json({ ok: false, reason: "unauthenticated" }, 401);
    const { data: { user }, error: authErr } = await supabase.auth.getUser(token);
    if (authErr || !user) return json({ ok: false, reason: "unauthenticated" }, 401);
    const callerEmail = user.email || user.id;

    // ── 1b. Validate input. ───────────────────────────────────────────────────
    const body = await req.json().catch(() => ({} as Record<string, unknown>));
    const residentId = str((body as any).resident_id);
    const rawPaths = Array.isArray((body as any).file_paths) ? (body as any).file_paths : [];
    const filePaths = rawPaths.map((p: unknown) => String(p ?? "").trim()).filter(Boolean);

    if (!residentId) return json({ ok: false, reason: "invalid_input", error: "resident_id is required" }, 400);
    if (filePaths.length < 1) {
      return json({ ok: false, reason: "invalid_input", error: "at least one file path is required" }, 400);
    }
    if (filePaths.length > MAX_FILES) {
      return json({ ok: false, reason: "invalid_input", error: `at most ${MAX_FILES} files per import` }, 400);
    }

    // ── 1c. Validate the resident exists; derive llc_id from resident->facility.
    const { data: resident, error: resErr } = await supabase
      .from("resident")
      .select("id, assigned_facility_id, llc_id")
      .eq("id", residentId)
      .maybeSingle();
    if (resErr) throw resErr;
    if (!resident) return json({ ok: false, reason: "resident_not_found" }, 404);

    let llcId: string | null = null;
    if (resident.assigned_facility_id) {
      const { data: facility } = await supabase
        .from("facility")
        .select("llc_id")
        .eq("id", resident.assigned_facility_id)
        .maybeSingle();
      llcId = facility?.llc_id ?? null;
    }
    // Denormalized fallback only if the facility chain yielded nothing (staging
    // metadata, not a billing source of truth).
    if (!llcId) llcId = resident.llc_id ?? null;

    // ── 2. Create the batch row (status='processing'). ────────────────────────
    const { data: batch, error: batchErr } = await supabase
      .from("med_import_batch")
      .insert({
        resident_id: residentId,
        uploaded_by: callerEmail,
        source_files: filePaths,
        status: "processing",
        llc_id: llcId,
      })
      .select("id")
      .single();
    if (batchErr) throw batchErr;
    batchId = batch.id as string;

    // Helper: flag the batch as discarded with a reason, then return a response.
    const failBatch = async (reason: string, status: number, errorReason: string) => {
      try {
        await supabase!
          .from("med_import_batch")
          .update({ status: "discarded", error_reason: errorReason, updated_at: new Date().toISOString() })
          .eq("id", batchId);
      } catch (_e) { /* best-effort */ }
      return json({ ok: false, reason, batch_id: batchId }, status);
    };

    // ── 3. Download each file → base64. Reject any file >8MB with a clean 413. ─
    const pages: Array<{ media_type: string; data: string }> = [];
    for (const rawPath of filePaths) {
      const objectPath = normalizeObjectPath(rawPath);
      if (!objectPath) return await failBatch("analysis_failed", 200, `unreadable path: ${rawPath}`);

      // A Cheema packet or Social Security Card scan carries an SSN and opens only behind the PIN
      // (migration 20261216003000). This function reads with the service role, so it asks the lock
      // list itself and never sends such a file to analysis.
      const { data: locked, error: lockErr } = await supabase.rpc("is_locked_resident_object", {
        p_bucket: DOC_BUCKET, p_name: objectPath,
      });
      if (lockErr || locked === true) {
        return await failBatch("analysis_failed", 200, `file not allowed: ${objectPath}`);
      }

      const { data: blob, error: dErr } = await supabase.storage.from(DOC_BUCKET).download(objectPath);
      if (dErr || !blob) return await failBatch("analysis_failed", 200, `download failed: ${objectPath}`);

      const blobType = (blob as Blob).type || "";
      const mediaType = SUPPORTED_MEDIA.has(blobType) ? blobType : (mediaFromPath(objectPath) || "");
      if (!SUPPORTED_MEDIA.has(mediaType)) {
        return await failBatch("analysis_failed", 200, `unsupported file type: ${objectPath}`);
      }

      const buf = new Uint8Array(await (blob as Blob).arrayBuffer());
      if (buf.byteLength > MAX_BYTES) {
        return await failBatch("file_too_large", 413, `file exceeds 8MB: ${objectPath}`);
      }
      pages.push({ media_type: mediaType, data: bytesToBase64(buf) });
    }

    // ── 4. Fetch the resident's CURRENT active meds (READ-ONLY cross-check). ──
    const { data: liveMedRows, error: medErr } = await supabase
      .from("medication")
      .select("id, medication_name, dosage, frequency, route, prescribing_physician")
      .eq("resident_id", residentId)
      .eq("status", "active");
    if (medErr) throw medErr;

    // Model-facing list uses stable indices; we map an index back to the real
    // medication.id ourselves (never trust an id from the model).
    const liveMeds = (liveMedRows ?? []).map((m: any, i: number) => ({
      index: i,
      drug_name: String(m.medication_name ?? "").trim(),
      dosage: String(m.dosage ?? "").trim(),
      frequency: String(m.frequency ?? "").trim(),
      route: String(m.route ?? "").trim(),
      prescriber: String(m.prescribing_physician ?? "").trim(),
    }));
    const medIdByIndex = (liveMedRows ?? []).map((m: any) => String(m.id));

    // ── 5. Single Anthropic Messages API call. ────────────────────────────────
    const anthropicKey = Deno.env.get("ANTHROPIC_API_KEY");
    if (!anthropicKey) return await failBatch("analysis_failed", 200, "missing ANTHROPIC_API_KEY");

    const instructions =
      `You are a clinical intake assistant reading hospital/pharmacy medication paperwork for a ` +
      `senior-care operator. Your ONLY job is to extract medications into structured staging data. ` +
      `You are NOT updating any chart — a human reviews everything you return.\n\n` +
      `THE RESIDENT'S CURRENT ACTIVE MEDICATIONS (from our live MAR; may be empty). ` +
      `Use these ONLY for cross-checking. "matched_medication_index" refers to the "index" field here:\n` +
      `${JSON.stringify(liveMeds, null, 2)}\n\n` +
      `EXTRACTION INSTRUCTIONS:\n` +
      `- Extract EVERY medication entry from the attached documents. Per med capture: drug_name, ` +
      `strength, dose, route, frequency, prn (boolean) + prn_indication, quantity, refills, start_date ` +
      `(YYYY-MM-DD or null), prescriber, pharmacy, source_page (1-based page/image number this med came ` +
      `from), and a short verbatim source_snippet quoting the text you read it from.\n` +
      `- HANDWRITTEN ANNOTATIONS: entries that are struck through / crossed out, or hand-marked ` +
      `"Duplicate", are NOT part of the active med set. A crossed-out / discontinued entry => ` +
      `classification "excluded". A same-drug entry that appears more than once in the document => ` +
      `collapse into ONE line with classification "duplicate_in_document" and a classification_note ` +
      `(e.g. "listed 2x, one marked Duplicate").\n` +
      `- CHECKBOX STATE: if an entry has a checkbox (e.g. "order as inpatient" checked/unchecked), record ` +
      `that state in classification_note. Do NOT exclude a med solely because its box is unchecked.\n` +
      `- SOURCE OF TRUTH: if the upload contains BOTH a transfer / home-meds report AND discharge ` +
      `instructions, the DISCHARGE INSTRUCTIONS are authoritative for the final med set. Use ` +
      `transfer-report pages only to enrich fields (pharmacy, quantity, start dates) that are missing ` +
      `from the discharge instructions. If the two documents DISAGREE on dose/frequency for the same ` +
      `drug, set classification "conflict" with a classification_note quoting BOTH.\n` +
      `- CROSS-CHECK against the current-MAR list above: exact drug match with the SAME dose/frequency ` +
      `=> classification "already_on_mar" and set matched_medication_index. Same drug but DIFFERENT ` +
      `dose/frequency => classification "conflict", set matched_medication_index, and add a note quoting ` +
      `both (ours vs the document). Otherwise => classification "new".\n` +
      `- CONFIDENCE per line: "high" | "medium" | "low". If handwriting or scan quality makes a field ` +
      `uncertain, leave THAT field null and lower the confidence — do NOT guess. NEVER invent a ` +
      `medication, strength, dose, or frequency that is not present in the documents.\n` +
      `- Also produce doc_summary: 1-2 sentences describing what the documents are (e.g. "Mercy General ` +
      `transfer report (4 pages) + discharge instructions").\n\n` +
      `RESPOND WITH ONLY a JSON object (no markdown fences, no preamble, no trailing text) in exactly ` +
      `this shape:\n` +
      `{\n` +
      `  "doc_summary": string,\n` +
      `  "lines": [\n` +
      `    {\n` +
      `      "drug_name": string, "strength": string|null, "dose": string|null, "route": string|null,\n` +
      `      "frequency": string|null, "prn": boolean, "prn_indication": string|null,\n` +
      `      "quantity": string|null, "refills": string|null, "start_date": "YYYY-MM-DD"|null,\n` +
      `      "prescriber": string|null, "pharmacy": string|null, "source_snippet": string,\n` +
      `      "source_page": number|null,\n` +
      `      "classification": "new"|"duplicate_in_document"|"already_on_mar"|"conflict"|"excluded",\n` +
      `      "classification_note": string|null,\n` +
      `      "matched_medication_index": number|null,\n` +
      `      "confidence": "high"|"medium"|"low"\n` +
      `    }\n` +
      `  ]\n` +
      `}`;

    // All pages IN ORDER, then the instruction text block.
    const content: Array<Record<string, unknown>> = pages.map((p) =>
      p.media_type === "application/pdf"
        ? { type: "document", source: { type: "base64", media_type: p.media_type, data: p.data } }
        : { type: "image", source: { type: "base64", media_type: p.media_type, data: p.data } }
    );
    content.push({ type: "text", text: instructions });

    let rawText = "";
    try {
      const resp = await fetch("https://api.anthropic.com/v1/messages", {
        method: "POST",
        headers: {
          "x-api-key": anthropicKey,
          "anthropic-version": "2023-06-01",
          "content-type": "application/json",
        },
        body: JSON.stringify({
          model: "claude-sonnet-4-6",
          max_tokens: 8000,
          messages: [{ role: "user", content }],
        }),
      });
      if (!resp.ok) {
        console.warn("[analyze-med-list] anthropic non-2xx", resp.status);
        return await failBatch("analysis_failed", 200, `anthropic http ${resp.status}`);
      }
      const data = await resp.json();
      rawText = (Array.isArray(data?.content) ? data.content : [])
        .filter((b: any) => b?.type === "text")
        .map((b: any) => b.text)
        .join("")
        .trim();
    } catch (err) {
      console.warn("[analyze-med-list] anthropic call failed", (err as Error)?.message);
      return await failBatch("analysis_failed", 200, "anthropic call failed");
    }

    // ── 6. Parse defensively — strip ```json fences, isolate outer {…}. ───────
    let parsed: any;
    try {
      let cleaned = rawText.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "").trim();
      if (!cleaned.startsWith("{")) {
        const s = cleaned.indexOf("{");
        const e = cleaned.lastIndexOf("}");
        if (s !== -1 && e !== -1 && e > s) cleaned = cleaned.slice(s, e + 1);
      }
      parsed = JSON.parse(cleaned);
    } catch {
      return await failBatch("analysis_failed", 200, "model returned unparseable JSON");
    }
    if (!parsed || typeof parsed !== "object" || !Array.isArray(parsed.lines)) {
      return await failBatch("analysis_failed", 200, "model JSON missing lines array");
    }

    const docSummary = str(parsed.doc_summary) || "";
    const VALID_CLASS = new Set(["new", "duplicate_in_document", "already_on_mar", "conflict", "excluded"]);
    const VALID_CONF = new Set(["high", "medium", "low"]);
    const FORCE_EXCLUDE_CLASS = new Set(["excluded", "duplicate_in_document", "already_on_mar"]);

    // ── 7. Server-side validation + normalization. ────────────────────────────
    const rows: Array<Record<string, unknown>> = [];
    let lineNo = 0;
    for (const raw of parsed.lines.slice(0, MAX_LINES)) {
      const drugName = str(raw?.drug_name);
      if (!drugName) continue; // drop empty-drug lines

      const classification = VALID_CLASS.has(raw?.classification) ? raw.classification : "new";
      const confidence = VALID_CONF.has(raw?.confidence) ? raw.confidence : "low";

      // Map the model's index back to a REAL medication.id — only meaningful for
      // already_on_mar / conflict. Never trust a raw id from the model.
      let matchedMedicationId: string | null = null;
      const idx = raw?.matched_medication_index;
      if (
        (classification === "already_on_mar" || classification === "conflict") &&
        Number.isInteger(idx) && idx >= 0 && idx < medIdByIndex.length
      ) {
        matchedMedicationId = medIdByIndex[idx];
      }

      // include_by_default: true ONLY for a new med at high/medium confidence.
      let includeByDefault = classification === "new" && (confidence === "high" || confidence === "medium");
      if (FORCE_EXCLUDE_CLASS.has(classification) || confidence === "low") includeByDefault = false;

      lineNo += 1;
      rows.push({
        batch_id: batchId,
        llc_id: llcId,
        line_no: lineNo,
        drug_name: drugName,
        strength: str(raw?.strength),
        dose: str(raw?.dose),
        route: str(raw?.route),
        frequency: str(raw?.frequency),
        prn: raw?.prn === true,
        prn_indication: str(raw?.prn_indication),
        quantity: str(raw?.quantity),
        refills: str(raw?.refills),
        start_date: cleanDate(raw?.start_date),
        prescriber: str(raw?.prescriber),
        pharmacy: str(raw?.pharmacy),
        source_snippet: str(raw?.source_snippet),
        source_page: cleanInt(raw?.source_page),
        classification,
        classification_note: str(raw?.classification_note),
        matched_medication_id: matchedMedicationId,
        confidence,
        include_by_default: includeByDefault,
      });
    }

    // ── 8. Insert staged lines; flip the batch to ready_for_review. ───────────
    if (rows.length > 0) {
      const { error: insErr } = await supabase.from("med_import_line").insert(rows);
      if (insErr) throw insErr;
    }

    const { error: updErr } = await supabase
      .from("med_import_batch")
      .update({ status: "ready_for_review", doc_summary: docSummary, updated_at: new Date().toISOString() })
      .eq("id", batchId);
    if (updErr) throw updErr;

    return json({ ok: true, batch_id: batchId, line_count: rows.length, doc_summary: docSummary });
  } catch (err) {
    console.error("[analyze-med-list] unexpected error", (err as Error)?.message);
    // Best-effort: flag the batch so it isn't stuck at 'processing' forever.
    if (supabase && batchId) {
      try {
        await supabase
          .from("med_import_batch")
          .update({ status: "discarded", error_reason: "unexpected server error", updated_at: new Date().toISOString() })
          .eq("id", batchId);
      } catch (_e) { /* ignore */ }
    }
    return json({ ok: false, reason: "analysis_failed", batch_id: batchId }, 500);
  }
});
