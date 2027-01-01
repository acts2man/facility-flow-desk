// read-med-list (Supabase Edge Function) — reads an uploaded medication list with AI and PROPOSES MAR changes.
//
// Called from a resident's MAR tab right after a person with MAR-edit rights uploads a photo / PDF of the list. The AI only
// EXTRACTS the rows; this function compares them with the resident's active MAR in code (_shared/medListRead.ts) and saves
// proposed ADD / CHANGE / STOP lines for a person to approve one by one. It never writes public.medication.
//
// ACCESS: verify_jwt is ON (supabase/config.toml). Who may ask, which file, and the cost limits (20/hour per login, 15/day per
// resident, 200/day overall) are decided in SQL by med_list_read_start(), called AS THE CALLER (their own token). No start,
// no model call. The file is then downloaded with the service role and the answer saved through med_list_read_finish()
// (service_role only), which re-checks every matched medication belongs to this resident and is active.
// Health information: no resident name is sent to the model; nothing here logs a medication, a name or a file's text.

import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.0";
import {
  MAX_LIST_BYTES, MED_LIST_BUCKET, READ_INSTRUCTIONS, compareToMar, mediaTypeFor, parseMedListRead, validListPath,
} from "../_shared/medListRead.ts";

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
  const residentId = String(body?.resident_id ?? "");
  const filePath = String(body?.file_path ?? "");
  const fileName = typeof body?.file_name === "string" ? body.file_name.slice(0, 200) : null;
  const scope = body?.list_scope === "changes_only" ? "changes_only" : "complete";
  if (!validListPath(residentId, filePath)) return json({ ok: false, reason: "bad_request" }, 400);

  // 1. Start AS THE CALLER: every rule is in SQL and reads auth.uid().
  const asCaller = createClient(url, anonKey, {
    global: { headers: { Authorization: authHeader } },
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const start = await asCaller.rpc("med_list_read_start", {
    p_resident_id: residentId, p_file_path: filePath, p_file_name: fileName, p_scope: scope,
  });
  if (start.error) {
    const code = (start.error as { code?: string }).code;
    if (code === "42501") return json({ ok: false, reason: "not_allowed" }, 403);
    return json({ ok: false, reason: "refused", message: start.error.message }, 400);
  }
  const started = start.data as { ok?: boolean; reason?: string; import_id?: string } | null;
  if (started?.reason === "switched_off") return json({ ok: false, reason: "switched_off" }, 403);
  if (!started?.ok || !started.import_id) {
    return json({ ok: false, reason: started?.reason === "rate_limited" ? "rate_limited" : "unavailable" },
      started?.reason === "rate_limited" ? 429 : 503);
  }
  const importId = started.import_id;

  const svc = createClient(url, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });
  const fail = async (reason: string) => {
    await svc.rpc("med_list_read_finish", { p_import_id: importId, p_ok: false, p_failure_reason: reason });
    return json({ ok: false, reason, import_id: importId });
  };

  try {
    const { data: blob, error: dErr } = await svc.storage.from(MED_LIST_BUCKET).download(filePath);
    if (dErr || !blob) return await fail("download_failed");
    const mediaType = mediaTypeFor(filePath, blob.type);
    if (!mediaType) return await fail("unsupported_file");
    const buf = new Uint8Array(await blob.arrayBuffer());
    if (buf.byteLength > MAX_LIST_BYTES) return await fail("file_too_large");

    const apiKey = Deno.env.get("ANTHROPIC_API_KEY");
    if (!apiKey) return await fail("not_configured");
    const model = Deno.env.get("MED_LIST_MODEL") || "claude-sonnet-4-6";
    const data64 = bytesToBase64(buf);
    const fileBlock = mediaType === "application/pdf"
      ? { type: "document", source: { type: "base64", media_type: mediaType, data: data64 } }
      : { type: "image", source: { type: "base64", media_type: mediaType, data: data64 } };

    const resp = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: { "x-api-key": apiKey, "anthropic-version": "2023-06-01", "content-type": "application/json" },
      body: JSON.stringify({
        model,
        max_tokens: 8000,
        messages: [{ role: "user", content: [fileBlock, { type: "text", text: READ_INSTRUCTIONS }] }],
      }),
    });
    if (!resp.ok) {
      console.warn("[read-med-list] model non-2xx", resp.status);
      return await fail("model_error");
    }
    const data = await resp.json();
    if (data?.stop_reason === "max_tokens") return await fail("list_too_long");
    const text = (Array.isArray(data?.content) ? data.content : [])
      .filter((b: { type?: string }) => b?.type === "text")
      .map((b: { text?: string }) => b.text || "")
      .join("");
    const read = parseMedListRead(text);
    if (!read) return await fail("unreadable_answer");
    if (!read.isList || read.lines.length === 0) return await fail("not_a_medication_list");

    // 2. Compare with the MAR as it is right now (service role read; only this resident's medications).
    const { data: mar, error: mErr } = await svc.from("medication")
      .select("id, medication_name, dosage, frequency, route, prescribing_physician, status")
      .eq("resident_id", residentId).limit(500);
    if (mErr) return await fail("mar_read_failed");
    const lines = compareToMar(read, mar ?? [], scope);

    const fin = await svc.rpc("med_list_read_finish", {
      p_import_id: importId, p_ok: true, p_summary: read.summary, p_list_date: read.listDate, p_lines: lines,
    });
    if (fin.error || !(fin.data as { ok?: boolean })?.ok) return await fail("save_failed");
    return json({ ok: true, import_id: importId, line_count: lines.length });
  } catch (err) {
    console.warn("[read-med-list] unexpected", (err as Error)?.message);
    return await fail("unexpected");
  }
});
