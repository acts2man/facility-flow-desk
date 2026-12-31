import { createClient } from "npm:@supabase/supabase-js@2";
import { docNounOf } from "../_shared/caregiverEmails.ts";

const FIRE_WINDOW_MIN = 20;

const cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, content-type" };
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...cors, "Content-Type": "application/json" } });
const esc = (s: string) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]!));
const laTime = (iso: string) => new Intl.DateTimeFormat("en-US", { timeZone: "America/Los_Angeles", hour: "numeric", minute: "2-digit", hour12: true }).format(new Date(iso));
const laDate = (iso: string) => new Intl.DateTimeFormat("en-US", { timeZone: "America/Los_Angeles", weekday: "long", month: "long", day: "numeric" }).format(new Date(iso));
// Reminder N fires when Pacific wall-clock hour reaches the trigger, on/after the shift-end day.
// R1 = 8:00 AM the morning the shift ends. R2 = 5:00 AM the next day (link dies 6:59 AM).
const laParts = (d: Date) => {
  const p = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false }).formatToParts(d);
  const g = (t: string) => p.find((x) => x.type === t)?.value ?? "00";
  return { ymd: `${g("year")}-${g("month")}-${g("day")}`, hour: Number(g("hour") === "24" ? "0" : g("hour")), minute: Number(g("minute")) };
};

// Caregivers are 1099 contractors, so the word "timesheet" must never appear —
// each LLC names its own document via llc_sender.doc_noun ("Time Log", "Work
// Summary Report", …), resolved through the shared docNounOf() helper.
const COPY: Record<number, (docNoun: string) => { subject: string; line: string; label: string; urgent: boolean }> = {
  1: (docNoun) => ({ subject: `Complete your ${docNoun}`, label: `${docNoun} ready`, urgent: false,
              line: `Your shift is done. Please open your ${docNoun}, check it, sign, and submit.` }),
  2: (docNoun) => ({ subject: `Last chance — ${docNoun} closes soon`, label: "Closing soon", urgent: true,
              line: `This is your last reminder — your ${docNoun} link closes at 6:59 AM. Please sign it now, or contact us if you need help.` }),
};

type Brand = { color: string; button: string; font: string };

function html(o: { llc: string; first: string; facility: string; address: string; date: string; shift: string; url: string; replyTo: string; line: string; label: string; urgent: boolean; docNoun: string; brand: Brand }) {
  const b = o.brand;
  const noteBg = o.urgent ? "#FBEDEC" : "#EAF1EE";
  const noteBorder = o.urgent ? "#D89191" : "#CADED6";
  const noteText = o.urgent ? "#A63D3D" : "#134C3F";
  const addressLine = o.address ? `<div style="font-size:12px;color:#6E6759;margin:-4px 0 8px">${esc(o.address)}</div>` : "";
  return `<!doctype html><html><body style="margin:0;background:#EDEAE3;padding:24px 12px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#16302C">
<div style="max-width:430px;margin:0 auto;background:#FBFAF7;border:1px solid #E4E0D7;border-radius:16px;overflow:hidden">
<div style="background:${esc(b.color)};color:#FFFFFF;padding:16px 20px">
<div style="font-family:${b.font};font-size:20px;font-weight:700;letter-spacing:.2px">${esc(o.llc)}</div>
<div style="font-size:10.5px;letter-spacing:.13em;text-transform:uppercase;opacity:.85;margin-top:2px">${esc(o.label)}</div></div>
<div style="padding:20px">
<p style="margin:0 0 12px;font-size:15.5px">Hi ${esc(o.first)},</p>
<div style="background:${noteBg};border:1px solid ${noteBorder};border-radius:10px;padding:12px 14px;margin-bottom:18px">
<p style="margin:0;font-size:14px;color:${noteText};line-height:1.5;font-weight:600">${esc(o.line)}</p></div>
<div style="border:1px solid #E4E0D7;border-radius:12px;padding:12px 14px;margin-bottom:20px;font-size:13.5px">
<div style="color:#6E6759">Facility</div><div style="font-weight:600">${esc(o.facility)}</div>${addressLine}
<div style="color:#6E6759">Date</div><div style="font-weight:600;margin-bottom:8px">${esc(o.date)}</div>
<div style="color:#6E6759">Shift</div><div style="font-family:${b.font};font-size:18px;font-weight:700">${esc(o.shift)}</div></div>
<a href="${esc(o.url)}" style="display:block;text-align:center;background:${esc(b.button)};color:#ffffff;text-decoration:none;padding:16px;border-radius:10px;font-weight:700;font-size:16px">Open my ${esc(o.docNoun)}</a>
<p style="margin:18px 0 0;font-size:11.5px;color:#6E6759;line-height:1.55">Already signed it? You can ignore this. Questions? Email ${esc(o.replyTo)}</p>
</div></div></body></html>`;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  let opts: any = {};
  try { opts = await req.json(); } catch { /* cron */ }
  // The cron token comes from the CRON_TOKEN function secret, never this file
  // (same as task-reminder-sweep). The pg_cron job reads its copy from Vault.
  const CRON_TOKEN = Deno.env.get("CRON_TOKEN");
  if (!CRON_TOKEN) return json({ ok: false, error: "server_misconfigured_no_cron_token" }, 500);
  if (opts?.cron_token !== CRON_TOKEN) return json({ ok: false, error: "unauthorized" }, 401);

  const supabase = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const RESEND_KEY = Deno.env.get("RESEND_API_KEY");
  const dryRun = opts?.dry_run === true;

  const now = new Date();
  const nowIso = now.toISOString();
  const nowP = laParts(now);

  // Look at links whose shift has ended and are still unsigned & live.
  const { data: links, error } = await supabase.from("timesheet_link")
    .select("id, token, schedule_assignment_id, staff_id, facility_id, llc_id, valid_until, status, used_at, reminder1_sent_at, reminder2_sent_at")
    .eq("status", "issued").is("used_at", null)
    .lte("valid_until", new Date(now.getTime() + 30 * 3600_000).toISOString())
    .gte("valid_until", nowIso);
  if (error) return json({ ok: false, error: error.message }, 500);

  const results: any[] = [];
  let sent = 0, skipped = 0;

  for (const l of links ?? []) {
    const { data: sa } = await supabase.from("schedule_assignment")
      .select("id, service_date, shift_start, shift_end, ack_status").eq("id", l.schedule_assignment_id).maybeSingle();
    if (!sa) { skipped++; continue; }

    // Absent shifts never get chased.
    if (sa.ack_status === "absent") { skipped++; continue; }

    const shiftEnd = new Date(sa.shift_end);
    if (now < shiftEnd) { skipped++; continue; } // shift not over -> no reminder yet

    const endP = laParts(shiftEnd);
    // shift-end day and the day after, in Pacific
    const endDay = endP.ymd;
    const nextDay = laParts(new Date(shiftEnd.getTime() + 24 * 3600_000)).ymd;

    // R1: 08:00 on the shift-end day. R2: 05:00 the next day.
    let due = 0;
    if (!l.reminder2_sent_at && nowP.ymd === nextDay && nowP.hour >= 5) due = 2;
    else if (!l.reminder1_sent_at && ((nowP.ymd === endDay && nowP.hour >= 8) || nowP.ymd > endDay)) due = 1;
    if (!due) { skipped++; continue; }

    const { data: card } = await supabase.from("timecard")
      .select("id").eq("staff_id", l.staff_id).eq("facility_id", l.facility_id).eq("work_date", sa.service_date).maybeSingle();
    if (card) { skipped++; continue; }

    const [{ data: staff }, { data: fac }, { data: sender }] = await Promise.all([
      supabase.from("staff").select("first_name, contact_email, email_bounced_at, status").eq("id", l.staff_id).maybeSingle(),
      supabase.from("facility").select("display_name, address").eq("id", l.facility_id).maybeSingle(),
      supabase.from("llc_sender").select("display_name, from_address, reply_to, portal_base_url, domain_verified, is_active, brand_color, brand_button, brand_font, doc_noun").eq("llc_id", l.llc_id).maybeSingle(),
    ]);
    // A worker whose staff record is turned off gets no reminder (2026-12-31). The link itself stays valid, so a link
    // someone sent by hand to pay a former worker for a shift already worked still opens; only the nagging stops.
    if (staff && staff.status && staff.status !== "active") { skipped++; results.push({ reminder: due, skipped: "staff_inactive" }); continue; }
    if (!staff?.contact_email || !fac || !sender?.is_active || !sender.domain_verified) { skipped++; continue; }
    // Known-bouncing address — chasing it wastes two more sends per shift and
    // tells the caregiver nothing, because nothing arrives. Same rule the issuer
    // applies (see issue-timesheet-links); the shift stays visible on the board
    // under NO EMAIL until the address is fixed.
    if (staff.email_bounced_at) { skipped++; results.push({ reminder: due, skipped: "email_bouncing", to: staff.contact_email }); continue; }

    const docNoun = docNounOf(sender);
    const copy = COPY[due](docNoun);
    const base = (sender.portal_base_url ?? "").replace(/\/+$/, "");
    const payload = {
      llc: sender.display_name, first: staff.first_name, facility: fac.display_name, address: fac.address ?? "",
      date: laDate(sa.shift_start), shift: `${laTime(sa.shift_start)} – ${laTime(sa.shift_end)}`,
      url: `${base}/t/${l.token}`, replyTo: sender.reply_to || sender.from_address,
      line: copy.line, label: copy.label, urgent: copy.urgent, docNoun,
      brand: { color: sender.brand_color, button: sender.brand_button, font: sender.brand_font } as Brand,
    };

    if (dryRun) { sent++; results.push({ reminder: due, to: staff.contact_email, subject: copy.subject }); continue; }
    if (!RESEND_KEY) { skipped++; continue; }

    const bodyHtml = html(payload);
    const r = await fetch("https://api.resend.com/emails", { method: "POST", headers: { Authorization: `Bearer ${RESEND_KEY}`, "Content-Type": "application/json" }, body: JSON.stringify({ from: `${sender.display_name} <${sender.from_address}>`, to: [staff.contact_email], reply_to: sender.reply_to || sender.from_address, subject: copy.subject, html: bodyHtml }) });
    if (!r.ok) { skipped++; results.push({ reminder: due, error: (await r.text()).slice(0, 160) }); continue; }
    const rj = await r.json().catch(() => ({}));

    const col = due === 1 ? "reminder1_sent_at" : "reminder2_sent_at";
    // Overwrite resend_email_id with the reminder's id: a bounce event names the
    // MOST RECENT message that carried this link, which is the one we want traced.
    await supabase.from("timesheet_link")
      .update({ [col]: nowIso, resend_email_id: rj?.id ?? null }).eq("id", l.id);

    try {
      const { data: period } = await supabase.from("pay_period").select("period_start").lte("period_start", sa.service_date).gte("period_end", sa.service_date).maybeSingle();
      const threadKey = `timesheets:${l.staff_id}:${period?.period_start ?? sa.service_date}`;
      const { data: th } = await supabase.from("communication_thread").select("id, message_count").eq("department_key", "workforce").eq("department_inbox_id", l.llc_id).eq("normalized_subject", threadKey).maybeSingle();
      if (th?.id) {
        await supabase.from("communication_message").insert({ thread_id: th.id, channel: "email", direction: "outbound", from_email: sender.from_address, from_name: sender.display_name, to_email: staff.contact_email, subject: copy.subject, body_html: bodyHtml, body_text: `Reminder ${due} — ${laDate(sa.shift_start)}`, resend_email_id: rj?.id ?? null, attachment_count: 0 });
        await supabase.from("communication_thread").update({ last_message_at: nowIso, last_message_preview: `Reminder ${due} — ${laDate(sa.shift_start)}`, message_count: (th.message_count ?? 0) + 1 }).eq("id", th.id);
      }
    } catch (_) {}

    sent++;
    results.push({ reminder: due, to: staff.contact_email, subject: copy.subject });
  }

  return json({ ok: true, dry_run: dryRun, considered: links?.length ?? 0, sent, skipped, results });
});
