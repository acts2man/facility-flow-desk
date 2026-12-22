// read-deposit-receipt (Supabase Edge Function) — reads a Check Deposits receipt photo with AI.
//
// Called by /check-deposits right after the depositor uploads the bank's mobile-deposit confirmation. Returns the
// account last 4, amount, date and confirmation number it can see, to PREFILL her boxes. The answer is also saved
// (check_deposit_receipt_read, service role) so the audit can compare it with what she typed.
//
// ACCESS: verify_jwt is ON (supabase/config.toml). Who may ask, which photo, and the cost limits are all decided in SQL
// by check_deposit_receipt_read_start(), called AS THE CALLER (their own token): can_use_check_deposits(), the deposit
// is waiting for a receipt, the path is <deposit id>/<uuid>.<ext> in check-deposit-receipts, the object exists and the
// caller uploaded it, and 30/hour per login, 10/day per deposit, 300/day overall. No start, no model call.
// The photo is then downloaded with the service role and the answer saved through check_deposit_receipt_read_finish().
// Nothing here writes a deposit, payment, invoice or task.

import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.0";
import {
  DEPOSIT_RECEIPT_BUCKET, MAX_RECEIPT_BYTES, READ_INSTRUCTIONS, mediaTypeFor, parseDepositRead, validReceiptPath,
} from "../_shared/depositReceiptRead.ts";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};
const json = (b: unknown, status = 200) =>
  new Response(JSON.stringify(b), { status, headers: { ...CORS, "Content-Type": "application/json" } });

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  return btoa(binary);
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ ok: false, reason: "method_not_allowed" }, 405);

  const authHeader = req.headers.get("Authorization") || "";
  if (!/^Bearer\s+\S+/.test(authHeader)) return json({ ok: false, reason: "not_signed_in" }, 401);

  const url = Deno.env.get("SUPABASE_URL")!;
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY")!;
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;

  const body = await req.json().catch(() => ({}));
  const depositId = String(body?.deposit_id ?? "");
  const receiptPath = String(body?.receipt_path ?? "");
  if (!validReceiptPath(depositId, receiptPath)) return json({ ok: false, reason: "bad_request" }, 400);

  // 1. Start the read AS THE CALLER: every rule is in SQL and reads auth.uid().
  const asCaller = createClient(url, anonKey, {
    global: { headers: { Authorization: authHeader } },
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const start = await asCaller.rpc("check_deposit_receipt_read_start", {
    p_deposit_id: depositId, p_receipt_path: receiptPath,
  });
  if (start.error) {
    const code = (start.error as { code?: string }).code;
    if (code === "42501") return json({ ok: false, reason: "not_allowed" }, 403);
    return json({ ok: false, reason: "refused", message: start.error.message }, 400);
  }
  const started = start.data as { ok?: boolean; reason?: string; read_id?: string } | null;
  if (!started?.ok || !started.read_id) {
    return json({ ok: false, reason: started?.reason === "rate_limited" ? "rate_limited" : "unavailable" },
      started?.reason === "rate_limited" ? 429 : 503);
  }
  const readId = started.read_id;

  const svc = createClient(url, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });
  const fail = async (reason: string, status = 200) => {
    await svc.rpc("check_deposit_receipt_read_finish", { p_read_id: readId, p_ok: false, p_failure_reason: reason });
    return json({ ok: false, reason }, status);
  };

  try {
    // 2. The photo (the start already proved it exists and is the caller's).
    const { data: blob, error: dErr } = await svc.storage.from(DEPOSIT_RECEIPT_BUCKET).download(receiptPath);
    if (dErr || !blob) return await fail("download_failed");
    const mediaType = mediaTypeFor(receiptPath, blob.type);
    if (!mediaType) return await fail("unsupported_file");
    const buf = new Uint8Array(await blob.arrayBuffer());
    if (buf.byteLength > MAX_RECEIPT_BYTES) return await fail("file_too_large");

    const apiKey = Deno.env.get("ANTHROPIC_API_KEY");
    if (!apiKey) return await fail("not_configured");
    const model = Deno.env.get("DEPOSIT_RECEIPT_MODEL") || "claude-sonnet-4-6";

    // 3. The model call.
    const resp = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: { "x-api-key": apiKey, "anthropic-version": "2023-06-01", "content-type": "application/json" },
      body: JSON.stringify({
        model,
        max_tokens: 400,
        messages: [{
          role: "user",
          content: [
            { type: "image", source: { type: "base64", media_type: mediaType, data: bytesToBase64(buf) } },
            { type: "text", text: READ_INSTRUCTIONS },
          ],
        }],
      }),
    });
    if (!resp.ok) {
      console.warn("[read-deposit-receipt] model non-2xx", resp.status);
      return await fail("model_error");
    }
    const data = await resp.json();
    const text = (Array.isArray(data?.content) ? data.content : [])
      .filter((b: { type?: string }) => b?.type === "text")
      .map((b: { text?: string }) => b.text || "")
      .join("");
    const read = parseDepositRead(text);
    if (!read) return await fail("unreadable_answer");

    // 4. Save it (service role), then answer.
    const fin = await svc.rpc("check_deposit_receipt_read_finish", {
      p_read_id: readId, p_ok: true, p_last4: read.last4, p_amount: read.amount, p_date: read.date,
      p_confirmation: read.confirmation, p_confidence: read.confidence,
    });
    if (fin.error) console.warn("[read-deposit-receipt] finish failed", fin.error.message);
    return json({ ok: true, read_id: readId, read });
  } catch (err) {
    console.warn("[read-deposit-receipt] unexpected", (err as Error)?.message);
    return await fail("unexpected");
  }
});
