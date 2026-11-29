// Supabase Edge Function: send-mc-notification
// Twin of send-invoices' email engine — same Resend, same from-address, same sandbox switch.
// Sends a one-off notification with an attachment (used by the MC activation step).
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.0";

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
    const body = await req.json().catch(() => ({}));
    const SUPA_URL = Deno.env.get("SUPABASE_URL")!;
    const SVC = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
    const RESEND = Deno.env.get("RESEND_API_KEY") ?? Deno.env.get("RESEND");
    if (!RESEND) return json({ success: false, error: "Resend key missing" });

    const supa = createClient(SUPA_URL, SVC);

    // SAME sandbox switch as send-invoices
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

    // attachment: download the file and base64-encode it (same approach as send-invoices)
    let attachments: any = undefined;
    if (attachment_url) {
      try {
        const dl = await fetch(attachment_url);
        if (!dl.ok) return json({ success: false, error: "attachment download failed" });
        attachments = [{ filename: attachment_filename, content: toBase64(new Uint8Array(await dl.arrayBuffer())) }];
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