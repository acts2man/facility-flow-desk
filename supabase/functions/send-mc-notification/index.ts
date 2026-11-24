// Supabase Edge Function: send-mc-notification
// Twin of send-invoices' email engine - same Resend, same from-address, same sandbox switch.
// Sends a one-off notification with an attachment (used by the MC activation step).
//
// Source committed 2026-11-24 from live v73 (it was not in the repo) with two changes:
//
//  1. The attachment is read through the SERVICE ROLE, not a plain fetch of the URL.
//     That keeps the email working when the discharge-paperwork bucket is made private,
//     and stops the function requesting arbitrary addresses on a caller's behalf.
//     Which URLs are allowed is decided in _shared/attachmentSource.ts.
//  2. The caller must be a signed-in user. The old copy ran with verify_jwt on, but the
//     public anon key is itself a valid JWT, so anyone holding it could trigger a send.
//
// NOT changed (owner decision pending): the sandbox switch. It is read from
// app_config 'email_sandbox' and app_config's only policy is authenticated_all
// (true / true), so ANY signed-in user can turn the sandbox off and send real mail.
// send-invoices reads the same row. Moving it somewhere a user cannot write is a
// separate decision that touches every sender, so it is documented here, not
// changed here.
//
// Deploy by hand with JWT verification ON (the in-code check below is in addition).
// Not declared in supabase/config.toml, so a merge does NOT deploy it.
import { createClient } from "npm:@supabase/supabase-js@2";
import { classifyAttachmentUrl } from "../_shared/attachmentSource.ts";

const json = (b: unknown, status = 200) =>
  new Response(JSON.stringify(b), { status, headers: { "Content-Type": "application/json" } });

const BOOKKEEPING = ["ninaj1984@gmail.com", "reputationanalysts@gmail.com"];
const FROM = "Sacramento Senior Care <billing@sacseniorcarecrm.com>";

function toBase64(bytes: Uint8Array): string {
  let bin = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
  return btoa(bin);
}

Deno.serve(async (req) => {
  try {
    const SUPA_URL = Deno.env.get("SUPABASE_URL")!;
    const ANON = Deno.env.get("SUPABASE_ANON_KEY")!;
    const SVC = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
    const RESEND = Deno.env.get("RESEND_API_KEY") ?? Deno.env.get("RESEND");

    // A real signed-in user, not the anon or service key.
    const jwt = (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "").trim();
    if (!jwt || jwt === ANON || jwt === SVC) return json({ success: false, error: "unauthorized" }, 401);
    const userDb = createClient(SUPA_URL, ANON, {
      global: { headers: { Authorization: `Bearer ${jwt}` } },
      auth: { persistSession: false },
    });
    const { data: userData } = await userDb.auth.getUser(jwt);
    if (!userData?.user) return json({ success: false, error: "unauthorized" }, 401);

    const body = await req.json().catch(() => ({}));
    if (!RESEND) return json({ success: false, error: "Resend key missing" });

    const supa = createClient(SUPA_URL, SVC, { auth: { persistSession: false } });

    // SAME sandbox switch as send-invoices (see the note at the top: user-writable).
    const { data: cfg } = await supa.from("app_config").select("value").eq("key", "email_sandbox").single();
    const sandbox = (cfg?.value ?? "on") !== "off";

    const to = (body as any).to;
    const bcc = (body as any).bcc;
    const subject = (body as any).subject;
    const text = (body as any).text ?? "";
    const attachment_url = (body as any).attachment_url;
    const attachment_filename = (body as any).attachment_filename ?? "attachment.pdf";

    if (!to) return json({ success: false, error: "missing recipient (to)" });
    if (!subject) return json({ success: false, error: "missing subject" });

    // attachment: read the file and base64-encode it (same approach as send-invoices)
    let attachments: any = undefined;
    if (attachment_url) {
      const src = classifyAttachmentUrl(attachment_url, SUPA_URL);
      if (src.kind === "refused") return json({ success: false, error: "attachment refused: " + src.reason });
      try {
        let bytes: Uint8Array;
        if (src.kind === "storage") {
          const { data: blob, error: dlErr } = await supa.storage.from(src.bucket).download(src.path);
          if (dlErr || !blob) return json({ success: false, error: "attachment download failed" });
          bytes = new Uint8Array(await blob.arrayBuffer());
        } else {
          const dl = await fetch(src.url);
          if (!dl.ok) return json({ success: false, error: "attachment download failed" });
          bytes = new Uint8Array(await dl.arrayBuffer());
        }
        attachments = [{ filename: attachment_filename, content: toBase64(bytes) }];
      } catch (e) {
        return json({ success: false, error: "attachment fetch error: " + String(e) });
      }
    }

    const realTo = Array.isArray(to) ? to : [to];
    const sendTo = sandbox ? BOOKKEEPING : realTo;
    const sendBcc = sandbox ? undefined : (bcc ? (Array.isArray(bcc) ? bcc : [bcc]) : undefined);
    const finalSubject = (sandbox ? "[SANDBOX] " : "") + subject;
    const finalText = text + (sandbox
      ? `\n\n--- SANDBOX --- In production this would have gone to: ${realTo.join(", ")}`
      : "");

    const send = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { "Authorization": `Bearer ${RESEND}`, "Content-Type": "application/json" },
      body: JSON.stringify({ from: FROM, to: sendTo, bcc: sendBcc, subject: finalSubject, text: finalText, attachments }),
    });
    const sj = await send.json();
    if (!send.ok) return json({ success: false, error: "resend error: " + JSON.stringify(sj) });

    return json({ success: true, sandbox, to: sendTo });
  } catch (err) {
    return json({ success: false, error: String(err) });
  }
});
