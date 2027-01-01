import { createClient } from "npm:@supabase/supabase-js@2";
import { privateTaskMail, TASK_FROM_NAME } from "../_shared/privateTaskEmail.ts";
import { applyInactiveFilter, isInternalSend, splitAddrs } from "../_shared/inactiveRecipients.ts";
import { bearerToken, decideCrmSendAuth, type UserCheck } from "../_shared/crmSendAuth.ts";
import {
  resolveSmsProvider,
  resolveSmsDestination,
  sandboxPrefixSms,
} from "../_shared/smsProvider.ts";
import {
  attachmentFilenameFromUrl,
  buildOutboundAttachmentRows,
  parseStorageUrl,
  type StoredObjectInfo,
} from "../_shared/outboundAttachments.ts";
import {
  buildPauboxMessage, decideProtection, MAX_PROTECTED_ATTACHMENT_BYTES, parseSecureMode, PAUBOX_SEND_URL,
  pauboxErrorDetail, SECURE_DOMAIN, SECURE_EMAIL_MODE_KEY, toBase64, type PauboxFile,
} from "../_shared/pauboxMail.ts";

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

    // ── Caller check (LOG-ONLY until CRM_SEND_AUTH_MODE=enforce) ─────────────────────────────────────────
    // Accepts a signed-in user with an active, non-banned profile, the service key, or the scheduler token; refuses the
    // anon key and everything else. In "log" mode (the default, including when the secret is unset) it only RECORDS what it
    // would refuse and sends anyway, so the callers can be watched before anything is locked. See _shared/crmSendAuth.ts.
    // bypass_sandbox is deliberately NOT touched here. Tokens and addresses are never logged.
    const AUTH_ENFORCE = (Deno.env.get("CRM_SEND_AUTH_MODE") ?? "log").toLowerCase() === "enforce";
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
    console.log("CRM_SEND_AUTH", JSON.stringify({
      mode: AUTH_ENFORCE ? "enforce" : "log",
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
      // A count only: a file name can hold a resident's name and a signed link opens the file.
      attachment_count: Array.isArray(p.attachment_urls) ? p.attachment_urls.length : 0,
      sandbox_env: SANDBOX_ENV,
      bypass_sandbox: BYPASS,
      sandbox_applied: SANDBOX,
    }));

    const supabase = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!
    );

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

    // ── Internal staff mail never goes to an inactive / banned login ───────────────────────────────────
    // Only for internal sends (bypass_sandbox or internal_notification). Invoices and every other payer / family /
    // vendor send never set those flags and are untouched. A lookup error does not block the send.
    if (isInternalSend(p)) {
      try {
        const all = [...splitAddrs(p.to_email), ...splitAddrs(p.cc), ...splitAddrs(p.bcc)];
        if (all.length) {
          const { data: bad, error: badErr } = await supabase.rpc("inactive_login_emails", { p_emails: all });
          if (badErr) console.log("INACTIVE_RECIPIENT_LOOKUP_FAILED");
          else {
            const set = new Set(((bad ?? []) as unknown[]).map((x) => String(x).toLowerCase()));
            if (set.size) {
              const f = applyInactiveFilter(p, set);
              if (f.blocked > 0) console.log("INTERNAL_MAIL_TO_INACTIVE_BLOCKED", JSON.stringify({ blocked: f.blocked, all: f.allBlocked }));
              if (f.allBlocked) return json({ ok: true, skipped: "recipient_inactive" });
              p.to_email = f.to; p.cc = f.cc; p.bcc = f.bcc;
            }
          }
        }
      } catch (_) { console.log("INACTIVE_RECIPIENT_LOOKUP_FAILED"); }
    }

    // ── Task mail carries no names and no details ────────────────────────────────────────────────────────
    // Any email on a task thread, or from the Tasks sender, is rebuilt here: one general sentence and a link, no
    // copies, no attachments (_shared/privateTaskEmail.ts). What the caller wrote is not sent and not logged, so a
    // browser tab opened before this rule still sends only the general words.
    let taskPath: string | null = null;
    let isTaskMail = false;
    {
      isTaskMail = p.from_display_name === TASK_FROM_NAME;
      const tid = p.thread_id ?? p.conversation_id ?? null;
      if (!isTaskMail && tid) {
        const { data: th, error: thErr } = await supabase.from("communication_thread").select("inbox_type").eq("id", tid).maybeSingle();
        if (thErr) console.log("TASK_THREAD_LOOKUP_FAILED");
        isTaskMail = th?.inbox_type === "task";
      }
      if (isTaskMail) {
        const m = privateTaskMail(p.subject, p.text);
        p.subject = m.subject; p.text = m.text; p.body_html = m.html;
        p.cc = undefined; p.bcc = undefined; p.attachment_urls = undefined;
        taskPath = m.path;
      }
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

    // ── Protected email (Paubox) ─────────────────────────────────────────────────────────────────────────
    // Rules: _shared/pauboxMail.ts. Decided on the REAL recipients, also in the sandbox. An email that must be protected
    // and cannot be is refused here; it never goes on to Resend below. Task mail carries no details (rebuilt above), so its
    // conversation is not looked up.
    const sendThreadId = p.thread_id ?? p.conversation_id ?? null;
    const { data: modeRow, error: modeErr } = await supabase
      .from("app_config").select("value").eq("key", SECURE_EMAIL_MODE_KEY).maybeSingle();
    const secureMode = modeErr ? null : parseSecureMode(modeRow?.value);
    let threadProtected: boolean | null = false;
    if (sendThreadId && !isTaskMail && secureMode !== "off") {
      const { data: sec, error: secErr } = await supabase.from("communication_message").select("id")
        .eq("thread_id", sendThreadId)
        .or(`from_email.ilike.*@${SECURE_DOMAIN},to_email.ilike.*@${SECURE_DOMAIN}*,cc_email.ilike.*@${SECURE_DOMAIN}*`)
        .limit(1);
      threadProtected = secErr ? null : (sec ?? []).length > 0;
    }
    const protection = decideProtection({
      mode: secureMode,
      requested: p.protected === true,
      recipients: [...splitAddrs(realTo), ...splitAddrs(p.cc), ...splitAddrs(p.bcc)],
      threadProtected,
    });
    if (protection.send === "refuse") return json({ error: "protected_email_not_sent", detail: protection.detail });

    let sent: { id?: string };
    let pauboxFrom: string | null = null;
    let pauboxTo: string | null = null;
    if (protection.send === "protected") {
      const PAUBOX_KEY = (Deno.env.get("PAUBOX_API_KEY") ?? "").trim();
      const refuse = (detail: string) => json({ error: "protected_email_not_sent", detail });
      if (!PAUBOX_KEY) return refuse("The protected email service is not connected yet. Nothing was sent.");

      // Paubox takes the files themselves, not links. Only files in our own storage are fetched.
      const files: PauboxFile[] = [];
      let total = 0;
      for (const u of attachmentUrls as string[]) {
        const fileName = attachmentFilenameFromUrl(u);
        if (!String(u).startsWith(`${SB_URL}/storage/v1/object/`) || !parseStorageUrl(u)) {
          return refuse(`The attachment ${fileName} is not stored in the CRM. Nothing was sent.`);
        }
        const fr = await fetch(u);
        if (!fr.ok) { await fr.body?.cancel(); return refuse(`The attachment ${fileName} could not be opened. Nothing was sent.`); }
        const tooBig = "The attachments are too big for protected email (20 MB in total). Nothing was sent.";
        if (total + Number(fr.headers.get("content-length") ?? 0) > MAX_PROTECTED_ATTACHMENT_BYTES) { await fr.body?.cancel(); return refuse(tooBig); }
        const bytes = new Uint8Array(await fr.arrayBuffer());
        total += bytes.length;
        if (total > MAX_PROTECTED_ATTACHMENT_BYTES) return refuse(tooBig);
        files.push({ fileName, contentType: fr.headers.get("content-type") || "application/octet-stream", content: toBase64(bytes) });
      }

      let msg;
      try {
        msg = buildPauboxMessage({
          from: p.from_email, fromName: p.from_display_name, to: to ?? [], cc, bcc, subject,
          html: body.html as string, text: p.text, files,
        });
      } catch (e) { return refuse((e as Error).message); }

      const pr = await fetch(PAUBOX_SEND_URL, {
        method: "POST",
        headers: { Authorization: `Bearer ${PAUBOX_KEY}`, "Content-Type": "application/json" },
        body: JSON.stringify(msg.body),
      });
      const answer = await pr.json().catch(() => null);
      const trackingId = answer?.sourceTrackingId;
      if (!pr.ok || !trackingId) {
        // Codes only: Paubox's text can quote an address.
        console.log("PAUBOX_SEND_FAILED", JSON.stringify({ status: pr.status, codes: (answer?.errors ?? []).map((x: { code?: unknown }) => x?.code ?? null) }));
        return refuse(pr.ok ? "The protected email service did not confirm this email. Check with the recipient before sending it again." : pauboxErrorDetail(pr.status));
      }
      // "paubox:" keeps the id apart from Resend's ids in resend_email_id, which every caller reads as proof of a send.
      sent = { id: `paubox:${trackingId}` };
      pauboxFrom = msg.from;
      // The saved copy shows the addresses it really used.
      if (!SANDBOX) { pauboxTo = msg.to.join(", "); p.cc = msg.cc.join(", ") || undefined; p.bcc = msg.bcc.join(", ") || undefined; }
    } else {
      const r = await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: { Authorization: `Bearer ${RESEND_KEY}`, "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const answer = await r.json();
      if (!r.ok) return json({ error: "resend_failed", detail: answer });
      sent = answer;
    }

    // The same sentence on the person's phone, if they turned notifications on. The email is already out, so a problem
    // here is only logged.
    if (taskPath && !SANDBOX) {
      for (const addr of splitAddrs(realTo)) {
        try {
          const { error: pushErr } = await supabase.rpc("task_push_enqueue", { p_email: addr, p_body: p.subject, p_url: taskPath });
          if (pushErr) console.log("TASK_PUSH_ENQUEUE_FAILED", pushErr.message);
        } catch (_) { console.log("TASK_PUSH_ENQUEUE_FAILED"); }
      }
    }

    const threadId = p.thread_id ?? p.conversation_id ?? null;
    if (threadId) {
      const { data: msgRow } = await supabase.from("communication_message").insert({
        thread_id: threadId,
        channel: "email",
        direction: "outbound",
        from_email: pauboxFrom ?? p.from_email ?? null,
        from_name: p.from_display_name ?? null,
        to_email: pauboxTo ?? realTo,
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

    return json({ ok: true, resend_id: sent.id, sandbox: SANDBOX, bypass_sandbox: BYPASS, attachments: attachmentUrls.length, protected: pauboxFrom !== null });
  } catch (e) {
    return json({ error: "exception", detail: String(e) });
  }
});