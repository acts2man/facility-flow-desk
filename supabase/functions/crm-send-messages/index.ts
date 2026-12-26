import { createClient } from "npm:@supabase/supabase-js@2";
import { bearerToken, decideCrmSendAuth, type UserCheck } from "../_shared/crmSendAuth.ts";
import { resolveCrmSendAuthMode } from "../_shared/crmSendMode.ts";
import { decideBypass } from "../_shared/crmSendBypass.ts";
import {
  resolveSmsProvider,
  resolveSmsDestination,
  sandboxPrefixSms,
} from "../_shared/smsProvider.ts";
import {
  buildOutboundAttachmentRows,
  parseStorageUrl,
  type StoredObjectInfo,
} from "../_shared/outboundAttachments.ts";

// Source of record for the live edge function `crm-send-messages`.
// Declared in supabase/config.toml (verify_jwt = false) since 2026-12-15, so a merge to main DEPLOYS this file.
// verify_jwt must stay false: three database functions (the time-off notices) call it with the scheduler token and
// no login; the caller check is decideCrmSendAuth below.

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

    // ── Caller check (ENFORCED by default) ───────────────────────────────────────────────────────────────
    // Accepts a signed-in user with an active, non-banned profile, the service key, or the scheduler token; refuses the
    // anon key and everything else. The code default is now "enforce": an unset, empty or misspelled CRM_SEND_AUTH_MODE
    // enforces. Only the exact value "log" turns the lock off (break-glass; it logs loudly). See _shared/crmSendMode.ts.
    // Tokens and addresses are never logged.
    const AUTH_MODE = resolveCrmSendAuthMode(Deno.env.get("CRM_SEND_AUTH_MODE"));
    const AUTH_ENFORCE = AUTH_MODE === "enforce";
    const SB_URL = Deno.env.get("SUPABASE_URL")!;
    const SB_ANON = Deno.env.get("SUPABASE_ANON_KEY") ?? "";
    const SB_SERVICE = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
    const authDecision = await decideCrmSendAuth({
      bearer: bearerToken(req.headers.get("Authorization")),
      apikey: (req.headers.get("apikey") ?? "").trim(),
      bodyToken: p?.cron_token,
      anonKey: SB_ANON,
      serviceKey: SB_SERVICE,
      cronToken: Deno.env.get("CRON_TOKEN") ?? "",
      lookupUser: async (jwt: string): Promise<UserCheck | null> => {
        const userDb = createClient(SB_URL, SB_ANON, {
          global: { headers: { Authorization: `Bearer ${jwt}` } },
          auth: { persistSession: false },
        });
        const { data: u } = await userDb.auth.getUser(jwt);
        if (!u?.user) return null;
        const admin = createClient(SB_URL, SB_SERVICE, { auth: { persistSession: false } });
        const { data: prof } = await admin.from("user_profile").select("is_active").eq("id", u.user.id).maybeSingle();
        // The ban date comes from the login lookup itself (no Auth admin call: only set-user-lock may use that API).
        return { active: prof?.is_active === true, bannedUntil: (u.user as { banned_until?: string | null }).banned_until ?? null };
      },
    });
    // Yes/no only: whether each header was present. Never a value.
    if (!AUTH_ENFORCE) console.warn("CRM_SEND_AUTH_LOG_ONLY: the caller check is NOT enforcing (CRM_SEND_AUTH_MODE=log)");
    console.log("CRM_SEND_AUTH", JSON.stringify({
      mode: AUTH_MODE,
      ...authDecision,
      hdr: { authorization: !!req.headers.get("Authorization"), apikey: !!req.headers.get("apikey") },
    }));
    if (!authDecision.ok && AUTH_ENFORCE) {
      return new Response(JSON.stringify({ error: "unauthorized" }), {
        status: 401,
        headers: { ...cors, "Content-Type": "application/json" },
      });
    }
    if (p && typeof p === "object") delete p.cron_token;

    const RESEND_KEY = Deno.env.get("RESEND_API_KEY");
    const SANDBOX_ENV = (Deno.env.get("SANDBOX_MODE") ?? "true").toLowerCase() === "true";
    const REDIRECT = Deno.env.get("SANDBOX_REDIRECT_EMAIL") ?? "";

    // ── Per-message sandbox opt-out: decided HERE, never by the request ─────────────────────────────────
    // Internal, staff-only notifications (task alerts, coverage alerts, task reminders) must deliver to the real
    // recipient even while the BILLING sandbox is armed. Sandbox exists to stop external PAYERS receiving test invoices;
    // it was never meant to intercept internal CRM mail.
    //
    // This used to be a client flag (`bypass_sandbox: true`), so any login could unredirect any mail. The server now
    // grants it only for a named purpose from a server-known sender to active CRM logins (see _shared/crmSendBypass.ts).
    // The legacy flag is ignored for browser logins. Anything not granted is sandboxed exactly as before.
    // SMS never bypasses.
    const supabase = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!
    );
    const bypassDecision = p.type === "sms"
      ? ({ bypass: false, reason: "sms_never_bypasses" } as const)
      : await decideBypass({
          via: authDecision.ok ? authDecision.via : null,
          purpose: p.purpose,
          legacyFlag: p.bypass_sandbox,
          from: p.from_email,
          to: p.to_email,
          cc: p.cc,
          bcc: p.bcc,
          allInternal: async (emails: string[]) => {
            // Active logins are a handful of rows; read them all and compare in code, so no caller-supplied address
            // is ever interpolated into a PostgREST filter.
            const { data, error } = await supabase.from("user_profile").select("email").eq("is_active", true).limit(1000);
            if (error || !Array.isArray(data)) return false;
            const active = new Set(data.map((r: { email: string | null }) => String(r.email ?? "").trim().toLowerCase()).filter(Boolean));
            return emails.every((e) => active.has(e));
          },
        });
    const BYPASS = bypassDecision.bypass === true;
    const SANDBOX = SANDBOX_ENV && !BYPASS;

    console.log("COMPOSE payload:", JSON.stringify({
      type: p.type,
      attachment_urls: p.attachment_urls,
      sandbox_env: SANDBOX_ENV,
      bypass_sandbox: BYPASS,
      bypass_purpose: bypassDecision.bypass ? bypassDecision.purpose : null,
      bypass_denied: bypassDecision.bypass ? null : bypassDecision.reason,
      sandbox_applied: SANDBOX,
    }));

    // ── SMS ────────────────────────────────────────────────────────────────
    // Built for TKT-01060 (text an invoice's pay link) and INERT until a
    // provider credential exists. resolveSmsProvider fails CLOSED, so with no
    // secrets configured this returns `sms_provider_not_configured` with a
    // sentence a person can act on -- a world away from the dead end this
    // branch used to be, which nobody could do anything about.
    //
    // Connecting it is configuration, not code: register A2P 10DLC, set the
    // secrets, set SMS_SEND_ENABLED=true (this function is declared in
    // supabase/config.toml, so merging deploys it), then flip
    // SMS_FEATURE_ENABLED in src/lib/invoiceSms.js.
    //
    // The email path below is untouched: this branch returns before reaching it.
    if (p.type === "sms") {
      // Live (v86 and earlier) answered every SMS request with sms_not_enabled. The provider code below stays OFF
      // until the SMS_SEND_ENABLED function secret is "true", so declaring this function for deploy-on-merge does not
      // start sending texts just because a Telnyx key happens to exist in the project's secrets.
      if ((Deno.env.get("SMS_SEND_ENABLED") ?? "").toLowerCase() !== "true") {
        return json({ error: "sms_not_enabled" });
      }
      const resolution = resolveSmsProvider((k) => Deno.env.get(k));
      if (!resolution.configured) {
        return json({ error: resolution.error, detail: resolution.detail });
      }

      // A text costs money and reaches a phone, so it honours the same armed
      // sandbox the email path does, with its own redirect number.
      const dest = resolveSmsDestination(
        p.to_phone ?? "",
        SANDBOX,
        Deno.env.get("SANDBOX_REDIRECT_PHONE") ?? "",
      );
      if (!dest.ok) return json({ error: dest.error, detail: dest.detail });

      const smsText = typeof p.text === "string" ? p.text.trim() : "";
      if (!smsText) return json({ error: "sms_empty_text" });

      const outgoing = dest.redirected ? sandboxPrefixSms(smsText, dest.realTo) : smsText;
      const result = await resolution.provider.send(dest.to, outgoing);
      if (!result.ok) return json({ error: result.error, detail: result.detail });

      const smsThreadId = p.thread_id ?? p.conversation_id ?? null;
      if (smsThreadId) {
        // communication_message has no phone column, so the number lives in
        // raw_payload_json and the provider id in message_id. No migration.
        await supabase.from("communication_message").insert({
          thread_id: smsThreadId,
          channel: "sms",
          direction: "outbound",
          body_text: outgoing,
          message_id: result.id,
          raw_payload_json: {
            provider: resolution.provider.name,
            to_phone: dest.realTo,
            sent_to: dest.to,
            redirected: dest.redirected,
            context: p.context ?? null,
          },
        });
        const { data: st } = await supabase
          .from("communication_thread").select("message_count").eq("id", smsThreadId).single();
        await supabase.from("communication_thread")
          .update({ message_count: (st?.message_count ?? 0) + 1, last_message_at: new Date().toISOString() })
          .eq("id", smsThreadId);
      }

      // `message_id` is one of the id keys src/lib/crmSendResult.js already
      // accepts as positive proof of a send, so assertCrmSendOk works on this
      // response with no change.
      return json({
        ok: true,
        message_id: result.id,
        provider: resolution.provider.name,
        sandbox: SANDBOX,
        redirected: dest.redirected,
      });
    }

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

      // ── Outbound attachment rows ─────────────────────────────────────────
      // One communication_attachment row per attachment URL, written after the message row exists, so the thread
      // shows the sent files the same way it shows received ones. The email is already sent, so this never fails
      // the request: any error is logged and swallowed. No message row => no attachment rows.
      if (msgRow?.id && attachmentUrls.length) {
        try {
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
              const hit = (listed ?? []).find((o: { name: string }) => o.name === name) as
                | { metadata?: { size?: number; mimetype?: string } }
                | undefined;
              if (hit) info[u] = { size: hit.metadata?.size ?? null, content_type: hit.metadata?.mimetype ?? null };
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

    return json({
      ok: true, resend_id: sent.id, sandbox: SANDBOX, bypass_sandbox: BYPASS,
      // Why a requested bypass was not granted (null when granted or never requested). The mail was sandboxed, not lost.
      bypass_denied: bypassDecision.bypass || bypassDecision.reason === "not_requested" ? null : bypassDecision.reason,
      attachments: attachmentUrls.length,
    });
  } catch (e) {
    return json({ error: "exception", detail: String(e) });
  }
});