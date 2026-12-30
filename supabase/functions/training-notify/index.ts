// training-notify: after the overseer launches a training, emails each person who has NO CRM login a link to read the
// training and sign off. Called from the browser with the overseer's session (verify_jwt on); it re-checks, through the
// caller's own token, that she may manage that training's home. The email never names a resident or a citation detail:
// only the training topic, the due date and the link.
import { createClient } from "npm:@supabase/supabase-js@2";

const cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, content-type, apikey" };
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...cors, "Content-Type": "application/json" } });
const esc = (s: string) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]!));
const ID = /^[0-9a-f-]{36}$/i;

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: cors });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);
  let body: { assignment_id?: string };
  try { body = await req.json(); } catch { return json({ error: "Bad request" }, 400); }
  const id = String(body.assignment_id ?? "");
  if (!ID.test(id)) return json({ error: "Bad request" }, 400);

  const url = Deno.env.get("SUPABASE_URL")!;
  const authHeader = req.headers.get("Authorization") ?? "";
  const asUser = createClient(url, Deno.env.get("SUPABASE_ANON_KEY")!, { global: { headers: { Authorization: authHeader } } });
  // The caller's own session decides: this list function returns only trainings she may manage.
  const { data: list, error: lerr } = await asUser.rpc("training_assignment_list");
  if (lerr || !Array.isArray(list) || !list.some((t: { id: string; status: string }) => t.id === id && t.status === "launched")) {
    return json({ error: "Not allowed." }, 403);
  }

  const sb = createClient(url, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const RESEND_KEY = Deno.env.get("RESEND_API_KEY");
  if (!RESEND_KEY) return json({ error: "Email is not set up." }, 500);
  const { data: rows, error } = await sb.rpc("training_email_pending", { p_id: id });
  if (error) return json({ error: "Could not read the list." }, 500);

  let sent = 0, failed = 0;
  for (const r of rows ?? []) {
    const { data: sender } = await sb.from("llc_sender")
      .select("display_name, from_address, reply_to, domain_verified, is_active").eq("llc_id", r.llc_id).maybeSingle();
    if (!sender || !sender.is_active || !sender.domain_verified) { failed++; continue; }
    const link = `https://sacseniorcarecrm.com/training/${r.token}`;
    const due = r.complete_due ? new Date(r.complete_due + "T12:00:00Z").toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric", timeZone: "UTC" }) : "";
    const html = `<div style="font-family:Arial,sans-serif;max-width:560px"><p>Hi ${esc(r.first_name || "there")},</p>
<p>You have a required training to complete: <b>${esc(r.topic)}</b>.</p>
<p>Please open it, go through it, and sign to confirm you completed it${due ? ` by <b>${esc(due)}</b>` : ""}.</p>
<p><a href="${link}" style="background:#0f766e;color:#fff;padding:10px 18px;border-radius:6px;text-decoration:none;display:inline-block">Open the training</a></p>
<p style="color:#64748b;font-size:12px">If the button does not work, copy this link: ${link}</p></div>`;
    const resp = await fetch("https://api.resend.com/emails", {
      method: "POST", headers: { Authorization: `Bearer ${RESEND_KEY}`, "Content-Type": "application/json" },
      body: JSON.stringify({ from: `${sender.display_name} <${sender.from_address}>`, to: [r.email], reply_to: sender.reply_to || sender.from_address, subject: `Required training: ${r.topic}`.slice(0, 200), html }),
    });
    if (resp.ok) { await sb.rpc("training_email_mark", { p_person: r.person_id }); sent++; } else failed++;
  }
  return json({ sent, failed });
});
