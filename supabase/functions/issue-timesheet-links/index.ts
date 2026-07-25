import { createClient } from "npm:@supabase/supabase-js@2";

const CRON_TOKEN = "tsk_9f3c1a7e42b84d6ea05c8bd371fe2946";
const LEAD_HOURS = 15;
const GRACE_MIN = 15;

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...cors, "Content-Type": "application/json" } });
const esc = (s: string) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]!));
const laDate = (iso: string) => new Intl.DateTimeFormat("en-US", { timeZone: "America/Los_Angeles", weekday: "long", month: "long", day: "numeric" }).format(new Date(iso));
const laTime = (iso: string) => new Intl.DateTimeFormat("en-US", { timeZone: "America/Los_Angeles", hour: "numeric", minute: "2-digit", hour12: true }).format(new Date(iso));
const shortDate = (d: string) => new Intl.DateTimeFormat("en-US", { timeZone: "America/Los_Angeles", month: "short", day: "numeric" }).format(new Date(`${d}T12:00:00Z`));

type Brand = { color: string; button: string; font: string };

function emailHtml(o: { llc: string; first: string; facility: string; address: string; date: string; shift: string; url: string; replyTo: string; brand: Brand }) {
  const b = o.brand;
  const addressLine = o.address ? `<div style="font-size:12px;color:#6E6759;margin:-4px 0 8px">${esc(o.address)}</div>` : "";
  return `<!doctype html><html><body style="margin:0;background:#EDEAE3;padding:24px 12px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#16302C">
<div style="max-width:430px;margin:0 auto;background:#FBFAF7;border:1px solid #E4E0D7;border-radius:16px;overflow:hidden">
<div style="background:${esc(b.color)};color:#FFFFFF;padding:16px 20px">
<div style="font-family:${b.font};font-size:20px;font-weight:700;letter-spacing:.2px">${esc(o.llc)}</div>
<div style="font-size:10.5px;letter-spacing:.13em;text-transform:uppercase;opacity:.85;margin-top:2px">Daily timesheet</div></div>
<div style="padding:20px">
<p style="margin:0 0 6px;font-size:15.5px">Hi ${esc(o.first)},</p>
<p style="margin:0 0 18px;font-size:14px;color:#16302C;line-height:1.5">Here's your timesheet for tomorrow's shift to review, sign, and submit.</p>
<div style="border:1px solid #E4E0D7;border-radius:12px;padding:12px 14px;margin-bottom:20px;font-size:13.5px">
<div style="color:#6E6759">Facility</div><div style="font-weight:600">${esc(o.facility)}</div>${addressLine}
<div style="color:#6E6759">Date</div><div style="font-weight:600;margin-bottom:8px">${esc(o.date)}</div>
<div style="color:#6E6759">Shift</div><div style="font-family:${b.font};font-size:18px;font-weight:700">${esc(o.shift)}</div></div>
<a href="${esc(o.url)}" style="display:block;text-align:center;background:${esc(b.button)};color:#ffffff;text-decoration:none;padding:16px;border-radius:10px;font-weight:700;font-size:16px">Open my timesheet</a>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin-top:14px"><tr>
<td width="50%" style="padding-right:6px" valign="top">
<a href="${esc(o.url)}?a=late" style="display:block;text-align:center;background:#FBFAF7;color:#9A6B22;text-decoration:none;padding:12px 6px;border-radius:9px;font-weight:600;font-size:13.5px;border:1.5px solid #C79A45">I'll be late</a></td>
<td width="50%" style="padding-left:6px" valign="top">
<a href="${esc(o.url)}?a=absent" style="display:block;text-align:center;background:#FBFAF7;color:#A63D3D;text-decoration:none;padding:12px 6px;border-radius:9px;font-weight:600;font-size:13.5px;border:1.5px solid #D89191">Can't come in</a></td>
</tr></table>
<p style="margin:18px 0 0;font-size:11.5px;color:#6E6759;line-height:1.55">This link is just for you \u2014 please don't share it. It stops working shortly after your shift ends.</p>
<p style="margin:12px 0 0;font-size:11.5px;color:#6E6759;line-height:1.55">If you're unable to work a shift or expect to be late, please let us know at least 12 hours in advance whenever possible. Questions? Email ${esc(o.replyTo)}</p>
</div></div></body></html>`;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });

  let opts: any = {};
  try { opts = await req.json(); } catch { /* cron sends no body */ }

  // Two ways in:
  //   1. cron_token  — the scheduled hourly run (server to server).
  //   2. a signed-in CRM user — used by the "Send the timesheet now" button when a shift is
  //      added inside the 15-hour window. Restricted to explicitly named shifts so a browser
  //      can never trigger a mass send.
  const isCron = opts?.cron_token === CRON_TOKEN;
  let actorEmail: string | null = null;

  if (!isCron) {
    const authHeader = req.headers.get("Authorization") ?? "";
    if (!authHeader.startsWith("Bearer ")) return json({ ok: false, error: "unauthorized" }, 401);
    try {
      const userClient = createClient(
        Deno.env.get("SUPABASE_URL")!,
        Deno.env.get("SUPABASE_ANON_KEY")!,
        { global: { headers: { Authorization: authHeader } } },
      );
      const { data: { user } } = await userClient.auth.getUser();
      if (!user) return json({ ok: false, error: "unauthorized" }, 401);
      actorEmail = user.email ?? null;
    } catch {
      return json({ ok: false, error: "unauthorized" }, 401);
    }
    // A signed-in user may only send for shifts they name explicitly.
    if (!Array.isArray(opts?.only_shift_ids) || opts.only_shift_ids.length === 0)
      return json({ ok: false, error: "only_shift_ids_required" }, 400);
    if (opts.only_shift_ids.length > 10)
      return json({ ok: false, error: "too_many_shifts" }, 400);
    if (opts?.override_to) return json({ ok: false, error: "override_not_permitted" }, 403);
  }

  const supabase = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const RESEND_KEY = Deno.env.get("RESEND_API_KEY");
  const FALLBACK_URL = Deno.env.get("TIMESHEET_PORTAL_URL") ?? "";

  const dryRun = opts?.dry_run === true;
  const onlyStaff: string[] | null = Array.isArray(opts?.only_staff_ids) ? opts.only_staff_ids : null;
  const onlyShifts: string[] | null = Array.isArray(opts?.only_shift_ids) ? opts.only_shift_ids : null;
  const overrideTo: string | null = isCron && typeof opts?.override_to === "string" ? opts.override_to : null;
  const windowHours = Number(opts?.lead_hours ?? LEAD_HOURS);

  const now = new Date();
  const nowIso = now.toISOString();
  const target = new Date(now.getTime() + windowHours * 3600_000);
  const lo = new Date(target.getTime() - 30 * 60_000).toISOString();
  const hi = new Date(target.getTime() + 30 * 60_000).toISOString();

  let q = supabase.from("schedule_assignment")
    .select("id, staff_id, facility_id, service_date, shift_start, shift_end")
    .not("staff_id", "is", null);
  if (onlyShifts) q = q.in("id", onlyShifts);
  else q = q.gte("shift_start", lo).lte("shift_start", hi);
  if (onlyStaff) q = q.in("staff_id", onlyStaff);
  const { data: shifts, error: shiftErr } = await q;
  if (shiftErr) return json({ ok: false, error: shiftErr.message }, 500);

  const results: any[] = [];
  let sent = 0, skipped = 0;

  for (const s of shifts ?? []) {
    const skip = (reason: string, extra: Record<string, unknown> = {}) => {
      skipped++; results.push({ shift: s.id, date: s.service_date, skipped: reason, ...extra });
    };

    const { data: fac } = await supabase.from("facility")
      .select("id, display_name, address, llc_id, facility_type, status").eq("id", s.facility_id).maybeSingle();
    if (!fac || fac.status !== "active" || fac.facility_type !== "main") { skip("not_a_care_home"); continue; }

    const { data: sender } = await supabase.from("llc_sender")
      .select("llc_id, display_name, from_address, reply_to, domain_verified, is_active, portal_base_url, brand_color, brand_button, brand_font")
      .eq("llc_id", fac.llc_id).maybeSingle();
    if (!sender || !sender.is_active) { skip("no_sender", { llc: fac.llc_id }); continue; }
    if (!sender.domain_verified) { skip("domain_not_verified", { llc: fac.llc_id }); continue; }

    const { data: staff } = await supabase.from("staff")
      .select("id, first_name, last_name, contact_email").eq("id", s.staff_id).maybeSingle();
    const recipient = overrideTo ?? staff?.contact_email;
    if (!staff || !recipient) { skip("no_email", { staff: s.staff_id }); continue; }

    const { data: already } = await supabase.from("timesheet_link")
      .select("id").eq("schedule_assignment_id", s.id).in("status", ["issued", "used"]).maybeSingle();
    if (already) { skip("link_exists"); continue; }

    const { data: card } = await supabase.from("timecard")
      .select("id").eq("staff_id", s.staff_id).eq("facility_id", s.facility_id).eq("work_date", s.service_date).maybeSingle();
    if (card) { skip("already_submitted"); continue; }

    const base = (sender.portal_base_url || FALLBACK_URL).replace(/\/+$/, "");
    if (!base) { skip("no_portal_url", { llc: fac.llc_id }); continue; }

    const token = crypto.randomUUID().replace(/-/g, "") + crypto.randomUUID().replace(/-/g, "").slice(0, 8);
    const url = `${base}/t/${token}`;
    const validUntil = new Date(new Date(s.shift_end).getTime() + GRACE_MIN * 60_000).toISOString();
    const subject = `Your timesheet \u2014 ${laDate(s.shift_start)}`;

    const payload = {
      llc: sender.display_name, first: staff.first_name, facility: fac.display_name,
      address: fac.address ?? "",
      date: laDate(s.shift_start), shift: `${laTime(s.shift_start)} \u2013 ${laTime(s.shift_end)}`,
      url, replyTo: sender.reply_to || sender.from_address,
      brand: { color: sender.brand_color, button: sender.brand_button, font: sender.brand_font } as Brand,
    };

    if (dryRun) {
      sent++;
      results.push({ shift: s.id, date: s.service_date, would_send_to: recipient,
        from: `${sender.display_name} <${sender.from_address}>`, facility: fac.display_name,
        shift_label: payload.shift, url, valid_until: validUntil });
      continue;
    }

    const { data: created, error: linkErr } = await supabase.from("timesheet_link").insert({
      token, schedule_assignment_id: s.id, staff_id: s.staff_id, facility_id: s.facility_id,
      llc_id: fac.llc_id, valid_from: nowIso, valid_until: validUntil, status: "issued",
    }).select("id").single();
    if (linkErr) { skip("link_insert_failed", { detail: linkErr.message }); continue; }

    if (!RESEND_KEY) { skip("no_resend_key"); continue; }
    const html = emailHtml(payload);
    const r = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${RESEND_KEY}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        from: `${sender.display_name} <${sender.from_address}>`,
        to: [recipient], reply_to: sender.reply_to || sender.from_address,
        subject, html,
      }),
    });

    if (!r.ok) {
      const detail = await r.text();
      await supabase.from("timesheet_link").update({ status: "revoked" }).eq("id", created.id);
      skip("send_failed", { detail: detail.slice(0, 200) });
      continue;
    }
    const rj = await r.json().catch(() => ({}));
    await supabase.from("timesheet_link").update({ sent_at: nowIso }).eq("id", created.id);

    try {
      const { data: period } = await supabase.from("pay_period")
        .select("period_start, period_end")
        .lte("period_start", s.service_date).gte("period_end", s.service_date).maybeSingle();
      const pStart = period?.period_start ?? s.service_date;
      const pEnd = period?.period_end ?? s.service_date;
      const threadKey = `timesheets:${staff.id}:${pStart}`;
      const threadSubject = `Timesheets \u2014 ${shortDate(pStart)} \u2013 ${shortDate(pEnd)}`;
      const preview = `Timesheet sent for ${laDate(s.shift_start)}${actorEmail ? " (sent manually)" : ""}`;

      const { data: existing } = await supabase.from("communication_thread")
        .select("id, message_count")
        .eq("department_key", "workforce").eq("department_inbox_id", fac.llc_id)
        .eq("normalized_subject", threadKey).maybeSingle();

      let threadId = existing?.id ?? null;
      if (threadId) {
        await supabase.from("communication_thread").update({
          last_message_at: nowIso, last_message_preview: preview,
          message_count: (existing!.message_count ?? 0) + 1,
        }).eq("id", threadId);
      } else {
        const { data: t } = await supabase.from("communication_thread").insert({
          inbox_type: "team", department_key: "workforce", department_inbox_id: fac.llc_id,
          source_channel: "email", subject: threadSubject, normalized_subject: threadKey,
          status: "open", from_email: recipient, contact_email: recipient,
          to_email: sender.from_address, facility_id: fac.id,
          last_message_at: nowIso, last_message_preview: preview, message_count: 1,
        }).select("id").single();
        threadId = t?.id ?? null;
      }

      if (threadId) {
        await supabase.from("communication_message").insert({
          thread_id: threadId, channel: "email", direction: "outbound",
          from_email: sender.from_address, from_name: sender.display_name,
          to_email: recipient, subject, body_html: html,
          body_text: `${preview} \u2014 ${fac.display_name} \u2014 ${payload.shift}`,
          resend_email_id: rj?.id ?? null, attachment_count: 0,
        });
      }
    } catch (_) { /* logging must never block the send */ }

    sent++;
    results.push({ shift: s.id, date: s.service_date, to: recipient, from: sender.from_address, resend_id: rj?.id ?? null });
  }

  return json({ ok: true, dry_run: dryRun, sent_by: actorEmail ?? "cron",
    considered: shifts?.length ?? 0, sent, skipped, results });
});