/**
 * send-mastercare-report (Supabase Edge Function)
 *
 * Emails the MASKED MasterCare Outstanding Report (PDF + Excel, both generated
 * client-side and handed in as base64) to MasterCare via Resend. Invoked from the
 * report page (src/pages/MastercareOutstandingReport.jsx) directly through
 * supabase.functions.invoke("send-mastercare-report", { body }) — so the caller's
 * session JWT rides along on the Authorization header and we can attribute the send.
 *
 * Resend usage (key, From address, BCC, base64 attachment shape) mirrors the live
 * invoice sender, supabase/functions/send-invoices: RESEND_API_KEY (or RESEND),
 * From billing@sacseniorcarecrm.com, attachments as { filename, content: <base64> }.
 *
 * Request body:
 *   recipient_email : string        intended MasterCare recipient (e.g. billing@mastercareplan.com)
 *   subject         : string
 *   html_body       : string
 *   pdf_base64      : string        masked report PDF, base64 (no data: prefix)
 *   pdf_filename    : string
 *   xlsx_base64     : string        masked report Excel, base64 (no data: prefix)
 *   xlsx_filename   : string
 *   is_test_send    : boolean       true => force To: the caller's own email, subject "[TEST] "
 *   dispatch_id     : string | null mastercare_report_dispatch row to stamp 'sent'
 *
 * Recipient resolution order (highest precedence first):
 *   1. SANDBOX  — env SANDBOX_REDIRECT_EMAIL set & non-empty => override To: to it
 *                 and prefix subject "[SANDBOX → intended: <recipient>] ". Applies
 *                 to REAL sends too. (submit-wrap-packet's failure to honor a
 *                 sandbox flag is a known bug — deliberately not repeated here.)
 *   2. TEST     — is_test_send => To: the caller's own email, prefix "[TEST] ".
 *   3. REAL     — To: recipient_email.
 * Sandbox wins over test: if both apply, the mail still routes to the sandbox
 * address (a misconfigured prod env must never leak a "test" to a real inbox).
 *
 * Always BCC bookkeeping.department02@gmail.com.
 *
 * On a successful REAL (non-test) send with a dispatch_id: stamp the dispatch row
 * status='sent', sent_at=now(), sent_by_email/name=<caller>, recipient_email=
 * <intended>, is_test_send=false. A TEST send NEVER advances the row off 'ready'
 * (it only records is_test_send=true) so the real send still has to happen.
 *
 * Response: { ok, redirected_to, was_sandboxed, was_test, error? }. Every response
 * is HTTP 200 with an `ok` flag (business failures included) so the caller reads a
 * clear message instead of a generic non-2xx FunctionsHttpError.
 *
 * Auth/secrets (Supabase Edge env):
 *   SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY — auto-injected. Service role validates
 *     the caller JWT (auth.getUser), reads user_profile for the caller name, and
 *     stamps the dispatch row.
 *   RESEND_API_KEY (or RESEND) — the Resend send key (same key the other senders use).
 *   SANDBOX_REDIRECT_EMAIL — when set & non-empty, ALL mail is redirected here.
 */

import { createClient } from "jsr:@supabase/supabase-js@2";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

const BCC = "bookkeeping.department02@gmail.com";
const SENDER_EMAIL = "billing@sacseniorcarecrm.com";
const FROM = `Sacramento Senior Care Billing <${SENDER_EMAIL}>`;

// Always answer 200 + JSON so the caller reads { ok, error } instead of a generic
// non-2xx FunctionsHttpError.
function json(body: Record<string, unknown>) {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { ...CORS, "Content-Type": "application/json" },
  });
}

const isEmail = (s: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test((s || "").trim());

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });

  try {
    const supabaseUrl = Deno.env.get("SUPABASE_URL");
    const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
    const resendKey = Deno.env.get("RESEND_API_KEY") ?? Deno.env.get("RESEND");
    if (!supabaseUrl || !serviceKey) {
      return json({ ok: false, error: "Server misconfigured: missing Supabase service-role env." });
    }
    if (!resendKey) {
      return json({ ok: false, error: "Server misconfigured: missing RESEND_API_KEY." });
    }

    const supabase = createClient(supabaseUrl, serviceKey);

    // ── Require an authenticated caller; capture email + name for attribution ──
    const authHeader = req.headers.get("Authorization") || "";
    const token = authHeader.replace(/^Bearer\s+/i, "").trim();
    if (!token) return json({ ok: false, error: "Not authenticated (no bearer token)." });

    const { data: { user }, error: authErr } = await supabase.auth.getUser(token);
    if (authErr || !user) return json({ ok: false, error: "Not authenticated." });

    const callerEmail = user.email || "";
    let callerName = callerEmail;
    try {
      const { data: profile } = await supabase
        .from("user_profile")
        .select("first_name, last_name, email")
        .eq("id", user.id)
        .maybeSingle();
      if (profile) {
        const composed = `${profile.first_name || ""} ${profile.last_name || ""}`.trim();
        callerName = composed || profile.email || callerEmail;
      }
    } catch (_e) {
      // Non-blocking: fall back to the email as the display name.
    }

    // ── Payload ────────────────────────────────────────────────────────────────
    const payload = await req.json().catch(() => ({}));
    const recipientEmail = String(payload?.recipient_email || "").trim();
    const baseSubject = String(payload?.subject || "").trim() || "MasterCare Outstanding Report";
    const htmlBody = String(payload?.html_body || "");
    const pdfBase64 = String(payload?.pdf_base64 || "");
    const pdfFilename = String(payload?.pdf_filename || "MasterCare_Outstanding_Report.pdf");
    const xlsxBase64 = String(payload?.xlsx_base64 || "");
    const xlsxFilename = String(payload?.xlsx_filename || "MasterCare_Outstanding_Report.xlsx");
    const isTestSend = payload?.is_test_send === true;
    const dispatchId = payload?.dispatch_id ? String(payload.dispatch_id) : null;

    if (!pdfBase64 || !xlsxBase64) {
      return json({ ok: false, error: "Both pdf_base64 and xlsx_base64 are required." });
    }
    // A real send needs a valid recipient; a test send ignores it (goes to the caller).
    if (!isTestSend && !isEmail(recipientEmail)) {
      return json({ ok: false, error: "A valid recipient_email is required." });
    }

    // ── Resolve the actual To: address + subject prefix ─────────────────────────
    // Precedence: SANDBOX (env) > TEST (flag) > REAL. Sandbox wins so a
    // misconfigured production env can never leak mail to a real recipient.
    const sandboxRedirect = (Deno.env.get("SANDBOX_REDIRECT_EMAIL") || "").trim();
    const wasSandboxed = sandboxRedirect.length > 0;

    // The "intended" recipient = caller's own email for a test, else the requested one.
    const intendedRecipient = isTestSend ? callerEmail : recipientEmail;

    let to: string;
    let subject: string;
    if (wasSandboxed) {
      to = sandboxRedirect;
      subject = `[SANDBOX → intended: ${intendedRecipient}] ${baseSubject}`;
    } else if (isTestSend) {
      to = callerEmail;
      subject = `[TEST] ${baseSubject}`;
    } else {
      to = recipientEmail;
      subject = baseSubject;
    }

    if (!isEmail(to)) {
      return json({ ok: false, error: `Resolved recipient is not a valid email: "${to}".` });
    }

    // ── Send via Resend (From billing@, both attachments, always BCC bookkeeping) ─
    const sendResp = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${resendKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        from: FROM,
        to: [to],
        bcc: [BCC],
        subject,
        html: htmlBody,
        attachments: [
          { filename: pdfFilename, content: pdfBase64 },
          { filename: xlsxFilename, content: xlsxBase64 },
        ],
      }),
    });

    if (!sendResp.ok) {
      const detail = await sendResp.text().catch(() => "");
      console.error(`[send-mastercare-report] Resend failed ${sendResp.status}: ${detail}`);
      return json({
        ok: false,
        error: `Email provider rejected the send (HTTP ${sendResp.status}).` +
          (detail ? ` ${detail.slice(0, 300)}` : ""),
      });
    }

    // ── Stamp the dispatch row ───────────────────────────────────────────────────
    // REAL send: advance 'ready' -> 'sent' with full attribution.
    // TEST send: leave status untouched (must stay 'ready' so the real send still
    // happens); only note is_test_send=true. A stamp failure must NOT report the
    // email as failed (that would tempt a duplicate re-send).
    if (dispatchId) {
      try {
        if (isTestSend) {
          await supabase
            .from("mastercare_report_dispatch")
            .update({ is_test_send: true })
            .eq("id", dispatchId);
        } else {
          await supabase
            .from("mastercare_report_dispatch")
            .update({
              status: "sent",
              sent_at: new Date().toISOString(),
              sent_by_email: callerEmail,
              sent_by_name: callerName,
              recipient_email: intendedRecipient,
              is_test_send: false,
            })
            .eq("id", dispatchId);
        }
      } catch (stampErr) {
        console.warn(`[send-mastercare-report] dispatch stamp failed (non-blocking): ${stampErr}`);
      }
    }

    return json({
      ok: true,
      redirected_to: to,
      intended_recipient: intendedRecipient,
      was_sandboxed: wasSandboxed,
      was_test: isTestSend,
    });
  } catch (e) {
    console.error("[send-mastercare-report] unhandled error:", e);
    return json({ ok: false, error: (e as Error)?.message || String(e) });
  }
});
