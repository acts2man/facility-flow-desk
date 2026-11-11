import { createClient } from "npm:@supabase/supabase-js@2";
import {
  buildOutboundAttachmentRows,
  parseStorageUrl,
  type StoredObjectInfo,
} from "../_shared/outboundAttachments.ts";

// ─────────────────────────────────────────────────────────────────────────────
// Source of record for the live edge function `crm-send-messages`.
// Added to the repo 2026-11-11: it is the live v68 source, byte for byte,
// except for the clearly marked "outbound attachment rows" block below. Before
// this file existed the live function had no source in the repo.
//
// NOT declared in supabase/config.toml, so merging this file does NOT deploy
// it (see CLAUDE.md §11). Deploy by hand (`supabase functions deploy
// crm-send-messages --no-verify-jwt`; live verify_jwt is false and the app
// calls it without relying on a gateway JWT check).
// ─────────────────────────────────────────────────────────────────────────────

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });

  const json = (body: unknown) =>
    new Response(JSON.stringify(body), { status: 200, headers: { ...cors, "Content-Type": "application/json" } });

  try {
    const p = await req.json();

    const RESEND_KEY = Deno.env.get("RESEND_API_KEY");
    const SANDBOX_ENV = (Deno.env.get("SANDBOX_MODE") ?? "true").toLowerCase() === "true";
    const REDIRECT = Deno.env.get("SANDBOX_REDIRECT_EMAIL") ?? "";

    // ── Per-message sandbox opt-out ────────────────────────────────────────
    // Internal, staff-only notifications (task alerts, task reminders) must
    // deliver to the real recipient even while the BILLING sandbox is armed.
    // Sandbox exists to stop external PAYERS receiving test invoices; it was
    // never meant to intercept internal CRM mail.
    //
    // Callers opt out explicitly with bypass_sandbox: true. Default is
    // UNCHANGED (sandbox still applies), so every invoice / MasterCare /
    // payer-facing sender keeps its current behavior with no code change.
    const BYPASS = p.bypass_sandbox === true;
    const SANDBOX = SANDBOX_ENV && !BYPASS;

    console.log("COMPOSE payload:", JSON.stringify({
      type: p.type,
      attachment_urls: p.attachment_urls,
      sandbox_env: SANDBOX_ENV,
      bypass_sandbox: BYPASS,
      sandbox_applied: SANDBOX,
    }));

    const supabase = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!
    );

    if (p.type === "sms") return json({ error: "sms_not_enabled" });

    const realTo = p.to_email ?? "";
    const split = (s?: string) =>
      s ? String(s).split(/[,;]/).map((x) => x.trim()).filter(Boolean) : undefined;

    if (SANDBOX && !REDIRECT) {
      return json({ error: "sandbox_on_but_no_redirect_email_configured" });
    }

    const to = SANDBOX ? [REDIRECT] : split(realTo);
    const cc = SANDBOX ? undefined : split(p.cc);
    const bcc = SANDBOX ? undefined : split(p.bcc);
    const subject = (SANDBOX ? `[SANDBOX→${realTo}] ` : "") + (p.subject ?? "(no subject)");

    // attachments: public Storage URLs; Resend fetches each one
    const attachmentUrls = Array.isArray(p.attachment_urls) ? p.attachment_urls.filter(Boolean) : [];

    const body: Record<string, unknown> = {
      from: p.from_display_name ? `${p.from_display_name} <${p.from_email}>` : p.from_email,
      to,
      subject,
      html: p.body_html ?? (p.text ? `<p>${p.text}</p>` : ""),
      text: p.text ?? undefined,
    };
    if (p.reply_to_email) body.reply_to = p.reply_to_email;
    if (cc?.length) body.cc = cc;
    if (bcc?.length) body.bcc = bcc;
    if (attachmentUrls.length) {
      body.attachments = attachmentUrls.map((u: string) => ({
        path: u,
        filename: decodeURIComponent(
          (String(u).split("/").pop()?.split("?")[0] || "attachment").replace(/^\d+-/, "")
        ),
      }));
    }

    const r = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${RESEND_KEY}`, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const sent = await r.json();
    if (!r.ok) return json({ error: "resend_failed", detail: sent });

    const threadId = p.thread_id ?? p.conversation_id ?? null;
    if (threadId) {
      // (v68 did not read the inserted row back; `.select("id").single()` is
      // the only change to this statement, to learn the new message's id.)
      const { data: msgRow } = await supabase.from("communication_message").insert({
        thread_id: threadId,
        channel: "email",
        direction: "outbound",
        from_email: p.from_email ?? null,
        from_name: p.from_display_name ?? null,
        to_email: realTo,
        cc_email: p.cc ?? null,
        bcc_email: p.bcc ?? null,
        subject: p.subject ?? null,
        body_text: p.text ?? null,
        body_html: p.body_html ?? null,
        resend_email_id: sent.id ?? null,
        attachment_count: attachmentUrls.length,
      }).select("id").single();

      // ── outbound attachment rows (added 2026-11-11) ─────────────────────
      // One communication_attachment row per attachment URL, written after the
      // message row exists. The email is already sent, so this can never fail
      // the request: any error is logged and swallowed. Existing rows are
      // never touched. No message row (insert failed) => no attachment rows.
      if (msgRow?.id && attachmentUrls.length) {
        try {
          // Best-effort size / content type from Storage for our own URLs.
          const info: Record<string, StoredObjectInfo> = {};
          for (const u of attachmentUrls as string[]) {
            try {
              const parsed = parseStorageUrl(u);
              if (!parsed) continue;
              const slash = parsed.path.lastIndexOf("/");
              const folder = slash >= 0 ? parsed.path.slice(0, slash) : "";
              const name = slash >= 0 ? parsed.path.slice(slash + 1) : parsed.path;
              const { data: listed } = await supabase.storage
                .from(parsed.bucket).list(folder, { search: name, limit: 100 });
              const hit = (listed ?? []).find((o: any) => o.name === name);
              if (hit) {
                info[u] = {
                  size: hit.metadata?.size ?? null,
                  content_type: hit.metadata?.mimetype ?? null,
                };
              }
            } catch (_) { /* size / type stay null */ }
          }
          const rows = buildOutboundAttachmentRows(String(msgRow.id), attachmentUrls, info);
          if (rows.length) {
            const { error: attErr } = await supabase.from("communication_attachment").insert(rows);
            if (attErr) console.error("outbound attachment rows insert failed:", attErr.message);
          }
        } catch (e) {
          console.error("outbound attachment rows failed:", String(e));
        }
      }

      const { data: t } = await supabase
        .from("communication_thread").select("message_count").eq("id", threadId).single();
      await supabase.from("communication_thread")
        .update({ message_count: (t?.message_count ?? 0) + 1, last_message_at: new Date().toISOString() })
        .eq("id", threadId);
    }

    return json({ ok: true, resend_id: sent.id, sandbox: SANDBOX, bypass_sandbox: BYPASS, attachments: attachmentUrls.length });
  } catch (e) {
    return json({ error: "exception", detail: String(e) });
  }
});
