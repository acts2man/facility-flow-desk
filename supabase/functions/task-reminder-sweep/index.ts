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
// APPOINTMENT TASKS (task_type 'appointment_prep' and 'appointment_followup', created by
// public.appointment_task_sync from a resident_transportation row) are NEVER reminded or
// escalated here either. Two tasks exist for every appointment from the moment it is entered,
// so the day-before task can sit open for weeks before it is due; reminding on it, and then
// every second day after, would add 8-16 e-mails a week to the very run that sent 44-59 on
// 2026-12-08. The tasks carry no system_alert, so nothing else e-mails them: she sees them in
// her own queue. See SKIP_SWEEP_TASK_TYPES below and docs/APPOINTMENT_OVERSEER_TASKS.md.
//
// ONE EMAIL PER PERSON PER RUN, COUNTS ONLY (owner rule 2026-12-31). Every task that is due a reminder or an escalation
// today is grouped by recipient and sent as one general sentence ("You have 3 tasks overdue and 2 tasks due today.
// Open the CRM."). No title, home, name or "done when" leaves the CRM. Overdue and due today are the person's own open
// totals, so the numbers match their Tasks page. The day rules and the per-task bookkeeping (in-app alert,
// reminder_stage / last_reminder_at, task_event) are as before. An email that fails to send stamps nothing, so the next
// run tries again. crm-send-messages also queues the same sentence for the person's phone.
//
// FAILED-SEND LOG (table task_sweep_send_failure): each email that fails to send is recorded with who it was for and the
// scrubbed error text, under kind 'walkthrough_digest' (the table's existing name for a combined email). It only records;
// a failed log insert never stops the sweep.
//
// SAFETY: at most MAX_EMAILS_PER_RUN emails per run (a body field may only LOWER it). A
// reminder or escalation that would go over the cap is skipped whole (no alert, no stamp), so
// the next run retries it. dry_run:true sends and writes nothing; with dry_run a request may
// also pass as_of:"YYYY-MM-DD" to see what a later day would send (ignored on a real run).
//
// This function is declared in supabase/config.toml, so a merge to main deploys it.
import { createClient } from "npm:@supabase/supabase-js@2";
import { countsSubject, privateTaskMail } from "../_shared/privateTaskEmail.ts";

const cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, content-type" };
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...cors, "Content-Type": "application/json" } });

const FROM_EMAIL = "support@sacseniorcarecrm.com";
// Recurring-task cadences the sweep reminds (on work days). 'work_day' is not
// here on purpose: daily copies get no sweep reminders.
const REMINDED_CADENCES = new Set(["weekly", "every_other_week", "monthly_first_work_day", "monthly_day"]);
// Task types the sweep never reminds or escalates (no email, no alert, no update).
const SKIP_SWEEP_TASK_TYPES = new Set<string>(["past_due_timesheets", "birthday_heads_up", "appointment_prep", "appointment_followup"]);
// Never more than this many emails in one run.
// MEASURED 2026-12-23: after exactly 30 crm-send-messages calls inside ONE invocation, every further
// sb.functions.invoke call failed at once with "Failed to send a request to the Edge Function" (30 calls got through
// on each of Dec 18, 21 and 22; the rest never reached crm-send-messages). So one run stays under that ceiling
// (25) and the rest is HELD (recorded as "deferred", sent first by the next run). Several cron runs a day
// (task-reminder-sweep-daily and its -2 .. -5 siblings) carry the overflow; a task already reminded today is skipped.
const MAX_EMAILS_PER_RUN = 25;
const DEFERRED_EVENT = "reminder_deferred";
const DEFERRED_MAX_AGE_DAYS = 7; // a deferral older than this is ignored (the normal day rules apply again)
const SWEEP_ISSUE_ALERT = "task_sweep_issue";
const SWEEP_ISSUE_ROLE = "app_manager"; // the owner seat; the alert is in-app only, never emailed
const FROM_NAME = "Sacramento Senior Care — Tasks";
const REPLY_TO = "support@inbox.sacseniorcarecrm.com";

const laDate = (d: Date) => { const p = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(d); const g = (t: string) => p.find(x => x.type === t)?.value ?? "01"; return `${g("year")}-${g("month")}-${g("day")}`; };
const dayDiff = (a: string, b: string) => Math.round((Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`)) / 86400000);
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;

type DueItem = { id: string; title: string; d: number; stage: string };

const isReminderDay = (p: string, d: number) => p === "high" ? (d === -3 || d === -1 || d >= 0) : p === "low" ? (d >= 0 && d % 3 === 0) : (d >= -2 && d % 2 === 0);
const stageFor = (d: number) => d <= -3 ? "t_minus_3" : d === -2 ? "t_minus_2" : d === -1 ? "t_minus_1" : d === 0 ? "due" : "overdue";
const escalateAt = (p: string) => p === "high" ? 1 : p === "low" ? 5 : 3;

// ── send-failure log (table task_sweep_send_failure) ─────────────────────────────────────────
// Every email that fails to send is recorded: who it was for and why. It only RECORDS; who is emailed,
// what is retried and what is stamped "reminded" are decided elsewhere.
const SEND_FAILURE_TABLE = "task_sweep_send_failure";
const ERROR_TEXT_MAX = 500;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// The reason only, never a body, token, key or address: bearer values, JWTs, key-looking prefixes, long opaque strings (a UUID is
// kept: it is an id, not a secret) and e-mail addresses are replaced, then the text is cut to ERROR_TEXT_MAX.
const scrubErrorText = (raw: unknown): string => {
  const t = String(raw ?? "")
    .replace(/\s+/g, " ")
    .replace(/Bearer\s+\S+/gi, "Bearer [redacted]")
    .replace(/eyJ[A-Za-z0-9_-]{8,}(?:\.[A-Za-z0-9_-]+){0,2}/g, "[redacted]")
    .replace(/\b(?:sk|pk|rk|re|key|token|secret)[_-][A-Za-z0-9_-]{12,}/gi, "[redacted]")
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/g, "[email]")
    .replace(/[A-Za-z0-9_-]{32,}/g, (m) => (UUID_RE.test(m) ? m : "[redacted]"))
    .trim();
  return (t || "unknown error").slice(0, ERROR_TEXT_MAX);
};

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  let opts: any = {};
  try { opts = await req.json(); } catch { /* bare cron call */ }

  const CRON_TOKEN = Deno.env.get("CRON_TOKEN");
  if (!CRON_TOKEN) return json({ ok: false, error: "server_misconfigured_no_cron_token" }, 500);
  if (opts?.cron_token !== CRON_TOKEN) return json({ ok: false, error: "unauthorized" }, 401);
  const dryRun = opts?.dry_run === true;
  // A dry run may ask "what would a later day send?". A real run never honours as_of.
  const asOf = dryRun && typeof opts?.as_of === "string" && /^\d{4}-\d{2}-\d{2}$/.test(opts.as_of) ? opts.as_of : null;
  // The email cap can only be LOWERED by a request, never raised above the constant.
  const emailCap = Number.isInteger(opts?.max_emails) && opts.max_emails >= 0 ? Math.min(opts.max_emails, MAX_EMAILS_PER_RUN) : MAX_EMAILS_PER_RUN;

  const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const now = new Date(), nowIso = now.toISOString(), today = asOf ?? laDate(now);

  const { data: tasks, error } = await sb.from("task")
    .select("id, title, due_date, priority, status, assigned_to, assigned_by, reviewer_id, reminder_stage, last_reminder_at, escalated_at, escalated_to, task_type, source_entity_id")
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

  // Reminders an earlier run had to hold back (email cap) are still owed. A task is "deferred" while it
  // has a reminder_deferred event from the last few days and no reminder has gone out since that event.
  const deferredSet = new Set<string>();
  const deferredDayOf = new Map<string, string>(); // task id -> Pacific day of its newest deferral
  let deferredError: string | null = null;
  {
    // Rows exist only on days the cap was hit, so reading them all is small; age is filtered below.
    const newest = new Map<string, number>();
    try {
      const { data: dv, error: dErr } = await sb.from("task_event").select("task_id, created_at").eq("event", DEFERRED_EVENT);
      if (dErr) deferredError = dErr.message;
      for (const e of (Array.isArray(dv) ? dv : []) as any[]) {
        const at = Date.parse(e.created_at);
        if (Number.isFinite(at) && at > (newest.get(String(e.task_id)) ?? 0)) newest.set(String(e.task_id), at);
      }
    } catch (e) { deferredError = String(e); }
    for (const t of ((tasks ?? []) as any[])) {
      const at = newest.get(String(t.id));
      if (at === undefined) continue;
      const day = laDate(new Date(at));
      deferredDayOf.set(t.id, day);
      const age = dayDiff(today, day);
      const remindedSince = t.last_reminder_at && Date.parse(t.last_reminder_at) >= at;
      if (age >= 0 && age <= DEFERRED_MAX_AGE_DAYS && !remindedSince) deferredSet.add(t.id);
    }
  }

  const pCache = new Map<string, { email: string | null; active: boolean }>();

  const profile = async (id: string) => {
    if (pCache.has(id)) return pCache.get(id)!;
    let out = { email: null as string | null, active: false };
    try {
      const { data } = await sb.from("user_profile").select("email, is_active").eq("id", id).maybeSingle();
      // an inactive login gets no reminder email (crm-send-messages also refuses it)
      if (data && data.is_active === true) out = { active: true, email: data.email ?? null };
    } catch (_) {}
    pCache.set(id, out); return out;
  };

  const ensureAlert = async (o: any) => {
    // no in-app alert for a login that is turned off
    try { if (o.assignedTo && !(await profile(String(o.assignedTo))).active) return; } catch (_) {}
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
  let emailsPlanned = 0, capped = 0, sendFailed = 0, deferredNow = 0;
  const deferErrors: string[] = [];
  let failuresLogged = 0;
  const failureLogErrors: string[] = [];

  // Record that the cap cut these reminders, so the next run sends them first even if it is not their usual day.
  // Once per task per day (a repeat run the same day adds nothing). Dry runs write nothing.
  const deferTasks = async (ids: string[]) => {
    const fresh = ids.filter((id) => deferredDayOf.get(id) !== today || !deferredSet.has(id));
    deferredNow += ids.length;
    if (dryRun) return;
    for (let k = 0; k < fresh.length; k += 40) {
      const { error: eErr } = await sb.from("task_event").insert(fresh.slice(k, k + 40).map((id) => ({ task_id: id, event: DEFERRED_EVENT, actor_id: null, detail: `email limit reached on ${today}; reminder held for the next run` })));
      if (eErr) deferErrors.push(eErr.message);
    }
  };

  // Record one failed email BEFORE the sweep moves on. Its own try/catch: if this insert fails (table missing, database down) the
  // sweep carries on exactly as before and the existing alert still fires. Dry runs send nothing, so they write nothing.
  const logSendFailure = async (recipientId: string, reason: string) => {
    if (dryRun) return;
    try {
      const { error: lErr } = await sb.from(SEND_FAILURE_TABLE).insert({ run_at: nowIso, kind: "walkthrough_digest", task_id: null, recipient_user_id: recipientId, error_text: scrubErrorText(reason) });
      if (lErr) failureLogErrors.push(String(lErr.message ?? lErr)); else failuresLogged++;
    } catch (e) { failureLogErrors.push(String(e)); }
  };

  // One email through crm-send-messages. Returns null on success, else the reason.
  const sendDigest = async (threadKey: string, to: string, subject: string, text: string, html: string): Promise<string | null> => {
    let threadId: string | null = null;
    try {
      const { data: ex } = await sb.from("communication_thread").select("id").eq("external_thread_key", threadKey).maybeSingle();
      if (ex?.id) threadId = ex.id;
      else { const { data: cr } = await sb.from("communication_thread").insert({ external_thread_key: threadKey, inbox_type: "task", source_channel: "system", subject, status: "open", last_message_at: nowIso }).select("id").maybeSingle(); threadId = cr?.id ?? null; }
    } catch (_) {}
    try {
      const { data, error: sendErr } = await sb.functions.invoke("crm-send-messages", { body: {
        type: "email", to_email: to, from_email: FROM_EMAIL, from_display_name: FROM_NAME,
        reply_to_email: REPLY_TO, thread_id: threadId || undefined, conversation_id: threadId || undefined,
        subject, text, body_html: html,
        bypass_sandbox: true, // internal staff notification — never sandbox-redirect
      } });
      // crm-send-messages reports most refusals as a 200 with an `error` field.
      if (sendErr) return String((sendErr as any).message ?? sendErr);
      if (data && (data as any).error) return String((data as any).error);
      return null;
    } catch (e) { return String(e); }
  };

  // ── Group everything by the person it goes to ──
  type Group = { rem: DueItem[]; esc: DueItem[]; def: number };
  const groups = new Map<string, Group>();
  const group = (uid: string) => { let g = groups.get(uid); if (!g) { g = { rem: [], esc: [], def: 0 }; groups.set(uid, g); } return g; };
  // The person's own open tasks that are late or due today, whether or not today is a reminder day for each of them.
  const totals = new Map<string, { overdue: number; dueToday: number }>();
  for (const t of (tasks ?? []) as any[]) {
    if (t.task_type && SKIP_SWEEP_TASK_TYPES.has(t.task_type)) { skipped++; continue; }
    const d = t.due_date ? dayDiff(today, t.due_date) : null; // days past due (negative = days before)
    if (d !== null && d >= 0 && t.assigned_to) {
      const c = totals.get(t.assigned_to) ?? { overdue: 0, dueToday: 0 };
      if (d > 0) c.overdue++; else c.dueToday++;
      totals.set(t.assigned_to, c);
    }
    if (t.task_type === "recurring_task") {
      const cadence = cadenceByOcc.get(String(t.source_entity_id)) ?? "";
      if (recurringError || !todayIsWorkDay || !REMINDED_CADENCES.has(cadence)) { recurringSkipped++; continue; }
    }
    if (d === null) { skipped++; continue; }
    const prio = t.priority || "normal";
    const item: DueItem = { id: t.id, title: t.title || "Task", d, stage: stageFor(d) };
    if ((isReminderDay(prio, d) || deferredSet.has(t.id)) && t.assigned_to) {
      const firedToday = t.last_reminder_at && laDate(new Date(t.last_reminder_at)) === today && t.reminder_stage === item.stage;
      if (firedToday) skipped++; else { const g = group(t.assigned_to); g.rem.push(item); if (deferredSet.has(t.id)) g.def++; }
    }
    if (d >= escalateAt(prio) && !t.escalated_at) {
      const target = t.reviewer_id || t.assigned_by;
      if (target) group(target).esc.push(item);
    }
  }

  // ── One email per person. Anyone an earlier run held back goes first, then the longest lists ──
  const order = [...groups.entries()].sort((a, b) => (b[1].def > 0 ? 1 : 0) - (a[1].def > 0 ? 1 : 0) || (b[1].rem.length + b[1].esc.length) - (a[1].rem.length + a[1].esc.length) || a[0].localeCompare(b[0]));
  for (const [uid, { rem, esc }] of order) {
    const rec = await profile(uid);
    const own = rem.length ? totals.get(uid) : undefined; // only an escalation today: say only that
    const mail = privateTaskMail(countsSubject({ overdue: own?.overdue, dueToday: own?.dueToday, dueSoon: rem.filter((i) => i.d < 0).length, followUp: esc.length }));
    const entry: any = { kind: "summary", user_id: uid, to: rec.email, subject: mail.subject, reminder_tasks: rem.length, escalation_tasks: esc.length };
    if (rec.email && emailsPlanned >= emailCap) {
      capped++;
      await deferTasks(rem.map((i) => i.id)); // escalations need no marker: they are tried again every run
      results.push({ ...entry, capped: true, deferred_tasks: rem.length });
      continue;
    }
    if (rec.email) emailsPlanned++;
    if (dryRun) { results.push({ ...entry, would_send: !!rec.email, body: mail.text }); reminders += rem.length; escalations += esc.length; continue; }

    if (rec.email) {
      const failure = await sendDigest(`task_digest_${uid}_${today}`, rec.email, mail.subject, mail.text, mail.html);
      if (failure) { sendFailed++; await logSendFailure(uid, failure); results.push({ ...entry, sent: false, error: failure }); continue; } // nothing stamped: the next run retries
    }
    // Per-task bookkeeping. The in-app alerts keep the titles: they are inside the CRM.
    for (const i of rem) {
      const lead = i.d > 0 ? "This task is overdue." : i.d === 0 ? "This task is due today." : "A heads-up on an upcoming task.";
      await ensureAlert({ taskId: i.id, alertType: i.d > 0 ? "task_overdue" : "task_reminder", severity: i.d >= 0 ? "warning" : "info", assignedTo: uid,
        title: i.d > 0 ? `Overdue task: ${i.title}` : i.d === 0 ? `Due today: ${i.title}` : `Upcoming task: ${i.title}`, description: lead, contextKey: `task_reminder_${i.id}` });
    }
    for (const i of esc) {
      await ensureAlert({ taskId: i.id, alertType: "task_escalated", severity: "critical", assignedTo: uid, title: `Escalated (overdue): ${i.title}`,
        description: "A task you review or assigned is overdue and has not been completed.", contextKey: `task_escalated_${i.id}` });
    }
    const stampErrors: string[] = [];
    const byStage = new Map<string, DueItem[]>();
    for (const i of rem) byStage.set(i.stage, [...(byStage.get(i.stage) ?? []), i]);
    for (const [stage, items] of byStage) {
      for (let k = 0; k < items.length; k += 40) {
        const chunk = items.slice(k, k + 40);
        const { error: uErr } = await sb.from("task").update({ reminder_stage: stage, last_reminder_at: nowIso }).in("id", chunk.map((i) => i.id));
        if (uErr) stampErrors.push(uErr.message);
        await sb.from("task_event").insert(chunk.map((i) => ({ task_id: i.id, event: "reminded", actor_id: null, detail: `stage=${stage} (${i.d > 0 ? `${i.d}d overdue` : i.d === 0 ? "due today" : `${-i.d}d before due`}) in summary email` })));
      }
    }
    for (let k = 0; k < esc.length; k += 40) {
      const chunk = esc.slice(k, k + 40);
      const { error: uErr } = await sb.from("task").update({ escalated_to: uid, escalated_at: nowIso }).in("id", chunk.map((i) => i.id));
      if (uErr) stampErrors.push(uErr.message);
      await sb.from("task_event").insert(chunk.map((i) => ({ task_id: i.id, event: "escalated", actor_id: null, detail: `to=${uid} at ${i.d}d overdue (summary email)` })));
    }
    reminders += rem.length; escalations += esc.length;
    results.push({ ...entry, sent: !!rec.email, stamped_tasks: rem.length + esc.length, stamp_errors: stampErrors.length ? stampErrors : undefined });
  }

  // One in-app alert for the owner seat when anything failed or was held back. No email, no task.
  // Counts only (no names). One open alert per Pacific day: a repeat run the same day updates it.
  const problems = sendFailed > 0 || capped > 0 || deferErrors.length > 0;
  let issueAlert: string | null = null;
  if (problems) {
    if (dryRun) issueAlert = "would_write";
    else {
      const parts: string[] = [];
      if (sendFailed) parts.push(`${plural(sendFailed, "email")} failed to send (tried again on the next run). See ${SEND_FAILURE_TABLE} for who and why`);
      if (failureLogErrors.length) parts.push(`${plural(failureLogErrors.length, "failure")} could not be written to ${SEND_FAILURE_TABLE}`);
      if (capped) parts.push(`${plural(capped, "email")} held back by the ${emailCap}-email limit (the reminders go out first on the next run)`);
      if (deferErrors.length) parts.push("held-back reminders could not be recorded, so they follow the normal day rules");
      const fields = {
        alert_type: SWEEP_ISSUE_ALERT, alert_domain: "task", severity: sendFailed > 0 ? "critical" : "warning",
        title: `Task reminders: ${sendFailed ? `${plural(sendFailed, "email")} failed` : ""}${sendFailed && capped ? ", " : ""}${capped ? `${plural(capped, "email")} held back` : ""}`.replace(/: $/, ": check the sweep"),
        description: `The ${today} task reminder run: ${parts.join("; ")}.`,
        assigned_role: SWEEP_ISSUE_ROLE, notify_roles: [SWEEP_ISSUE_ROLE], promotable: false, triggered_at: nowIso,
      };
      try {
        const key = `${SWEEP_ISSUE_ALERT}_${today}`;
        const { data: ex } = await sb.from("system_alert").select("id").eq("context_key", key).is("resolved_at", null).limit(1);
        const { error: aErr } = Array.isArray(ex) && ex.length
          ? await sb.from("system_alert").update(fields).eq("id", ex[0].id)
          : await sb.from("system_alert").insert({ ...fields, context_key: key, triggered_by_action: "task_reminder_sweep", escalation_status: "none" });
        issueAlert = aErr ? `failed: ${aErr.message}` : "written";
      } catch (e) { issueAlert = `failed: ${String(e)}`; }
    }
  }

  return json({ ok: true, dry_run: dryRun, as_of: asOf, today, considered: tasks?.length ?? 0, reminders, escalations, skipped,
                recurring_skipped: recurringSkipped, recurring_error: recurringError,
                emails: emailsPlanned, email_cap: emailCap, capped, send_failed: sendFailed,
                deferred: deferredNow, deferred_from_earlier_runs: deferredSet.size, deferred_error: deferredError, defer_errors: deferErrors.length ? deferErrors : undefined,
                send_failures_logged: failuresLogged, send_failure_log_errors: failureLogErrors.length ? failureLogErrors : undefined,
                problems, issue_alert: issueAlert, results });
});
