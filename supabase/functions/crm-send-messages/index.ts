import { createClient } from "npm:@supabase/supabase-js@2";
import { bearerToken, decideCrmSendAuth, type UserCheck } from "../_shared/crmSendAuth.ts";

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
      await supabase.from("communication_message").insert({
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
      });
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