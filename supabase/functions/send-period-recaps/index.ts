import { createClient } from "npm:@supabase/supabase-js@2";
import { cronTokenMatches } from "../_shared/cronToken.ts";
import { docNounOf } from "../_shared/caregiverEmails.ts";
import { canOpenTimesheetsPage, identifyCaller } from "../_shared/timesheetPdfAccess.ts";

const DRAIN_BATCH = 3;
const PER_PERSON_GAP_MIN = 4;

// Browser clients send apikey + x-client-info; omitting them fails the CORS preflight.
const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...cors, "Content-Type": "application/json" } });
const esc = (s: string) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]!));
const money = (n: number) => `$${n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const dayLabel = (d: string) => new Intl.DateTimeFormat("en-US", { timeZone: "UTC", weekday: "short", month: "numeric", day: "numeric" }).format(new Date(`${d}T12:00:00Z`));
const shortDate = (d: string) => new Intl.DateTimeFormat("en-US", { timeZone: "UTC", month: "short", day: "numeric" }).format(new Date(`${d}T12:00:00Z`));
const hhmm = (t: string | null) => { if (!t) return null; const [h, m] = String(t).split(":"); const hr = Number(h); return `${hr % 12 === 0 ? 12 : hr % 12}:${m}`; };
const tOnly = (iso: string | null) => iso ? new Intl.DateTimeFormat("en-US", { timeZone: "America/Los_Angeles", hour: "numeric", minute: "2-digit", hour12: true }).format(new Date(iso)).replace(":00", "").toLowerCase().replace(" ", "") : "";

function recapHtml(o: any) {
  const b = o.brand;
  const rows = o.days.map((d: any) => d.worked
    ? `<tr><td style="padding:6px 4px;border-bottom:1px solid #F0EEE8">${esc(d.label)}</td><td style="padding:6px 4px;border-bottom:1px solid #F0EEE8">${esc(d.shift)}</td><td style="padding:6px 4px;border-bottom:1px solid #F0EEE8;color:#6E6759">${esc(d.breaks)}</td><td style="padding:6px 4px;border-bottom:1px solid #F0EEE8;text-align:right;color:${d.office ? "#9A6B22" : "#1F6F5C"};font-weight:700">${d.office ? "Entered for you" : "✓"}</td></tr>`
    : `<tr><td style="padding:6px 4px;border-bottom:1px solid #F0EEE8;color:#B8B2A4">${esc(d.label)}</td><td style="padding:6px 4px;border-bottom:1px solid #F0EEE8;color:#CFC9BE">—</td><td style="padding:6px 4px;border-bottom:1px solid #F0EEE8;color:#CFC9BE">—</td><td style="padding:6px 4px;border-bottom:1px solid #F0EEE8;text-align:right;color:#CFC9BE">—</td></tr>`).join("");
  const payRows = o.pay.map((p: any) => `<tr><td style="color:#6E6759;padding:3px 0;font-size:13px">${esc(p.home)} · ${p.days} ${p.days === 1 ? "day" : "days"}</td><td style="text-align:right;font-weight:600;font-size:13px">${money(p.amount)}</td></tr>`).join("");
  const officeNote = o.officeDays.length
    ? `<div style="background:#FBF3E4;border:1px solid #E3CFA3;border-radius:10px;padding:11px 13px;margin:16px 0;font-size:12.5px;color:#7A5518;line-height:1.55"><b>Please review</b><br>${esc(o.officeDays.join(", "))} ${o.officeDays.length === 1 ? "was" : "were"} entered for you because no ${esc(o.docNoun)} was received. Please check ${o.officeDays.length === 1 ? "it" : "them"} carefully. If anything is wrong, reply to this email.</div>` : "";
  return `<!doctype html><html><body style="margin:0;background:#EDEAE3;padding:24px 12px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#16302C">
<div style="max-width:520px;margin:0 auto;background:#FBFAF7;border:1px solid #E4E0D7;border-radius:16px;overflow:hidden">
<div style="background:${esc(b.color)};color:#FFF;padding:16px 20px">
<div style="font-family:${b.font};font-size:20px;font-weight:700">${esc(o.llc)}</div>
<div style="font-size:10.5px;letter-spacing:.13em;text-transform:uppercase;opacity:.85;margin-top:2px">Confirmed ${esc(o.docNoun)} · ${esc(o.periodLabel)}</div></div>
<div style="padding:20px">
<p style="margin:0 0 4px;font-size:15.5px">${esc(o.fullName)}</p>
<div style="font-size:12px;color:#6E6759;margin-bottom:16px">${esc(o.homeLine)}</div>
<table width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;font-size:12.5px">
<tr style="color:#6E6759;text-align:left"><th style="padding:6px 4px;border-bottom:1px solid #E4E0D7;font-size:10.5px;letter-spacing:.05em;text-transform:uppercase">Date</th><th style="padding:6px 4px;border-bottom:1px solid #E4E0D7;font-size:10.5px;letter-spacing:.05em;text-transform:uppercase">Shift</th><th style="padding:6px 4px;border-bottom:1px solid #E4E0D7;font-size:10.5px;letter-spacing:.05em;text-transform:uppercase">Breaks</th><th style="padding:6px 4px;border-bottom:1px solid #E4E0D7;font-size:10.5px;letter-spacing:.05em;text-transform:uppercase;text-align:right">Confirmed</th></tr>
${rows}
<tr><td style="padding:8px 4px;font-weight:700">Total</td><td colspan="2" style="padding:8px 4px;font-weight:700">${o.totalDays} ${o.totalDays === 1 ? "day" : "days"} worked</td><td style="padding:8px 4px;text-align:right;color:#1F6F5C;font-weight:700">✓</td></tr>
</table>
${officeNote}
<div style="border:1.5px solid ${esc(b.color)};border-radius:12px;padding:12px 14px;margin:18px 0">
<div style="font-size:10.5px;letter-spacing:.1em;text-transform:uppercase;color:${esc(b.color)};font-weight:700;margin-bottom:6px">Estimated pay for this period</div>
<table width="100%">${payRows}</table>
<div style="border-top:1px solid #E4E0D7;margin-top:8px;padding-top:8px;overflow:hidden"><span style="color:#6E6759;font-size:13px;float:left">Total</span><span style="font-family:${b.font};font-size:20px;font-weight:700;color:${esc(b.color)};float:right">${money(o.total)}</span></div>
<div style="clear:both"></div>
<div style="margin-top:10px;padding:8px 10px;background:#FBF3E4;border:1px solid #E3CFA3;border-radius:8px;font-size:12px;color:#7A5518;text-align:center;font-weight:700">★★★ Estimate only, before any agreed deductions ★★★</div>
</div>
<p style="font-size:11.5px;color:#6E6759;line-height:1.6;margin:0">This summary is signed by you and stored under your profile. Questions? Email ${esc(o.replyTo)}</p>
</div></div></body></html>`;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  const url = Deno.env.get("SUPABASE_URL")!;
  const supabase = createClient(url, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const RESEND_KEY = Deno.env.get("RESEND_API_KEY");

  let body: any = {};
  try { body = await req.json(); } catch {}
  const action = body?.action;
  // Unknown or missing action: refused before any login check or table read.
  if (action !== "drain" && action !== "preview" && action !== "queue") return json({ ok: false, error: "unknown_action" }, 400);
  // The cron token comes from the CRON_TOKEN function secret, never this file
  // (same as task-reminder-sweep). The pg_cron job reads its copy from Vault.
  const CRON_TOKEN = Deno.env.get("CRON_TOKEN") ?? "";
  if (action === "drain" && !CRON_TOKEN) return json({ ok: false, error: "server_misconfigured_no_cron_token" }, 500);
  const isCron = cronTokenMatches(body?.cron_token, CRON_TOKEN);
  if (action === "drain" && !isCron) return json({ ok: false, error: "unauthorized" }, 401);

  // preview / queue (and anything else that is not drain): a signed-in user who
  // can open /timesheets, checked before anything is read. Drain keeps the cron
  // token above — the 2-minute cron sends no login, so verify_jwt stays off.
  //   no token, the anon/publishable key, an expired or forged token → 401
  //   signed in but cannot open /timesheets                          → 403
  // Same rule and shared code as render-timesheet-pdf (_shared/timesheetPdfAccess.ts).
  // No service-role bypass: serviceKey is not passed, so that key is refused too.
  // Any lookup error fails closed.
  let callerUserId: string | null = null;
  if (action !== "drain") {
    const caller = await identifyCaller({
      authHeader: req.headers.get("Authorization"),
      serviceKey: null,
      getUser: async (token) => {
        const { data, error } = await supabase.auth.getUser(token);
        return error || !data?.user ? null : { id: data.user.id };
      },
    });
    if (!caller.ok) return json({ ok: false, error: caller.error }, caller.status);
    if (caller.kind !== "user") return json({ ok: false, error: "unauthorized" }, 401);
    let allowed = false;
    try {
      const anonKey = Deno.env.get("SUPABASE_ANON_KEY");
      if (anonKey) {
        // The caller's own client: their profile is read through the table's
        // policies, never the service role.
        const asCaller = createClient(url, anonKey, {
          global: { headers: { Authorization: `Bearer ${caller.token}` } },
          auth: { persistSession: false, autoRefreshToken: false },
        });
        const { data: profile, error: pe } = await asCaller.from("user_profile")
          .select("email, role, is_admin, is_active, tab_access").eq("id", caller.userId).maybeSingle();
        if (!pe && profile?.email) {
          const { data: rows, error: fe } = await asCaller.from("functional_assignment")
            .select("assigned_role").eq("user_email", profile.email);
          allowed = !fe && canOpenTimesheetsPage(profile, rows);
        }
      }
    } catch { allowed = false; }
    if (!allowed) return json({ ok: false, error: "forbidden" }, 403);
    callerUserId = caller.userId;
  }

  const now = new Date();

  if (action === "drain") {
    const { data: queued } = await supabase.from("timesheet_recap")
      .select("id, staff_id, llc_id, period_start, period_end").eq("status", "queued")
      .order("created_at", { ascending: true }).limit(DRAIN_BATCH * 4);
    if (!queued?.length) return json({ ok: true, sent: 0, remaining: 0 });

    let sent = 0;
    const doneThisRun = new Set<string>();
    for (const q of queued) {
      if (sent >= DRAIN_BATCH) break;
      if (doneThisRun.has(q.staff_id)) continue;
      const { data: last } = await supabase.from("timesheet_recap").select("sent_at")
        .eq("staff_id", q.staff_id).eq("status", "sent").order("sent_at", { ascending: false }).limit(1).maybeSingle();
      if (last?.sent_at && (now.getTime() - new Date(last.sent_at).getTime()) < PER_PERSON_GAP_MIN * 60_000) continue;

      const built = await buildRecap(supabase, q.staff_id, q.llc_id, q.period_start, q.period_end);
      if (!built.ok) { await supabase.from("timesheet_recap").update({ status: "failed", error: built.error }).eq("id", q.id); continue; }
      if (!RESEND_KEY) break;

      const r = await fetch("https://api.resend.com/emails", { method: "POST", headers: { Authorization: `Bearer ${RESEND_KEY}`, "Content-Type": "application/json" },
        body: JSON.stringify({ from: `${built.llc} <${built.fromAddress}>`, to: [built.email], reply_to: built.replyTo, subject: `Your ${built.docNoun} summary — ${built.periodLabel}`, html: recapHtml(built) }) });
      if (!r.ok) { await supabase.from("timesheet_recap").update({ status: "failed", error: (await r.text()).slice(0, 200) }).eq("id", q.id); continue; }
      const rj = await r.json().catch(() => ({}));
      await supabase.from("timesheet_recap").update({ status: "sent", sent_at: now.toISOString(), resend_id: rj?.id ?? null, days_count: built.totalDays, estimated_total: built.total }).eq("id", q.id);
      doneThisRun.add(q.staff_id);
      sent++;

      try {
        const threadKey = `timesheets:${q.staff_id}:${q.period_start}`;
        const { data: th } = await supabase.from("communication_thread").select("id, message_count").eq("department_key", "workforce").eq("department_inbox_id", q.llc_id).eq("normalized_subject", threadKey).maybeSingle();
        if (th?.id) {
          await supabase.from("communication_message").insert({ thread_id: th.id, channel: "email", direction: "outbound", from_email: built.fromAddress, from_name: built.llc, to_email: built.email, subject: `Your ${built.docNoun} summary — ${built.periodLabel}`, body_html: recapHtml(built), body_text: `Period recap sent — ${built.totalDays} days — ${money(built.total)}`, resend_email_id: rj?.id ?? null, attachment_count: 0 });
          await supabase.from("communication_thread").update({ last_message_at: now.toISOString(), last_message_preview: `Timesheet summary sent — ${built.periodLabel}`, message_count: (th.message_count ?? 0) + 1 }).eq("id", th.id);
        }
      } catch (_) {}
    }
    const { count } = await supabase.from("timesheet_recap").select("id", { count: "exact", head: true }).eq("status", "queued");
    return json({ ok: true, sent, remaining: count ?? 0 });
  }

  const periodStart = body?.period_start, periodEnd = body?.period_end;
  if (!periodStart || !periodEnd) return json({ ok: false, error: "period_required" }, 400);
  const scope = body?.scope ?? "all";

  let q = supabase.from("timecard")
    .select("id, staff_id, facility_id, work_date, status, entry_source")
    .gte("work_date", periodStart).lte("work_date", periodEnd);
  if (scope === "person") q = q.eq("staff_id", body.staff_id);
  if (scope === "home") q = q.eq("facility_id", body.facility_id);
  const { data: cards } = await q;

  const { data: facs } = await supabase.from("facility").select("id, display_name, llc_id");
  const facMap = new Map((facs ?? []).map((f: any) => [f.id, f]));

  const groups = new Map<string, { staff_id: string; llc_id: string; cards: any[] }>();
  for (const c of cards ?? []) {
    const f = facMap.get(c.facility_id); if (!f) continue;
    if (scope === "llc" && f.llc_id !== body.llc_id) continue;
    if (scope === "person" && body.llc_id && f.llc_id !== body.llc_id) continue;
    const k = `${c.staff_id}|${f.llc_id}`;
    if (!groups.has(k)) groups.set(k, { staff_id: c.staff_id, llc_id: f.llc_id, cards: [] });
    groups.get(k)!.cards.push(c);
  }

  const ready: any[] = [], blocked: any[] = [], already: any[] = [];
  for (const g of groups.values()) {
    const { data: st } = await supabase.from("staff").select("first_name, last_name, contact_email, email_bounced_at, email_bounce_reason").eq("id", g.staff_id).maybeSingle();
    const { data: sd } = await supabase.from("llc_sender").select("display_name, domain_verified, is_active").eq("llc_id", g.llc_id).maybeSingle();
    const name = `${st?.first_name ?? ""} ${st?.last_name ?? ""}`.trim();
    const unapproved = g.cards.filter((c) => c.status !== "approved");
    const { data: existing } = await supabase.from("timesheet_recap").select("id, status").eq("staff_id", g.staff_id).eq("llc_id", g.llc_id).eq("period_start", periodStart).eq("period_end", periodEnd).maybeSingle();

    const row = { staff_id: g.staff_id, llc_id: g.llc_id, name, llc: sd?.display_name ?? g.llc_id, days: g.cards.length };
    if (existing && existing.status === "sent") { already.push(row); continue; }
    if (!st?.contact_email) { blocked.push({ ...row, reason: "no email address" }); continue; }
    // A known-bouncing address is blocked for the SAME reason as a missing one —
    // the recap cannot arrive — but the reason is stated distinctly so whoever is
    // running the send knows the fix is the address, not the person. Queuing it
    // would burn a send and mark the recap 'sent' when nothing was delivered.
    if (st.email_bounced_at) { blocked.push({ ...row, reason: `email bouncing (${st.email_bounce_reason ?? "hard bounce"}) — fix the address on their profile` }); continue; }
    if (!sd?.is_active || !sd?.domain_verified) { blocked.push({ ...row, reason: "LLC domain not verified" }); continue; }
    if (unapproved.length) { blocked.push({ ...row, reason: `${unapproved.length} day(s) not yet approved`, unapproved_dates: unapproved.map((c) => c.work_date).sort() }); continue; }
    ready.push(row);
  }

  if (action === "preview")
    return json({ ok: true, period: { periodStart, periodEnd }, scope, ready_count: ready.length, ready, blocked_count: blocked.length, blocked, already_sent_count: already.length, already });

  if (action === "queue") {
    if (!ready.length) return json({ ok: false, error: "nothing_ready", blocked });
    const rows = ready.map((r) => ({ staff_id: r.staff_id, llc_id: r.llc_id, period_start: periodStart, period_end: periodEnd, status: "queued", sent_by: callerUserId }));
    const { error } = await supabase.from("timesheet_recap").upsert(rows, { onConflict: "staff_id,llc_id,period_start,period_end", ignoreDuplicates: true });
    if (error) return json({ ok: false, error: error.message }, 500);
    return json({ ok: true, queued: rows.length, blocked_count: blocked.length, blocked, note: "Recaps are queued and will be delivered over the next few minutes." });
  }

  return json({ ok: false, error: "unknown_action" }, 400);
});

async function buildRecap(supabase: any, staffId: string, llcId: string, periodStart: string, periodEnd: string) {
  const { data: st } = await supabase.from("staff").select("first_name, last_name, contact_email, pay_rate, email_bounced_at").eq("id", staffId).maybeSingle();
  const { data: sd } = await supabase.from("llc_sender").select("display_name, from_address, reply_to, brand_color, brand_button, brand_font, doc_noun").eq("llc_id", llcId).maybeSingle();
  if (!st?.contact_email || !sd?.from_address) return { ok: false, error: "missing staff email or sender" };
  // Re-checked at drain time, not just at preview: a recap can sit queued while a
  // bounce arrives in between. The caller marks the row status='failed' with this
  // reason, so it is visible rather than silently reported as sent.
  if (st.email_bounced_at) return { ok: false, error: "email bouncing — fix the address on their staff profile" };

  const { data: facs } = await supabase.from("facility").select("id, display_name, address").eq("llc_id", llcId);
  const facIds = (facs ?? []).map((f: any) => f.id);
  const facMap = new Map((facs ?? []).map((f: any) => [f.id, f]));

  const { data: cards } = await supabase.from("timecard")
    .select("work_date, facility_id, clock_in, clock_out, break1_out, break1_in, break2_out, break2_in, break3_out, break3_in, entry_source")
    .eq("staff_id", staffId).in("facility_id", facIds).gte("work_date", periodStart).lte("work_date", periodEnd);
  if (!cards?.length) return { ok: false, error: "no days worked at this LLC" };

  const byDate = new Map((cards ?? []).map((c: any) => [c.work_date, c]));
  const days: any[] = [];
  const officeDays: string[] = [];
  const d0 = new Date(`${periodStart}T12:00:00Z`), d1 = new Date(`${periodEnd}T12:00:00Z`);
  for (let d = new Date(d0); d <= d1; d.setUTCDate(d.getUTCDate() + 1)) {
    const key = d.toISOString().slice(0, 10);
    const c: any = byDate.get(key);
    if (c) {
      const brk = [[c.break1_out, c.break1_in], [c.break2_out, c.break2_in], [c.break3_out, c.break3_in]]
        .filter((p) => p[0] && p[1]).map((p) => `${hhmm(p[0])}–${hhmm(p[1])}`).join(" · ");
      const office = c.entry_source === "admin_manual";
      if (office) officeDays.push(dayLabel(key));
      days.push({ label: dayLabel(key), worked: true, office, shift: `${tOnly(c.clock_in)}–${tOnly(c.clock_out)}`, breaks: brk || "—" });
    } else days.push({ label: dayLabel(key), worked: false });
  }

  const perHome = new Map<string, { home: string; days: number; rate: number }>();
  for (const c of cards) {
    const { data: sra } = await supabase.from("staff_role_assignment").select("pay_rate").eq("staff_id", staffId).eq("facility_id", c.facility_id).eq("status", "active").maybeSingle();
    const rate = Number(sra?.pay_rate ?? st.pay_rate ?? 0);
    const f: any = facMap.get(c.facility_id);
    const k = c.facility_id;
    if (!perHome.has(k)) perHome.set(k, { home: f?.display_name ?? "", days: 0, rate });
    perHome.get(k)!.days += 1;
  }
  const pay = [...perHome.values()].map((p) => ({ home: p.home, days: p.days, amount: p.days * p.rate }));
  const total = pay.reduce((s, p) => s + p.amount, 0);
  const homeLine = [...new Set([...perHome.values()].map((p) => p.home))].join(" · ");

  return { ok: true, llc: sd.display_name, fromAddress: sd.from_address, replyTo: sd.reply_to || sd.from_address,
    docNoun: docNounOf(sd),
    email: st.contact_email, fullName: `${st.first_name} ${st.last_name}`.trim(), homeLine,
    brand: { color: sd.brand_color, button: sd.brand_button, font: sd.brand_font },
    periodLabel: `${shortDate(periodStart)} – ${shortDate(periodEnd)}, ${periodEnd.slice(0, 4)}`,
    days, officeDays, totalDays: cards.length, pay, total };
}
