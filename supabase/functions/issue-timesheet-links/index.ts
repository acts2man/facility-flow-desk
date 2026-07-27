import { createClient } from "npm:@supabase/supabase-js@2";
import { renderLinkEmail } from "../_shared/caregiverEmails.ts";

const CRON_TOKEN = "tsk_9f3c1a7e42b84d6ea05c8bd371fe2946";
const LEAD_HOURS = 15;
// How long a timesheet link stays valid AFTER the shift ends. Caregivers routinely
// submit their hours after a 24-hour live-in shift ends — real submissions have
// landed 68 minutes and 7 hours late, and the old 15-minute window locked 17 people
// out entirely. 24 hours covers a full extra day of late submission.
// MUST agree with public.enforce_timesheet_link_grace() — a BEFORE INSERT trigger on
// timesheet_link, already live in production, which is the AUTHORITATIVE grace rule.
// If either the trigger's grace or this constant changes, the other must change too.
const GRACE_MINUTES_AFTER_SHIFT_END = 24 * 60; // 1440 min = 24 h

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...cors, "Content-Type": "application/json" } });
const laDate = (iso: string) => new Intl.DateTimeFormat("en-US", { timeZone: "America/Los_Angeles", weekday: "long", month: "long", day: "numeric" }).format(new Date(iso));
const laTime = (iso: string) => new Intl.DateTimeFormat("en-US", { timeZone: "America/Los_Angeles", hour: "numeric", minute: "2-digit", hour12: true }).format(new Date(iso));
const shortDate = (d: string) => new Intl.DateTimeFormat("en-US", { timeZone: "America/Los_Angeles", month: "short", day: "numeric" }).format(new Date(`${d}T12:00:00Z`));

// All caregiver-facing email markup and copy now live in the shared,
// data-driven renderer (see ../_shared/caregiverEmails.ts). This function
// only assembles the structured facts and hands them off.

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
      .select("llc_id, display_name, from_address, reply_to, domain_verified, is_active, portal_base_url, brand_color, brand_button, brand_font, doc_noun, email_variant, email_copy")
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
    // Valid until 24 h after shift end so late submissions (routinely 1–7 h after a
    // 24-hour live-in shift) still go through; must match enforce_timesheet_link_grace().
    const validUntil = new Date(new Date(s.shift_end).getTime() + GRACE_MINUTES_AFTER_SHIFT_END * 60_000).toISOString();

    const dateLabel = laDate(s.shift_start);
    const shiftLabel = `${laTime(s.shift_start)} \u2013 ${laTime(s.shift_end)}`;
    const replyTo = sender.reply_to || sender.from_address;
    // Subject + body come entirely from the LLC's email_variant / email_copy /
    // doc_noun via the shared data-driven renderer.
    const { subject, html } = renderLinkEmail({
      sender, first: staff.first_name, facility: fac.display_name,
      address: fac.address ?? "", dateLabel, shiftLabel, url, replyTo,
    });

    if (dryRun) {
      sent++;
      results.push({ shift: s.id, date: s.service_date, would_send_to: recipient,
        from: `${sender.display_name} <${sender.from_address}>`, facility: fac.display_name,
        shift_label: shiftLabel, url, valid_until: validUntil });
      continue;
    }

    const { data: created, error: linkErr } = await supabase.from("timesheet_link").insert({
      token, schedule_assignment_id: s.id, staff_id: s.staff_id, facility_id: s.facility_id,
      llc_id: fac.llc_id, valid_from: nowIso, valid_until: validUntil, status: "issued",
    }).select("id").single();
    if (linkErr) { skip("link_insert_failed", { detail: linkErr.message }); continue; }

    if (!RESEND_KEY) { skip("no_resend_key"); continue; }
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
          body_text: `${preview} \u2014 ${fac.display_name} \u2014 ${shiftLabel}`,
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