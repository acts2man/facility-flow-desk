// read-visit-report (Supabase Edge Function) — reads a scanned licensing / ombudsman visit report with AI.
//
// Called by the care-home Visits tab ("Fill from a scanned report") after the file is uploaded to
// <home>/licensing_visit/ in the private facility-documents bucket. Returns the visit date, who visited, the inspector and
// each citation it can see, to FILL the form. Nothing is saved: the person checks the form and presses Save.
//
// ACCESS: verify_jwt is ON (supabase/config.toml). Who may ask, which file, and the cost limits are all decided in SQL by
// facility_visit_report_read_start(), called AS THE CALLER (their own token): can_use_facility_visits(home), the file is
// directly in that home's visit folder, it exists and the caller uploaded it, 20/hour per login, 200/day overall.
// No start, no model call. The file is then downloaded with the service role; the read row records only ok / failed.
// Nothing here writes a visit, citation, task, document or alert, and no report text is stored.

import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.0";
import {
  MAX_REPORT_BYTES, READ_INSTRUCTIONS, VISIT_REPORT_BUCKET, mediaTypeFor, parseVisitReportRead, validReportPath,
} from "../_shared/visitReportRead.ts";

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
  const facilityId = String(body?.facility_id ?? "");
  const filePath = String(body?.file_path ?? "");
  if (!validReportPath(facilityId, filePath)) return json({ ok: false, reason: "bad_request" }, 400);

  // 1. Start the read AS THE CALLER: every rule is in SQL and reads auth.uid().
  const asCaller = createClient(url, anonKey, {
    global: { headers: { Authorization: authHeader } },
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const start = await asCaller.rpc("facility_visit_report_read_start", { p_facility: facilityId, p_path: filePath });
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
  const finish = (ok: boolean, reason?: string) =>
    svc.rpc("facility_visit_report_read_finish", { p_read_id: readId, p_ok: ok, p_failure_reason: reason ?? null });
  const fail = async (reason: string) => {
    await finish(false, reason);
    return json({ ok: false, reason });
  };

  try {
    const { data: blob, error: dErr } = await svc.storage.from(VISIT_REPORT_BUCKET).download(filePath);
    if (dErr || !blob) return await fail("download_failed");
    const mediaType = mediaTypeFor(filePath, blob.type);
    if (!mediaType) return await fail("unsupported_file");
    const buf = new Uint8Array(await blob.arrayBuffer());
    if (buf.byteLength > MAX_REPORT_BYTES) return await fail("file_too_large");

    const apiKey = Deno.env.get("ANTHROPIC_API_KEY");
    if (!apiKey) return await fail("not_configured");
    const model = Deno.env.get("VISIT_REPORT_MODEL") || "claude-sonnet-4-6";
    const data64 = bytesToBase64(buf);
    const fileBlock = mediaType === "application/pdf"
      ? { type: "document", source: { type: "base64", media_type: mediaType, data: data64 } }
      : { type: "image", source: { type: "base64", media_type: mediaType, data: data64 } };

    const resp = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: { "x-api-key": apiKey, "anthropic-version": "2023-06-01", "content-type": "application/json" },
      body: JSON.stringify({
        model,
        max_tokens: 6000,
        messages: [{ role: "user", content: [fileBlock, { type: "text", text: READ_INSTRUCTIONS }] }],
      }),
    });
    if (!resp.ok) {
      console.warn("[read-visit-report] model non-2xx", resp.status);
      return await fail("model_error");
    }
    const data = await resp.json();
    if (data?.stop_reason === "max_tokens") return await fail("report_too_long");
    const text = (Array.isArray(data?.content) ? data.content : [])
      .filter((b: { type?: string }) => b?.type === "text")
      .map((b: { text?: string }) => b.text || "")
      .join("");
    const read = parseVisitReportRead(text);
    if (!read) return await fail("unreadable_answer");
    if (!read.isReport) return await fail("not_a_visit_report");

    await finish(true);
    return json({ ok: true, read });
  } catch (err) {
    console.warn("[read-visit-report] unexpected", (err as Error)?.message);
    return await fail("unexpected");
  }
});
