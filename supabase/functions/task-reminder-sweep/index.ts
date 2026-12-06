// Task Module — daily reminder + escalation sweep.
// Scheduled via pg_cron. verify_jwt=false; authenticates on CRON_TOKEN from an
// env secret, never hardcoded. Email goes through crm-send-messages with
// bypass_sandbox:true — task mail is INTERNAL staff notification and must reach
// the real person even while the billing sandbox is armed.
//
// RECURRING TASKS (task_type 'recurring_task', created by
// public.generate_recurring_tasks) follow two extra rules; every other task
// type is handled exactly as before:
//   • no reminder and no escalation on a weekend or a day in public.holidays;
//   • copies of a DAILY template (cadence 'work_day') get no sweep reminder or
//     escalation at all — the morning digest is their only email, and the
//     generator replaces an unfinished copy the next work day;
//   • only the cadences in REMINDED_CADENCES are reminded (weekly,
//     every_other_week, monthly_first_work_day, monthly_day). A copy whose
//     cadence is missing or not on that list is skipped, so a new cadence gets
//     no reminders until it is added here on purpose.
// If the recurring lookups fail, recurring tasks are skipped for the run (never
// reminded by mistake) and the error is returned; other tasks are unaffected.
//
// PAST-DUE TIME-REPORT TASKS (task_type 'past_due_timesheets', created by
// public.generate_past_due_timesheet_tasks) are NEVER reminded or escalated
// here: the task itself is the morning message, a new one replaces it the next
// weekday, and an "Overdue" email over a weekend would be noise. See
// SKIP_SWEEP_TASK_TYPES below.
//
// BIRTHDAY HEADS-UP TASKS (task_type 'birthday_heads_up', created by
// public.generate_birthday_heads_up_tasks) are NEVER reminded or escalated here
// either: the heads-up is itself the notice and there is nothing to chase, and a
// reminder would write a system_alert (readable by every signed-in login).
//
// Version 54 (not deployed until someone deploys it by hand): production function
// version 53 (read 2026-12-04) plus the SKIP_SWEEP_TASK_TYPES set and the check
// at the top of the loop.
import { createClient } from "npm:@supabase/supabase-js@2";

const cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, content-type" };
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...cors, "Content-Type": "application/json" } });

const FROM_EMAIL = "support@sacseniorcarecrm.com";
// Recurring-task cadences the sweep reminds (on work days). 'work_day' is not
// here on purpose: daily copies get no sweep reminders.
const REMINDED_CADENCES = new Set(["weekly", "every_other_week", "monthly_first_work_day", "monthly_day"]);
// Task types the sweep never reminds or escalates (no email, no alert, no update).
const SKIP_SWEEP_TASK_TYPES = new Set<string>(["past_due_timesheets", "birthday_heads_up"]);
const FROM_NAME = "Sacramento Senior Care — Tasks";
const REPLY_TO = "support@inbox.sacseniorcarecrm.com";
const APP = "https://sacseniorcarecrm.com";

const esc = (s: unknown) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const link = (id: string) => `${APP}/tasks?task=${id}`;

// Escape, then turn any bare http(s) URL into a real clickable anchor. The
// plain-text part of the email keeps the raw URL, so both halves work.
const htmlLine = (l: string) =>
  esc(l).replace(
    /(https?:\/\/[^\s<]+)/g,
    '<a href="$1" style="color:#2563eb;text-decoration:underline">$1</a>',
  );
const linesToHtml = (lines: string[]) => lines.map((l) => `<p>${htmlLine(l)}</p>`).join("\n");

const laDate = (d: Date) => { const p = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(d); const g = (t: string) => p.find(x => x.type === t)?.value ?? "01"; return `${g("year")}-${g("month")}-${g("day")}`; };
const dayDiff = (a: string, b: string) => Math.round((Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`)) / 86400000);
const fmtDue = (s: string | null) => s ? new Intl.DateTimeFormat("en-US", { timeZone: "America/Los_Angeles", weekday: "short", month: "short", day: "numeric", year: "numeric" }).format(new Date(`${s}T12:00:00-07:00`)) : "no due date";

const isReminderDay = (p: string, d: number) => p === "high" ? (d === -3 || d === -1 || d >= 0) : p === "low" ? (d >= 0 && d % 3 === 0) : (d >= -2 && d % 2 === 0);
const stageFor = (d: number) => d <= -3 ? "t_minus_3" : d === -2 ? "t_minus_2" : d === -1 ? "t_minus_1" : d === 0 ? "due" : "overdue";
const escalateAt = (p: string) => p === "high" ? 1 : p === "low" ? 5 : 3;

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  let opts: any = {};
  try { opts = await req.json(); } catch { /* bare cron call */ }

  const CRON_TOKEN = Deno.env.get("CRON_TOKEN");
  if (!CRON_TOKEN) return json({ ok: false, error: "server_misconfigured_no_cron_token" }, 500);
  if (opts?.cron_token !== CRON_TOKEN) return json({ ok: false, error: "unauthorized" }, 401);
  const dryRun = opts?.dry_run === true;

  const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const now = new Date(), nowIso = now.toISOString(), today = laDate(now);

  const { data: tasks, error } = await sb.from("task")
    .select("id, title, acceptance_criteria, due_date, priority, status, assigned_to, assigned_by, reviewer_id, reminder_stage, last_reminder_at, escalated_at, escalated_to, task_type, source_entity_id")
    .in("status", ["pending", "rework"]);
  if (error) return json({ ok: false, error: error.message }, 500);

  // Recurring tasks only: is today a work day, and which template cadence does
  // each open copy come from? Looked up only when a recurring copy is open.
  const occIds = [...new Set(((tasks ?? []) as any[])
    .filter((t) => t.task_type === "recurring_task" && t.source_entity_id)
    .map((t) => String(t.source_entity_id)))];
  const cadenceByOcc = new Map<string, string>();
  let todayIsWorkDay = true;
  let recurringError: string | null = null;
  if (occIds.length) {
    const dow = new Date(`${today}T12:00:00Z`).getUTCDay(); // 0 = Sunday … 6 = Saturday
    const { data: hol, error: hErr } = await sb.from("holidays").select("holiday_date").eq("holiday_date", today);
    const { data: occ, error: oErr } = await sb.from("recurring_task_occurrence")
      .select("id, template:template_id(cadence)").in("id", occIds);
    if (hErr || oErr) recurringError = (hErr ?? oErr)!.message;
    todayIsWorkDay = dow >= 1 && dow <= 5 && !(hol ?? []).length;
    for (const o of (occ ?? []) as any[]) cadenceByOcc.set(String(o.id), o.template?.cadence ?? "");
  }

  const pCache = new Map<string, { email: string | null; first: string | null }>();
  const tCache = new Map<string, string | null>();

  const profile = async (id: string) => {
    if (pCache.has(id)) return pCache.get(id)!;
    let out = { email: null as string | null, first: null as string | null };
    try {
      const { data } = await sb.from("user_profile").select("email, first_name, display_name").eq("id", id).maybeSingle();
      if (data) out = { email: data.email ?? null, first: data.first_name || (data.display_name ? String(data.display_name).split(" ")[0] : null) || (data.email ? String(data.email).split("@")[0] : null) };
    } catch (_) {}
    pCache.set(id, out); return out;
  };

  const threadFor = async (t: any) => {
    if (tCache.has(t.id)) return tCache.get(t.id)!;
    const key = `task_${t.id}`; let id: string | null = null;
    try {
      const { data: ex } = await sb.from("communication_thread").select("id").eq("external_thread_key", key).maybeSingle();
      if (ex?.id) id = ex.id;
      else { const { data: cr } = await sb.from("communication_thread").insert({ external_thread_key: key, inbox_type: "task", source_channel: "system", subject: t.title || "Task", status: "open", last_message_at: nowIso }).select("id").maybeSingle(); id = cr?.id ?? null; }
    } catch (_) {}
    tCache.set(t.id, id); return id;
  };

  const sendEmail = async (t: any, to: string, subject: string, lines: string[]) => {
    const threadId = await threadFor(t);
    await sb.functions.invoke("crm-send-messages", { body: {
      type: "email", to_email: to, from_email: FROM_EMAIL, from_display_name: FROM_NAME,
      reply_to_email: REPLY_TO, thread_id: threadId || undefined, conversation_id: threadId || undefined,
      subject, text: lines.join("\n\n"), body_html: linesToHtml(lines),
      bypass_sandbox: true, // internal staff notification — never sandbox-redirect
    } });
  };

  const ensureAlert = async (o: any) => {
    const { data: ex } = await sb.from("system_alert").select("id").eq("context_key", o.contextKey).is("resolved_at", null).limit(1);
    if (Array.isArray(ex) && ex.length) {
      await sb.from("system_alert").update({ alert_type: o.alertType, title: o.title, description: o.description, triggered_at: nowIso, severity: o.severity }).eq("id", ex[0].id);
      return;
    }
    await sb.from("system_alert").insert({
      alert_type: o.alertType, alert_domain: "task", severity: o.severity,
      assigned_to_user_id: String(o.assignedTo), title: o.title, description: o.description,
      action_url: `/tasks?task=${o.taskId}`, context_key: o.contextKey,
      source_entity_type: "task", source_entity_id: o.taskId,
      triggered_at: nowIso, triggered_by_action: "task_reminder_sweep", escalation_status: "none",
    });
  };

  const results: any[] = [];
  let reminders = 0, escalations = 0, skipped = 0, recurringSkipped = 0;

  for (const t of (tasks ?? []) as any[]) {
    if (t.task_type && SKIP_SWEEP_TASK_TYPES.has(t.task_type)) { skipped++; continue; }
    if (t.task_type === "recurring_task") {
      const cadence = cadenceByOcc.get(String(t.source_entity_id)) ?? "";
      if (recurringError || !todayIsWorkDay || !REMINDED_CADENCES.has(cadence)) { recurringSkipped++; continue; }
    }
    if (!t.due_date) { skipped++; continue; }
    const d = dayDiff(today, t.due_date);
    const prio = t.priority || "normal";

    if (isReminderDay(prio, d) && t.assigned_to) {
      const stage = stageFor(d);
      const firedToday = t.last_reminder_at && laDate(new Date(t.last_reminder_at)) === today && t.reminder_stage === stage;
      if (firedToday) skipped++;
      else {
        const due = fmtDue(t.due_date), title = t.title || "Task";
        const doneWhen = (t.acceptance_criteria || "").trim() || "(no acceptance criteria specified)";
        let subject: string, alertTitle: string, sev: string, lines: string[];
        if (d > 0) { subject = `Overdue: ${title} — was due ${due}`; alertTitle = `Overdue task: ${title}`; sev = "warning"; lines = ["This task is overdue.", `Task: ${title}`, `Done when: ${doneWhen}`, `Was due: ${due}`, `Open it here: ${link(t.id)}`]; }
        else if (d === 0) { subject = `Due today: ${title}`; alertTitle = `Due today: ${title}`; sev = "warning"; lines = ["This task is due today.", `Task: ${title}`, `Done when: ${doneWhen}`, `Due: ${due}`, `Open it here: ${link(t.id)}`]; }
        else { subject = `Reminder: ${title} — due ${due}`; alertTitle = `Upcoming task: ${title}`; sev = "info"; lines = ["A heads-up on an upcoming task.", `Task: ${title}`, `Done when: ${doneWhen}`, `Due: ${due}`, `Open it here: ${link(t.id)}`]; }
        const rec = await profile(t.assigned_to);
        if (dryRun) results.push({ task_id: t.id, kind: "reminder", stage, d, to: rec.email, subject, would_send: !!rec.email });
        else {
          await ensureAlert({ taskId: t.id, alertType: d > 0 ? "task_overdue" : "task_reminder", severity: sev, assignedTo: t.assigned_to, title: alertTitle, description: lines[0], contextKey: `task_reminder_${t.id}` });
          if (rec.email) await sendEmail(t, rec.email, subject, [`Hi ${rec.first || "there"},`, ...lines]);
          await sb.from("task").update({ reminder_stage: stage, last_reminder_at: nowIso }).eq("id", t.id);
          await sb.from("task_event").insert({ task_id: t.id, event: "reminded", actor_id: null, detail: `stage=${stage} (${d > 0 ? `${d}d overdue` : d === 0 ? "due today" : `${-d}d before due`})` });
          results.push({ task_id: t.id, kind: "reminder", stage, d, to: rec.email, subject, sent: true });
        }
        reminders++;
      }
    }

    if (d >= escalateAt(prio) && !t.escalated_at) {
      const target = t.reviewer_id || t.assigned_by;
      if (target) {
        const due = fmtDue(t.due_date), title = t.title || "Task";
        const who = t.assigned_to ? (await profile(t.assigned_to)).first || "the assignee" : "the assignee";
        const rec = await profile(target);
        const subject = `Escalation: ${title} is overdue`;
        const lines = ["A task you review or assigned is overdue and has not been completed.", `Task: ${title}`, `Assignee: ${who}`, `Was due: ${due} (${d} day${d === 1 ? "" : "s"} overdue)`, `Open it here: ${link(t.id)}`];
        if (dryRun) results.push({ task_id: t.id, kind: "escalation", to: rec.email, target, subject, would_send: !!rec.email });
        else {
          await ensureAlert({ taskId: t.id, alertType: "task_escalated", severity: "critical", assignedTo: target, title: `Escalated (overdue): ${title}`, description: lines[0], contextKey: `task_escalated_${t.id}` });
          if (rec.email) await sendEmail(t, rec.email, subject, [`Hi ${rec.first || "there"},`, ...lines]);
          await sb.from("task").update({ escalated_to: target, escalated_at: nowIso }).eq("id", t.id);
          await sb.from("task_event").insert({ task_id: t.id, event: "escalated", actor_id: null, detail: `to=${target} at ${d}d overdue` });
          results.push({ task_id: t.id, kind: "escalation", to: rec.email, target, subject, sent: true });
        }
        escalations++;
      }
    }
  }

  return json({ ok: true, dry_run: dryRun, considered: tasks?.length ?? 0, reminders, escalations, skipped,
                recurring_skipped: recurringSkipped, recurring_error: recurringError, results });
});
