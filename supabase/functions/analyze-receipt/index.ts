// analyze-receipt (Supabase Edge Function) — AI receipt reading + GL coding suggestions.
// v3: fold tax/CRV/deposits/fees into the associated item category (not a separate
// tax/government line). Itemize by PRODUCT category. Always code the receipt; never
// suppress on mismatch/low-confidence. Public token flow; verify_jwt=false.
//
// ACCESS RULES (sec-C, 2026-12-12; docs/security/SEC_C_ANALYZE_RECEIPT.md). This file is the live v67 source with exactly
// three additions, each marked "sec-C":
//   1. The caller must be a signed-in, ACTIVE CRM login (checked before the body is read).
//   2. receipt_path must be a file in THIS request's own folder: receipts/<receipt_pending.id>/<file>.
//   3. Each model call first claims budget via public.receipt_analysis_claim (per login / per request / global); without a
//      claim the function does NOT call the model.
// verify_jwt is unchanged (OFF): the browser's invoke() sends the user's session token, which this function checks itself.

import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.0";
// sec-C
import {
  ANALYSIS_LIMITS, authorizeAnalysisCaller, boundReceiptPath, interpretClaim,
} from "../_shared/receiptAnalysisAccess.ts";

const RECEIPT_BUCKET = "billing-documents";
const OPEN_STATUSES = new Set(["pending", "submitted"]);
const MAX_BYTES = 8 * 1024 * 1024;
const SUPPORTED_MEDIA = new Set(["image/jpeg", "image/png", "image/webp", "application/pdf"]);

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

const json = (b, status = 200) =>
  new Response(JSON.stringify(b), { status, headers: { ...CORS, "Content-Type": "application/json" } });

function mediaFromPath(path) {
  const ext = (path.split("?")[0].split(".").pop() || "").toLowerCase();
  if (ext === "jpg" || ext === "jpeg") return "image/jpeg";
  if (ext === "png") return "image/png";
  if (ext === "webp") return "image/webp";
  if (ext === "pdf") return "application/pdf";
  return null;
}

function normalizeObjectPath(raw) {
  let p = String(raw || "").trim();
  const marker = `/${RECEIPT_BUCKET}/`;
  const idx = p.indexOf(marker);
  if (idx !== -1) p = p.slice(idx + marker.length);
  if (p.startsWith(`${RECEIPT_BUCKET}/`)) p = p.slice(RECEIPT_BUCKET.length + 1);
  return p.replace(/^\/+/, "");
}

function bytesToBase64(bytes) {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function base64ByteLength(b64) {
  const clean = b64.replace(/=+$/, "");
  return Math.floor((clean.length * 3) / 4);
}

const cents = (n) => Math.round(n * 100);

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });

  try {
    const supa = createClient(
      Deno.env.get("SUPABASE_URL"),
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY"),
    );

    // sec-C 1: who is asking? A signed-in, active CRM login; anything else gets the same answer as a bad token.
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

    const body = await req.json().catch(() => ({}));
    const submission_token = String(body.submission_token ?? "").trim();
    const receipt_path = body.receipt_path ? String(body.receipt_path) : "";
    const receipt_base64 = body.receipt_base64 ? String(body.receipt_base64) : "";
    const client_media_type = body.media_type ? String(body.media_type) : "";

    if (!submission_token) return json({ ok: false, reason: "invalid_token" }, 401);
    if (!receipt_path && !receipt_base64) {
      return json({ ok: false, reason: "analysis_failed" });
    }

    const { data: pending, error: pErr } = await supa
      .from("receipt_pending")
      .select("*")
      .eq("submission_token", submission_token)
      .maybeSingle();
    if (pErr) throw pErr;
    if (!pending || !OPEN_STATUSES.has(String(pending.status))) {
      return json({ ok: false, reason: "invalid_token" }, 401);
    }

    const chargeAmount = Math.abs(Number(pending.amount) || 0);
    const chargeMerchant = String(pending.vendor_name ?? "").trim();
    const chargeDate = pending.transaction_date ? String(pending.transaction_date) : "";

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
      // sec-C 2: only this request's own uploads (receipts/<pending.id>/<file>); anything else is refused before a download.
      const objectPath = boundReceiptPath(normalizeObjectPath(receipt_path), String(pending.id));
      if (!objectPath) return json({ ok: false, reason: "analysis_failed" });

      const { data: blob, error: dErr } = await supa.storage.from(RECEIPT_BUCKET).download(objectPath);
      if (dErr || !blob) return json({ ok: false, reason: "analysis_failed" });

      const blobType = blob.type || "";
      mediaType = SUPPORTED_MEDIA.has(blobType) ? blobType : (mediaFromPath(objectPath) || "");
      if (!SUPPORTED_MEDIA.has(mediaType)) return json({ ok: false, reason: "analysis_failed" });

      const buf = new Uint8Array(await blob.arrayBuffer());
      if (buf.byteLength > MAX_BYTES) return json({ ok: false, reason: "file_too_large" }, 413);
      fileBase64 = bytesToBase64(buf);
    }

    const { data: glRows, error: glErr } = await supa
      .from("expense_category")
      .select("*")
      .eq("active", true);
    if (glErr) throw glErr;

    const glCodes = (glRows ?? [])
      .map((r) => ({
        code: String(r.code ?? "").trim(),
        name: String(r.name ?? "").trim(),
        description: r.description ? String(r.description).trim() : "",
      }))
      .filter((g) => g.code);
    const glCodeSet = new Set(glCodes.map((g) => g.code));
    const glNameByCode = new Map(glCodes.map((g) => [g.code, g.name]));

    const { data: facRows, error: fErr } = await supa.from("facility").select("*");
    if (fErr) throw fErr;
    const facilities = (facRows ?? [])
      .filter((f) => f.is_active !== false)
      .map((f) => ({
        id: String(f.id),
        name: String(f.name ?? "").replace(/^#\d+\s*/, "").trim(),
        address: String(f.address ?? "").trim(),
        city: String(f.city ?? "").trim(),
      }));
    const facilityIdSet = new Set(facilities.map((f) => f.id));

    const anthropicKey = Deno.env.get("ANTHROPIC_API_KEY");
    if (!anthropicKey) return json({ ok: false, reason: "analysis_failed" });

    // sec-C 3: claim budget BEFORE the paid call. Fails closed (no claim, no model call).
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
      `You are an expense-coding assistant for a senior-care operator. Your job is to CODE a receipt into the correct GL expense categories — splitting into multiple lines by the KIND of item when the receipt mixes categories. The operator wants to hit confirm, not code it themselves, so DO the coding.\n\n` +
      `BANK-FEED CHARGE CONTEXT (for reference only — do NOT force the coding to equal this):\n` +
      `  • Amount charged to card: $${chargeAmount.toFixed(2)}\n` +
      `  • Merchant (from bank feed): ${chargeMerchant || "(unknown)"}\n` +
      `  • Transaction date: ${chargeDate || "(unknown)"}\n\n` +
      `AVAILABLE GL CODES (you MUST choose gl_code values ONLY from this exact list — never invent a code):\n${glList || "(none)"}\n\n` +
      `FACILITIES (id | name | address):\n${facilityList || "(none)"}\n\n` +
      `RESPOND WITH ONLY a JSON object (no markdown fences, no preamble, no trailing text) in exactly this shape:\n` +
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
      `CODING RULES:\n` +
      `- ALWAYS produce suggested_lines by categorizing the items ON THE RECEIPT. Never return empty lines just because the total doesn't match the charge.\n` +
      `- SPLIT into multiple lines only for genuinely different KINDS of goods. Example mixed store run: food → Food & Groceries; a smoke detector → Maintenance & Repairs; batteries → Resident Supplies (or Small Equipment); cleaning spray → Cleaning & Janitorial. Group like items; each category gets its summed amount.\n` +
      `- TAX, CRV (California Redemption Value), bottle deposits, bag fees, and similar add-on charges are NOT their own category. They are part of the cost of the items they attach to. FOLD them into the associated product line — do NOT create a separate line for them, and NEVER code them to a tax/government/licensing code. On an all-grocery receipt, sales tax and CRV simply go into Food & Groceries. On a mixed receipt, fold each fee into the item line it belongs to (or, if unclear, into the largest related line). The result: your line categories reflect KINDS OF PRODUCTS, never "tax" or "fees".\n` +
      `- If the whole receipt is one kind of item, return a SINGLE line for the full receipt total (tax/CRV included).\n` +
      `- suggested_lines amounts MUST sum to the RECEIPT total (receipt_total), tax and fees included — NOT the charge amount.\n` +
      `- Use ONLY expense categories appropriate to a PURCHASE (the 100-560 range). NEVER use revenue codes (600-670), intercompany/owner codes (900-970), or tax/government/licensing codes for ordinary store purchases.\n` +
      `- gl_code MUST come from the provided list; set gl_name to that code's exact name.\n` +
      `- rationale: name the specific items in that line (e.g. "Groceries + CRV/tax", "Smoke detector").\n` +
      `- line_summary: 1-2 sentence plain description of the whole receipt.\n` +
      `- suggested_facility_id: set ONLY if the receipt shows a delivery/ship-to address matching a facility above; else null.\n` +
      `- amount_match: "exact" if receipt_total within $0.01 of charge, "mismatch" if different, "unknown" if no total. INFORMATIONAL ONLY — must not change whether you produce coding lines.\n` +
      `- confidence: about coding legibility, NOT whether totals match. A readable receipt that doesn't match the charge is still HIGH confidence.\n` +
      `- Only return empty suggested_lines if the image is genuinely unreadable or not a receipt (then confidence "low").`;

    const anthropicBody = {
      model: "claude-sonnet-4-6",
      max_tokens: 2000,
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
        console.warn("[analyze-receipt] anthropic non-2xx", resp.status);
        return json({ ok: false, reason: "analysis_failed" });
      }
      const data = await resp.json();
      rawText = (Array.isArray(data?.content) ? data.content : [])
        .filter((b) => b?.type === "text")
        .map((b) => b.text)
        .join("")
        .trim();
    } catch (err) {
      console.warn("[analyze-receipt] anthropic call failed", err?.message);
      return json({ ok: false, reason: "analysis_failed" });
    }

    let parsed;
    try {
      let cleaned = rawText.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "").trim();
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

    const receiptTotal =
      parsed.receipt_total === null || parsed.receipt_total === undefined
        ? null
        : Number(parsed.receipt_total);
    const receiptTotalValid = receiptTotal !== null && Number.isFinite(receiptTotal);

    const rawLines = Array.isArray(parsed.suggested_lines) ? parsed.suggested_lines : [];
    let suggestedLines = rawLines
      .map((l) => ({
        gl_code: String(l?.gl_code ?? "").trim(),
        amount: Number(l?.amount),
        rationale: String(l?.rationale ?? "").trim(),
      }))
      .filter((l) => glCodeSet.has(l.gl_code) && Number.isFinite(l.amount))
      .map((l) => ({
        gl_code: l.gl_code,
        gl_name: glNameByCode.get(l.gl_code) || "",
        amount: Math.round(l.amount * 100) / 100,
        rationale: l.rationale,
      }));

    const suggestedFacilityId =
      parsed.suggested_facility_id && facilityIdSet.has(String(parsed.suggested_facility_id))
        ? String(parsed.suggested_facility_id)
        : null;

    let amountMatch;
    if (!receiptTotalValid) amountMatch = "unknown";
    else if (Math.abs(cents(receiptTotal) - cents(chargeAmount)) <= 1) amountMatch = "exact";
    else amountMatch = "mismatch";

    let confidence =
      parsed.confidence === "high" || parsed.confidence === "medium" || parsed.confidence === "low"
        ? parsed.confidence
        : "low";
    if (suggestedLines.length === 0) confidence = "low";

    const suggestion = {
      merchant: parsed.merchant ? String(parsed.merchant) : null,
      receipt_date: parsed.receipt_date ? String(parsed.receipt_date) : null,
      receipt_total: receiptTotalValid ? Math.round(receiptTotal * 100) / 100 : null,
      line_summary: parsed.line_summary ? String(parsed.line_summary) : "",
      suggested_lines: suggestedLines,
      suggested_facility_id: suggestedFacilityId,
      amount_match: amountMatch,
      confidence,
    };

    return json({ ok: true, suggestion });
  } catch (err) {
    console.warn("[analyze-receipt] unexpected error", err?.message);
    return json({ ok: false, reason: "analysis_failed" });
  }
});
