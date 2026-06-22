/**
 * submit-wrap-packet (Supabase Edge Function)
 *
 * Assembles a MasterCare resident's "wrap packet" (a set of uploaded documents)
 * and emails it to MasterCare via Resend. Invoked from the React app through the
 * strangler dispatcher in src/api/base44Client.js:
 *
 *   base44.functions.invoke("submitWrapPacket", { resident_id, recipient_override })
 *     -> FUNCTION_ROUTES.submitWrapPacket = { edge: "submit-wrap-packet" }
 *     -> supabase.functions.invoke("submit-wrap-packet", { body: { resident_id, recipient_override } })
 *
 * Two call sites pass that exact payload:
 *   - src/components/billing/WrapPacketSection.jsx (resident-detail Billing tab)
 *   - src/components/activation/ActivationSteps.jsx  (Step6Summary, wizard finalize)
 *
 * WHY AN EDGE FUNCTION (not an RPC): sending mail with file attachments requires
 * outbound network egress (fetch the files from Storage, POST to Resend). A
 * Postgres RPC cannot do that — the same reason crm-send-messages and
 * send-mc-notification are edge functions. The previous wiring pointed
 * submitWrapPacket at a `submit_wrap_packet` RPC, which is why the send errored.
 *
 * CONTRACT (read by both call sites' handlers):
 *   Request  body : { resident_id: uuid, recipient_override?: string }
 *   Response body : { success: boolean, attachments_count?: number,
 *                     sent_to?: string, error?: string }
 *
 * Every response is HTTP 200 with a `success` flag (business failures included),
 * so `supabase.functions.invoke` does NOT raise a generic FunctionsHttpError and
 * the specific `error` string reaches the operator's toast. (The original bug was
 * an opaque failure; surfacing a clear message is deliberate here.)
 *
 * Documents enumerated for the resident (see src/lib/wrapPacket.js — keep
 * STANDARD_TYPES in sync): the 5 required wrap-packet types, most-recent row per
 * type, plus every `wrap_packet_other` supplement.
 *
 * Auth/secrets (Supabase Edge env):
 *   SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY — auto-injected; service role is used
 *     for all DB + Storage access (read documents, download files, stamp resident,
 *     write the alert).
 *   RESEND_API_KEY — the Resend send key (same key the other senders use).
 *   WRAP_PACKET_FROM_EMAIL (optional) — overrides the From header; the domain must
 *     be a Resend-verified sending domain (sacseniorcarecrm.com already is).
 *   WRAP_PACKET_REPLY_TO (optional) — overrides the Reply-To.
 */

import { createClient } from "jsr:@supabase/supabase-js@2";
import { encodeBase64 } from "jsr:@std/encoding@1.0.5/base64";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

// The 5 required wrap-packet document types. SYNCED with WRAP_PACKET_DOCS in
// src/lib/wrapPacket.js (Deno cannot import from src/). If that list changes,
// update this one in the same commit.
const STANDARD_TYPES = [
  "lic_602",
  "rate_justification",
  "poi_charity_letter",
  "mc_scorecard",
  "discharge_paperwork",
];
const OTHER_TYPE = "wrap_packet_other";

// Billing always gets a copy, mirroring the MasterCare move-in notification.
const BCC = "Billing@sacseniorcarecrm.com";
const DEFAULT_FROM = "Sacramento Senior Care Billing <billing@sacseniorcarecrm.com>";
const DEFAULT_REPLY_TO = "billing@inbox.sacseniorcarecrm.com";

// Always answer 200 + JSON so the caller reads { success, error } instead of a
// generic non-2xx FunctionsHttpError.
function json(body: Record<string, unknown>) {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { ...CORS, "Content-Type": "application/json" },
  });
}

// Newest row wins for a given standard type.
function newer(a: Record<string, unknown>, b: Record<string, unknown>) {
  const ta = String(a.uploaded_at ?? a.created_at ?? "");
  const tb = String(b.uploaded_at ?? b.created_at ?? "");
  return ta >= tb ? a : b;
}

// A safe, human attachment filename derived from the stored document_name.
function attachmentName(doc: Record<string, unknown>): string {
  const raw = String(doc.document_name || doc.document_type || "document").trim();
  const cleaned = raw.replace(/[\\/:*?"<>|]+/g, "_").replace(/\s+/g, " ").slice(0, 180);
  return cleaned || "document";
}

// Fetch a document's bytes. Prefers a service-role Storage download (works for
// public AND private buckets); falls back to a direct fetch of the public URL.
async function fetchDocumentBytes(
  supabase: ReturnType<typeof createClient>,
  fileUrl: string,
): Promise<Uint8Array | null> {
  try {
    const marker = "/storage/v1/object/";
    const at = fileUrl.indexOf(marker);
    if (at !== -1) {
      let rest = fileUrl.slice(at + marker.length).split("?")[0];
      for (const prefix of ["public/", "sign/", "authenticated/"]) {
        if (rest.startsWith(prefix)) {
          rest = rest.slice(prefix.length);
          break;
        }
      }
      const slash = rest.indexOf("/");
      if (slash > 0) {
        const bucket = decodeURIComponent(rest.slice(0, slash));
        const path = rest
          .slice(slash + 1)
          .split("/")
          .map(decodeURIComponent)
          .join("/");
        const { data, error } = await supabase.storage.from(bucket).download(path);
        if (!error && data) return new Uint8Array(await data.arrayBuffer());
      }
    }
  } catch (_e) {
    // fall through to direct fetch
  }
  try {
    const resp = await fetch(fileUrl);
    if (resp.ok) return new Uint8Array(await resp.arrayBuffer());
  } catch (_e) {
    // ignore — handled by null return
  }
  return null;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });

  try {
    const payload = await req.json().catch(() => ({}));
    const residentId = payload?.resident_id;
    const recipientOverride = (payload?.recipient_override || "").toString().trim();

    if (!residentId) return json({ success: false, error: "resident_id is required" });

    const supabaseUrl = Deno.env.get("SUPABASE_URL");
    const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
    const resendKey = Deno.env.get("RESEND_API_KEY");
    if (!supabaseUrl || !serviceKey) {
      return json({ success: false, error: "Server misconfigured: missing Supabase service-role env." });
    }
    if (!resendKey) {
      return json({ success: false, error: "Server misconfigured: missing RESEND_API_KEY." });
    }

    const supabase = createClient(supabaseUrl, serviceKey);

    // ── Resident ──────────────────────────────────────────────────────────────
    const { data: resident, error: rErr } = await supabase
      .from("resident")
      .select("*")
      .eq("id", residentId)
      .maybeSingle();
    if (rErr) throw rErr;
    if (!resident) return json({ success: false, error: "Resident not found." });

    // ── Recipient: override else MasterCare Long-Term alias submission email ────
    let recipient = recipientOverride;
    if (!recipient) {
      const { data: aliases, error: aErr } = await supabase.from("payer_alias").select("*");
      if (aErr) throw aErr;
      const lt = (aliases || []).find((a: Record<string, unknown>) => {
        const c = String(a.canonical || "").toLowerCase();
        const al = String(a.alias || "").toLowerCase();
        return c.includes("long_term") || c.includes("long term") ||
          (al.includes("mastercare") && al.includes("long"));
      });
      recipient = String(lt?.wrap_packet_submission_email || "").trim();
    }
    if (!recipient) {
      return json({
        success: false,
        error:
          "No recipient on file. Provide a recipient, or set wrap_packet_submission_email on the MasterCare Long-Term payer alias.",
      });
    }

    // ── Enumerate the resident's wrap-packet documents ──────────────────────────
    const { data: docs, error: dErr } = await supabase
      .from("resident_document")
      .select("*")
      .eq("resident_id", residentId);
    if (dErr) throw dErr;

    const latestByType: Record<string, Record<string, unknown>> = {};
    const others: Record<string, unknown>[] = [];
    for (const d of docs || []) {
      if (!d.file_url) continue;
      if (d.document_type === OTHER_TYPE) {
        others.push(d);
      } else if (STANDARD_TYPES.includes(d.document_type)) {
        latestByType[d.document_type] = latestByType[d.document_type]
          ? newer(latestByType[d.document_type], d)
          : d;
      }
    }
    const selected = [
      ...STANDARD_TYPES.map((t) => latestByType[t]).filter(Boolean),
      ...others,
    ];
    if (selected.length === 0) {
      return json({
        success: false,
        error: "No wrap-packet documents found for this resident. Upload the required documents first.",
      });
    }

    // ── Fetch bytes + base64-encode for Resend attachments ──────────────────────
    const attachments: { filename: string; content: string }[] = [];
    for (const d of selected) {
      const bytes = await fetchDocumentBytes(supabase, String(d.file_url));
      if (!bytes) {
        return json({
          success: false,
          error: `Could not download a document (${attachmentName(d)}). Re-upload it and try again.`,
        });
      }
      attachments.push({ filename: attachmentName(d), content: encodeBase64(bytes) });
    }

    // ── Compose + send via Resend ───────────────────────────────────────────────
    const residentName =
      `${resident.first_name || ""} ${resident.last_name || ""}`.trim() || "Resident";
    const cin = resident.medi_cal_cin ? `\nMedi-Cal / CIN: ${resident.medi_cal_cin}` : "";
    const subject = `Wrap Packet — ${residentName}`;
    const text =
      `Wrap packet for ${residentName}.${cin}\n\n` +
      `${attachments.length} document(s) attached.\n\n` +
      `Please send all communications for this resident to: ${BCC}. Thank you.`;

    const from = Deno.env.get("WRAP_PACKET_FROM_EMAIL") || DEFAULT_FROM;
    const replyTo = Deno.env.get("WRAP_PACKET_REPLY_TO") || DEFAULT_REPLY_TO;

    const sendResp = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${resendKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        from,
        to: [recipient],
        bcc: [BCC],
        reply_to: replyTo,
        subject,
        text,
        attachments,
      }),
    });

    if (!sendResp.ok) {
      const detail = await sendResp.text().catch(() => "");
      console.error(`[submit-wrap-packet] Resend failed ${sendResp.status}: ${detail}`);
      return json({
        success: false,
        error: `Email provider rejected the send (HTTP ${sendResp.status}).` +
          (detail ? ` ${detail.slice(0, 300)}` : ""),
      });
    }

    // ── Best-effort: stamp the resident + log an info alert ──────────────────────
    // The email is the canonical action; a stamp/alert failure must NOT report the
    // send as failed (that would tempt a duplicate re-send).
    const now = new Date().toISOString();
    try {
      await supabase
        .from("resident")
        .update({
          wrap_packet_submitted: true,
          wrap_packet_submitted_at: now,
          wrap_packet_submitted_by: "submitWrapPacket",
        })
        .eq("id", residentId);
    } catch (stampErr) {
      console.warn(`[submit-wrap-packet] resident stamp failed (non-blocking): ${stampErr}`);
    }

    try {
      // Info-level, auto-resolved confirmation (resolved_at set immediately so it
      // never clutters open-alert dashboards). Mirrors the SystemAlert shape used
      // by triggerCatchUpOnProfileCreate.
      await supabase.from("system_alert").insert({
        alert_domain: "billing_setup",
        alert_type: "wrap_packet_submitted",
        severity: "info",
        resident_id: residentId,
        facility_id: resident.assigned_facility_id || null,
        triggered_at: now,
        triggered_by_action: "submitWrapPacket",
        title: `Wrap packet submitted — ${residentName}`,
        description: `Wrap packet emailed to ${recipient} with ${attachments.length} document(s) attached.`,
        action_url: `/residents/${residentId}?tab=billing`,
        context_key: `wrap_packet_submitted_${residentId}`,
        resolved_at: now,
        resolved_by: "system (auto)",
      });
    } catch (alertErr) {
      console.warn(`[submit-wrap-packet] alert insert failed (non-blocking): ${alertErr}`);
    }

    return json({
      success: true,
      attachments_count: attachments.length,
      sent_to: recipient,
    });
  } catch (e) {
    console.error("[submit-wrap-packet] unhandled error:", e);
    return json({ success: false, error: (e as Error)?.message || String(e) });
  }
});
