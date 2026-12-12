// analyze-receipt (Supabase Edge Function) — AI receipt reading + GL coding suggestions.
//
// ─────────────────────────────────────────────────────────────────────────────
// README
// ─────────────────────────────────────────────────────────────────────────────
// PURPOSE
//   Reads an uploaded receipt image/PDF with the Anthropic API (Claude vision)
//   and returns coding suggestions for the public /submit-receipt/[token] flow
//   (src/pages/ReceiptSubmission.jsx). It NEVER trusts client-supplied charge
//   details — the amount/merchant/date all come from the receipt_pending row the
//   token resolves to. The frontend uses the suggestion to pre-fill the split
//   coding UI; a "no suggestion" result just means the cardholder codes manually.
//
// REQUIRED SECRET (set in Supabase Dashboard → Project Settings → Edge Functions):
//   ANTHROPIC_API_KEY        — Anthropic API key (x-api-key auth)
//   SUPABASE_URL             — provided automatically by the platform
//   SUPABASE_SERVICE_ROLE_KEY — provided automatically by the platform
//
// INPUT (POST JSON):
//   {
//     "submission_token": "<token>",              // required — validated against receipt_pending
//     "receipt_path": "<storage object path>",    // path inside the billing-documents bucket
//     "receipt_base64": "<base64 file bytes>",    // OR pass the raw bytes directly (with media_type)
//     "media_type": "image/jpeg|image/png|image/webp|application/pdf"
//   }
//   Provide EITHER receipt_path OR (receipt_base64 + media_type).
//
// OUTPUT (HTTP 200 unless noted):
//   success : { "ok": true, "suggestion": {
//                 "merchant": string|null,
//                 "receipt_date": "YYYY-MM-DD"|null,
//                 "receipt_total": number|null,
//                 "line_summary": string,
//                 "suggested_lines": [ { "gl_code": string, "gl_name": string, "amount": number, "rationale": string } ],
//                 "suggested_facility_id": string|null,
//                 "amount_match": "exact"|"mismatch"|"unknown",
//                 "confidence": "high"|"medium"|"low"
//               } }
//   analysis failed (unreadable file / model error / bad JSON):
//               { "ok": false, "reason": "analysis_failed" }   (HTTP 200 — code manually)
//   invalid/expired token:   { "ok": false, "reason": "invalid_token" }   (HTTP 401)
//   file too large (>8MB):   { "ok": false, "reason": "file_too_large" }  (HTTP 413)
//
// ACCESS RULES (sec-C, 2026-12-12; docs/security/SEC_C_ANALYZE_RECEIPT.md)
//   1. The caller must be a signed-in, ACTIVE CRM login (the page already requires one).
//   2. receipt_path must be a file in THIS request's own folder: receipts/<receipt_pending.id>/<file>. Nothing else in the
//      private billing-documents bucket can be read through this function.
//   3. Each model call first claims budget via public.receipt_analysis_claim (per login / per request / global). If the claim
//      cannot be made the function does NOT call the model (the page falls back to manual coding).
//   verify_jwt is unchanged (OFF): the browser's invoke() sends the user's session token, which this function checks itself.
//
// DEPLOYMENT: manual, via the Supabase Dashboard (Edge Functions → Deploy).
//   It writes only the cost ledger above; no business table is written.
// ─────────────────────────────────────────────────────────────────────────────

import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.0";
import {
  ANALYSIS_LIMITS, authorizeAnalysisCaller, boundReceiptPath, interpretClaim,
} from "../_shared/receiptAnalysisAccess.ts";

// Storage bucket the receipt page uploads to (BUCKETS.BILLING_DOCUMENTS in the app).
const RECEIPT_BUCKET = "billing-documents";

// Receipt_pending statuses that are still "open" for analysis. A token that
// resolves to any other status (or no row) is treated as invalid → 401.
const OPEN_STATUSES = new Set(["pending", "submitted"]);

// File-size ceiling. 8 MB of raw bytes; base64 inflates ~4/3 so we check the
// decoded byte length, never the base64 string length.
const MAX_BYTES = 8 * 1024 * 1024;

// Claude vision only accepts these image types; PDFs go through a document block.
const SUPPORTED_MEDIA = new Set(["image/jpeg", "image/png", "image/webp", "application/pdf"]);

// CORS matches the sibling edge functions — this is called from the public,
// unauthenticated token page, so any origin must be allowed.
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

// Normalize an incoming receipt_path to an object path INSIDE the bucket. The
// frontend stores a bucket-relative path (e.g. "receipts/<id>/<ts>-0.jpg"), but
// callers sometimes hand us a full public URL — strip everything up to and
// including the bucket segment so supabase.storage.download() gets a clean key.
function normalizeObjectPath(raw: string): string {
  let p = String(raw || "").trim();
  const marker = `/${RECEIPT_BUCKET}/`;
  const idx = p.indexOf(marker);
  if (idx !== -1) p = p.slice(idx + marker.length);
  // A leading "<bucket>/" prefix (no scheme) is also stripped.
  if (p.startsWith(`${RECEIPT_BUCKET}/`)) p = p.slice(RECEIPT_BUCKET.length + 1);
  return p.replace(/^\/+/, "");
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

// Decoded byte length of a base64 string (padding-aware), without decoding it.
function base64ByteLength(b64: string): number {
  const clean = b64.replace(/=+$/, "");
  return Math.floor((clean.length * 3) / 4);
}

// Round to cents for tolerant money comparison.
const cents = (n: number) => Math.round(n * 100);

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });

  try {
    const body = await req.json().catch(() => ({} as Record<string, unknown>));
    const submission_token = String((body as any).submission_token ?? "").trim();
    const receipt_path = (body as any).receipt_path ? String((body as any).receipt_path) : "";
    const receipt_base64 = (body as any).receipt_base64 ? String((body as any).receipt_base64) : "";
    const client_media_type = (body as any).media_type ? String((body as any).media_type) : "";

    if (!submission_token) return json({ ok: false, reason: "invalid_token" }, 401);
    if (!receipt_path && !receipt_base64) {
      return json({ ok: false, reason: "analysis_failed" });
    }

    const supa = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
    );

    // ── 0. Who is asking? A signed-in, active CRM login; anything else gets the same answer as a bad token. ──
    const caller = await authorizeAnalysisCaller({
      authHeader: req.headers.get("Authorization"),
      getUser: async (jwt) => {
        const { data, error } = await supa.auth.getUser(jwt);
        return error || !data?.user ? null : { id: data.user.id };
      },
      isActive: async (uid) => {
        const { data, error } = await supa.from("user_profile").select("is_active").eq("id", uid).maybeSingle();
        return !error && data?.is_active === true;
      },
    });
    if (!caller.ok) return json({ ok: false, reason: "invalid_token" }, 401);

    // ── 1. Validate the token. All charge context comes from THIS row; nothing
    //       about the charge is ever taken from the client. ────────────────────
    const { data: pending, error: pErr } = await supa
      .from("receipt_pending")
      .select("*")
      .eq("submission_token", submission_token)
      .maybeSingle();
    if (pErr) throw pErr;
    if (!pending || !OPEN_STATUSES.has(String(pending.status))) {
      return json({ ok: false, reason: "invalid_token" }, 401);
    }

    // receipt_pending.amount is stored as a positive absolute (see cardReceiptMatch.js).
    const chargeAmount = Math.abs(Number(pending.amount) || 0);
    const chargeMerchant = String(pending.vendor_name ?? "").trim();
    const chargeDate = pending.transaction_date ? String(pending.transaction_date) : "";

    // ── 2. Obtain the receipt bytes as base64 + media type. Either the caller
    //       supplied raw base64, or we download the object from Storage with the
    //       service-role client. Reject >8MB with a clean 413. ─────────────────
    let fileBase64 = "";
    let mediaType = "";

    if (receipt_base64) {
      if (!SUPPORTED_MEDIA.has(client_media_type)) {
        return json({ ok: false, reason: "analysis_failed" });
      }
      if (base64ByteLength(receipt_base64) > MAX_BYTES) {
        return json({ ok: false, reason: "file_too_large" }, 413);
      }
      fileBase64 = receipt_base64;
      mediaType = client_media_type;
    } else {
      // Only this request's own uploads (receipts/<pending.id>/<file>); any other object is refused before a download.
      const objectPath = boundReceiptPath(normalizeObjectPath(receipt_path), String(pending.id));
      if (!objectPath) return json({ ok: false, reason: "analysis_failed" });

      const { data: blob, error: dErr } = await supa.storage.from(RECEIPT_BUCKET).download(objectPath);
      if (dErr || !blob) return json({ ok: false, reason: "analysis_failed" });

      // Prefer the object's own content type; fall back to the extension. Only
      // accept types Claude vision can read.
      const blobType = (blob as Blob).type || "";
      mediaType = SUPPORTED_MEDIA.has(blobType) ? blobType : (mediaFromPath(objectPath) || "");
      if (!SUPPORTED_MEDIA.has(mediaType)) return json({ ok: false, reason: "analysis_failed" });

      const buf = new Uint8Array(await (blob as Blob).arrayBuffer());
      if (buf.byteLength > MAX_BYTES) return json({ ok: false, reason: "file_too_large" }, 413);
      fileBase64 = bytesToBase64(buf);
    }

    // ── 3. Fetch context lists (read-only). GL codes are the global
    //       expense_category table; facilities are filtered to active rows. ─────
    const { data: glRows, error: glErr } = await supa
      .from("expense_category")
      .select("*")
      .eq("active", true);
    if (glErr) throw glErr;

    // description column may or may not exist on expense_category — read it
    // defensively so a missing column never breaks the list.
    const glCodes = (glRows ?? [])
      .map((r: any) => ({
        code: String(r.code ?? "").trim(),
        name: String(r.name ?? "").trim(),
        description: r.description ? String(r.description).trim() : "",
      }))
      .filter((g) => g.code);
    const glCodeSet = new Set(glCodes.map((g) => g.code));
    const glNameByCode = new Map(glCodes.map((g) => [g.code, g.name]));

    // Facilities: fetch all, then treat is_active !== false as active (matches
    // the codebase's tolerant active handling; avoids erroring on legacy nulls).
    const { data: facRows, error: fErr } = await supa.from("facility").select("*");
    if (fErr) throw fErr;
    const facilities = (facRows ?? [])
      .filter((f: any) => f.is_active !== false)
      .map((f: any) => ({
        id: String(f.id),
        // Facility name may carry a UI-only "#NN " prefix — strip for the model.
        name: String(f.name ?? "").replace(/^#\d+\s*/, "").trim(),
        address: String(f.address ?? "").trim(),
        city: String(f.city ?? "").trim(),
      }));
    const facilityIdSet = new Set(facilities.map((f) => f.id));

    // ── 4. Call the Anthropic Messages API. ──────────────────────────────────
    const anthropicKey = Deno.env.get("ANTHROPIC_API_KEY");
    if (!anthropicKey) return json({ ok: false, reason: "analysis_failed" });

    // Cost limit: claim budget BEFORE the paid call. Fails closed (no claim, no model call).
    const claim = interpretClaim(await supa.rpc("receipt_analysis_claim", {
      p_user_id: caller.userId,
      p_pending_id: pending.id,
      p_per_user_hour: ANALYSIS_LIMITS.perUserPerHour,
      p_per_pending_day: ANALYSIS_LIMITS.perPendingPerDay,
      p_global_day: ANALYSIS_LIMITS.globalPerDay,
    }));
    if (!claim.allowed) {
      return json({ ok: false, reason: claim.reason === "rate_limited" ? "rate_limited" : "analysis_unavailable" },
        claim.reason === "rate_limited" ? 429 : 503);
    }

    const glList = glCodes
      .map((g) => `${g.code} — ${g.name}${g.description ? ` (${g.description})` : ""}`)
      .join("\n");
    const facilityList = facilities
      .map((f) => `${f.id} | ${f.name} | ${[f.address, f.city].filter(Boolean).join(", ")}`)
      .join("\n");

    const instructions =
      `You are coding a business receipt for a senior-care operator. A card charge was made and we need to code it.\n\n` +
      `BANK-FEED CHARGE DETAILS (authoritative — the receipt should match this charge):\n` +
      `  • Amount charged: $${chargeAmount.toFixed(2)}\n` +
      `  • Merchant (from bank feed): ${chargeMerchant || "(unknown)"}\n` +
      `  • Transaction date: ${chargeDate || "(unknown)"}\n\n` +
      `AVAILABLE GL CODES (you MUST choose gl_code values ONLY from this list — never invent a code):\n${glList || "(none)"}\n\n` +
      `FACILITIES (id | name | address):\n${facilityList || "(none)"}\n\n` +
      `TASK: Read the attached receipt and respond with ONLY a JSON object (no markdown fences, no preamble, no trailing text) in exactly this shape:\n` +
      `{\n` +
      `  "merchant": string|null,\n` +
      `  "receipt_date": "YYYY-MM-DD"|null,\n` +
      `  "receipt_total": number|null,\n` +
      `  "line_summary": string,\n` +
      `  "suggested_lines": [ { "gl_code": string, "gl_name": string, "amount": number, "rationale": string } ],\n` +
      `  "suggested_facility_id": string|null,\n` +
      `  "amount_match": "exact"|"mismatch"|"unknown",\n` +
      `  "confidence": "high"|"medium"|"low"\n` +
      `}\n\n` +
      `RULES:\n` +
      `- line_summary is a 1-2 sentence description of what was purchased.\n` +
      `- gl_code values MUST come from the provided GL list above. Set gl_name to that code's name.\n` +
      `- When confidence is "high" and the receipt total matches the charge amount, suggested_lines amounts MUST sum to the CHARGE amount ($${chargeAmount.toFixed(2)}).\n` +
      `- If the receipt total does NOT equal the charge amount, still suggest coding for what the receipt shows, and set amount_match to "mismatch".\n` +
      `- Set suggested_facility_id ONLY if the receipt ITSELF indicates a specific facility (e.g. a delivery/ship-to address matching a facility address above); otherwise null.\n` +
      `- amount_match: "exact" if receipt_total is within $0.01 of the charge amount, "mismatch" if it differs, "unknown" if you cannot read a total.\n` +
      `- If the image is unreadable or is not a receipt, return confidence "low" with an empty suggested_lines array.`;

    const anthropicBody = {
      model: "claude-sonnet-4-6",
      max_tokens: 1500,
      messages: [
        {
          role: "user",
          content: [
            mediaType === "application/pdf"
              ? { type: "document", source: { type: "base64", media_type: mediaType, data: fileBase64 } }
              : { type: "image", source: { type: "base64", media_type: mediaType, data: fileBase64 } },
            { type: "text", text: instructions },
          ],
        },
      ],
    };

    let rawText = "";
    try {
      const resp = await fetch("https://api.anthropic.com/v1/messages", {
        method: "POST",
        headers: {
          "x-api-key": anthropicKey,
          "anthropic-version": "2023-06-01",
          "content-type": "application/json",
        },
        body: JSON.stringify(anthropicBody),
      });
      if (!resp.ok) {
        // Never surface the raw Anthropic error to the client.
        console.warn("[analyze-receipt] anthropic non-2xx", resp.status);
        return json({ ok: false, reason: "analysis_failed" });
      }
      const data = await resp.json();
      rawText = (Array.isArray(data?.content) ? data.content : [])
        .filter((b: any) => b?.type === "text")
        .map((b: any) => b.text)
        .join("")
        .trim();
    } catch (err) {
      console.warn("[analyze-receipt] anthropic call failed", (err as Error)?.message);
      return json({ ok: false, reason: "analysis_failed" });
    }

    // ── 5. Parse defensively — strip ```json fences, JSON.parse in try/catch. ─
    let parsed: any;
    try {
      let cleaned = rawText.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "").trim();
      // If the model wrapped extra prose around the object, isolate the outermost {...}.
      if (!cleaned.startsWith("{")) {
        const s = cleaned.indexOf("{");
        const e = cleaned.lastIndexOf("}");
        if (s !== -1 && e !== -1 && e > s) cleaned = cleaned.slice(s, e + 1);
      }
      parsed = JSON.parse(cleaned);
    } catch {
      return json({ ok: false, reason: "analysis_failed" });
    }
    if (!parsed || typeof parsed !== "object") {
      return json({ ok: false, reason: "analysis_failed" });
    }

    // ── 6. Server-side validation (never trust the model's math or code list). ─
    const receiptTotal =
      parsed.receipt_total === null || parsed.receipt_total === undefined
        ? null
        : Number(parsed.receipt_total);
    const receiptTotalValid = receiptTotal !== null && Number.isFinite(receiptTotal);

    // Keep only lines whose gl_code is in the fetched GL list; normalize gl_name
    // to the authoritative name and amount to a finite number.
    const rawLines = Array.isArray(parsed.suggested_lines) ? parsed.suggested_lines : [];
    let suggestedLines = rawLines
      .map((l: any) => ({
        gl_code: String(l?.gl_code ?? "").trim(),
        amount: Number(l?.amount),
        rationale: String(l?.rationale ?? "").trim(),
      }))
      .filter((l: any) => glCodeSet.has(l.gl_code) && Number.isFinite(l.amount))
      .map((l: any) => ({
        gl_code: l.gl_code,
        gl_name: glNameByCode.get(l.gl_code) || "",
        amount: Math.round(l.amount * 100) / 100,
        rationale: l.rationale,
      }));

    // Drop a facility suggestion that isn't a real facility id.
    const suggestedFacilityId =
      parsed.suggested_facility_id && facilityIdSet.has(String(parsed.suggested_facility_id))
        ? String(parsed.suggested_facility_id)
        : null;

    // Recompute amount_match ourselves from receipt_total vs the charge amount.
    let amountMatch: "exact" | "mismatch" | "unknown";
    if (!receiptTotalValid) amountMatch = "unknown";
    else if (Math.abs(cents(receiptTotal!) - cents(chargeAmount)) <= 1) amountMatch = "exact";
    else amountMatch = "mismatch";

    // Confidence: start from the model, then downgrade to low if validation
    // emptied the lines.
    let confidence: "high" | "medium" | "low" =
      parsed.confidence === "high" || parsed.confidence === "medium" || parsed.confidence === "low"
        ? parsed.confidence
        : "low";
    if (suggestedLines.length === 0) confidence = "low";

    const suggestion = {
      merchant: parsed.merchant ? String(parsed.merchant) : null,
      receipt_date: parsed.receipt_date ? String(parsed.receipt_date) : null,
      receipt_total: receiptTotalValid ? Math.round(receiptTotal! * 100) / 100 : null,
      line_summary: parsed.line_summary ? String(parsed.line_summary) : "",
      suggested_lines: suggestedLines,
      suggested_facility_id: suggestedFacilityId,
      amount_match: amountMatch,
      confidence,
    };

    return json({ ok: true, suggestion });
  } catch (err) {
    // Any unexpected failure is reported as a soft "no suggestion" (HTTP 200) so
    // the frontend falls back to manual coding — never a raw error to the client.
    console.warn("[analyze-receipt] unexpected error", (err as Error)?.message);
    return json({ ok: false, reason: "analysis_failed" });
  }
});
