// training-notify: after the overseer launches a training, emails each person who has NO CRM login a link to read the
// training and sign off. Called from the browser with the overseer's session (verify_jwt on); it re-checks, through the
// caller's own token, that she may manage that training's home. A daily scheduler call (cron_token, same as the other
// scheduled functions) sends the reminders for people who have not signed. The email never names a resident or a citation detail:
// only the training topic, the due date and the link.
import { createClient } from "npm:@supabase/supabase-js@2";

const cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, content-type, apikey" };
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...cors, "Content-Type": "application/json" } });
const esc = (s: string) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]!));
const ID = /^[0-9a-f-]{36}$/i;
// constant-time compare of the scheduler token
const same = (a: string, b: string) => { if (a.length !== b.length) return false; let d = 0; for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i); return d === 0; };

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: cors });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);
  let body: { assignment_id?: string; action?: string; cron_token?: string };
  try { body = await req.json(); } catch { return json({ error: "Bad request" }, 400); }
  if (body === null || typeof body !== "object" || Array.isArray(body)) return json({ error: "Bad request" }, 400);
  const url = Deno.env.get("SUPABASE_URL")!;
  const cronSecret = Deno.env.get("CRON_TOKEN") ?? "";
  const isCron = body.action === "remind" && cronSecret.length > 0 && typeof body.cron_token === "string" && same(body.cron_token, cronSecret);
  let id = "";
  if (!isCron) {
    id = String(body.assignment_id ?? "");
    if (!ID.test(id)) return json({ error: "Bad request" }, 400);
    const authHeader = req.headers.get("Authorization") ?? "";
    const asUser = createClient(url, Deno.env.get("SUPABASE_ANON_KEY")!, { global: { headers: { Authorization: authHeader } } });
    // The caller's own session decides: this list function returns only trainings she may manage.
    const { data: list, error: lerr } = await asUser.rpc("training_assignment_list");
    if (lerr || !Array.isArray(list) || !list.some((t: { id: string; status: string }) => t.id === id && t.status === "launched")) {
      return json({ error: "Not allowed." }, 403);
    }
  }

  const sb = createClient(url, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const RESEND_KEY = Deno.env.get("RESEND_API_KEY");
  if (!RESEND_KEY) return json({ error: "Email is not set up." }, 500);
  const { data: rows, error } = isCron ? await sb.rpc("training_reminders_pending") : await sb.rpc("training_email_pending", { p_id: id });
  if (error) return json({ error: "Could not read the list." }, 500);

  let sent = 0, failed = 0;
  for (const r of rows ?? []) {
    const { data: sender } = await sb.from("llc_sender")
      .select("display_name, from_address, reply_to, domain_verified, is_active").eq("llc_id", r.llc_id).maybeSingle();
    if (!sender || !sender.is_active || !sender.domain_verified) { failed++; continue; }
    const link = `https://sacseniorcarecrm.com/training/${r.token}`;
    const due = r.complete_due ? new Date(r.complete_due + "T12:00:00Z").toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric", timeZone: "UTC" }) : "";
    const html = `<div style="font-family:Arial,sans-serif;max-width:560px"><p>Hi ${esc(r.first_name || "there")},</p>
<p>${isCron ? (r.overdue ? "This is a reminder: your required training is now late" : "This is a reminder: your required training is due soon") : "You have a required training to complete"}: <b>${esc(r.topic)}</b>.</p>
<p>Please open it, go through it, and sign to confirm you completed it${due ? ` by <b>${esc(due)}</b>` : ""}.</p>
<p><a href="${link}" style="background:#0f766e;color:#fff;padding:10px 18px;border-radius:6px;text-decoration:none;display:inline-block">Open the training</a></p>
<p style="color:#64748b;font-size:12px">If the button does not work, copy this link: ${link}</p></div>`;
    // claim first so two overlapping calls cannot email the same person twice; undone below if the send fails
    const { data: claimed } = await sb.rpc(isCron ? "training_reminder_claim" : "training_email_claim", { p_person: r.person_id });
    if (!claimed) continue;
    const resp = await fetch("https://api.resend.com/emails", {
      method: "POST", headers: { Authorization: `Bearer ${RESEND_KEY}`, "Content-Type": "application/json" },
      body: JSON.stringify({ from: `${sender.display_name} <${sender.from_address}>`, to: [r.email], reply_to: sender.reply_to || sender.from_address, subject: `${isCron ? "Reminder: " : ""}Required training: ${String(r.topic).replace(/[\r\n]+/g, " ")}`.slice(0, 200), html }),
    });
    if (resp.ok) sent++; else { await sb.rpc(isCron ? "training_reminder_unclaim" : "training_email_unclaim", { p_person: r.person_id }); failed++; }
  }
  return json({ sent, failed });
});
