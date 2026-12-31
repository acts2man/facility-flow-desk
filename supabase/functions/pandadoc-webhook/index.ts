/**
 * pandadoc-webhook (Supabase Edge Function) - PandaDoc calls this when a document it holds for us changes.
 *
 * PUBLIC ON PURPOSE (verify_jwt = false): PandaDoc cannot send a CRM login. It is protected by PandaDoc's own signature:
 * every call carries ?signature=<hex HMAC-SHA256 of the RAW body>, keyed with the subscription's shared key, kept in the
 * secret PANDADOC_WEBHOOK_KEY. A call without a good signature gets 403 and nothing is read or written. Only documents
 * the CRM itself sent (a row in esign_request) are touched; any other id is ignored.
 *
 * Events handled: document_state_changed (status updates) and document_completed_pdf_ready (download the signed PDF, store
 * it in the resident-documents bucket, add a resident_document / lead_document row, mark the request completed).
 * Safe to run twice: a request that already has its signed copy is not filed again.
 */
import { createClient } from "jsr:@supabase/supabase-js@2";
import { mapStatus, nextStatus, verifyWebhookSignature } from "../_shared/pandadocSend.ts";

const API = "https://api.pandadoc.com/public/v1";
const BUCKET = "resident-documents";
const ok = (b: unknown = { ok: true }) => new Response(JSON.stringify(b), { status: 200, headers: { "Content-Type": "application/json" } });
const safe = (s: string) => s.replace(/[^A-Za-z0-9._-]+/g, "_").slice(0, 80);

async function downloadSigned(key: string, id: string): Promise<Uint8Array | null> {
  for (const path of [`/documents/${id}/download-protected`, `/documents/${id}/download`]) {
    const r = await fetch(`${API}${path}`, { headers: { Authorization: `API-Key ${key}` } });
    if (r.ok) return new Uint8Array(await r.arrayBuffer());
    console.warn(`[pandadoc-webhook] ${path} -> ${r.status}`);
  }
  return null;
}

Deno.serve(async (req) => {
  if (req.method !== "POST") return new Response("method not allowed", { status: 405 });
  const raw = await req.text();
  const sharedKey = Deno.env.get("PANDADOC_WEBHOOK_KEY") || "";
  const good = await verifyWebhookSignature(sharedKey, raw, new URL(req.url).searchParams.get("signature"));
  if (!good) return new Response("forbidden", { status: 403 });

  let events: any[] = [];
  try { const j = JSON.parse(raw); events = Array.isArray(j) ? j : [j]; } catch { return ok({ ignored: "not json" }); }
  const url = Deno.env.get("SUPABASE_URL")!;
  const supa = createClient(url, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const key = Deno.env.get("PANDADOC_API_KEY") || "";

  for (const ev of events) {
    try {
      const id = String(ev?.data?.id || "");
      if (!id) continue;
      const { data: reqRow } = await supa.from("esign_request").select("*").eq("provider_document_id", id).maybeSingle();
      if (!reqRow) continue; // not ours
      const name = String(ev?.event || "");
      const now = new Date().toISOString();

      if (name === "document_state_changed") {
        const incoming = mapStatus(ev?.data?.status);
        const next = nextStatus(reqRow.status, incoming);
        await supa.from("esign_request").update({
          status: next, last_event_at: now,
          ...(next === "completed" && !reqRow.completed_at ? { completed_at: now } : {}),
        }).eq("id", reqRow.id);
      }

      if (name === "document_completed_pdf_ready" || (name === "document_state_changed" && ev?.data?.status === "document.completed")) {
        if (reqRow.signed_document_id || !key) continue;
        const pdf = await downloadSigned(key, id);
        if (!pdf) { await supa.from("esign_request").update({ error: "Signed copy could not be downloaded yet." }).eq("id", reqRow.id); continue; }
        const owner = reqRow.resident_id || reqRow.lead_id;
        const path = `${owner}/esign-signed-${Date.now()}-${safe(reqRow.document_name)}.pdf`;
        const up = await supa.storage.from(BUCKET).upload(path, pdf, { contentType: "application/pdf", upsert: false });
        if (up.error) { await supa.from("esign_request").update({ error: `Could not store the signed copy: ${up.error.message}` }).eq("id", reqRow.id); continue; }
        const fileUrl = supa.storage.from(BUCKET).getPublicUrl(path).data.publicUrl;
        const table = reqRow.source_kind === "resident" ? "resident_document" : "lead_document";
        const { data: src } = await supa.from(table).select("document_type").eq("id", reqRow.source_document_id).maybeSingle();
        const docRow: Record<string, unknown> = {
          document_type: src?.document_type || "other",
          document_name: `Signed - ${reqRow.document_name}`,
          file_url: fileUrl,
          uploaded_at: now,
          ...(reqRow.resident_id ? { resident_id: reqRow.resident_id } : { lead_id: reqRow.lead_id, storage_path: path }),
        };
        const ins = await supa.from(table).insert(docRow).select("id").single();
        if (ins.error) { await supa.from("esign_request").update({ error: `Could not record the signed copy: ${ins.error.message}` }).eq("id", reqRow.id); continue; }
        await supa.from("esign_request").update({
          status: "completed", completed_at: reqRow.completed_at || now, last_event_at: now,
          signed_document_id: ins.data.id, signed_file_url: fileUrl, error: null,
        }).eq("id", reqRow.id);
      }
    } catch (e) {
      console.error("[pandadoc-webhook] event failed", (e as Error)?.message);
    }
  }
  return ok();
});
