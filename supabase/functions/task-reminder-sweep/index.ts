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
// WALKTHROUGH TASKS (task_type 'walkthrough_item') are created in bulk (one per checklist
// item), so a person can hold 79 of them. They are NOT emailed one by one: every walkthrough
// task that is due a reminder (or an escalation) today is grouped into ONE summary email per
// recipient. Same day rules, same per-task bookkeeping (alert, reminder_stage /
// last_reminder_at, task_event) as every other type; only the email is combined. A summary
// that fails to send stamps nothing, so the next run tries again. Every other task type is
// handled exactly as before.
//
// FAILED-SEND LOG (table task_sweep_send_failure): each email that fails to send (single-task reminder, walkthrough summary,
// escalation) is recorded with who it was for, the task and the scrubbed error text. It only records; who is emailed, what is
// retried and what is stamped "reminded" are unchanged, and a failed log insert never stops the sweep.
// VERSION NOTE (live read 2026-12-11): the deployed function IS version 54 (deployed by hand). Any note below that says 54 is not
// deployed predates that. This file is main's copy plus the failed-send log, and has no version number until it is deployed.
//
// SAFETY: at most MAX_EMAILS_PER_RUN emails per run (a body field may only LOWER it). A
// reminder or escalation that would go over the cap is skipped whole (no alert, no stamp), so
// the next run retries it. dry_run:true sends and writes nothing; with dry_run a request may
// also pass as_of:"YYYY-MM-DD" to see what a later day would send (ignored on a real run).
//
// Version 55 (not deployed until someone deploys it by hand). Version 54 IS live (deployed
// 2026-12-08 17:10 UTC, after the last commit to this file that day): v53 plus the
// SKIP_SWEEP_TASK_TYPES set and the check at the top of the loop, plus the walkthrough summary
// email, the email cap and as_of. v55 adds the two appointment task types to that skip set and
// changes nothing else. Deploy it BEFORE the overseer_rule switch appointment_tasks_enabled is
// turned on.
import { createClient } from "npm:@supabase/supabase-js@2";

// Scheduler-token compare. INLINED (not imported) on purpose: this function is hand-deployed as ONE file and a test loads it
// from a temp folder. It must stay byte-for-byte the same function as _shared/cronToken.ts (a test compares the two bodies).
function cronTokenMatches(presented: unknown, secret: string | undefined | null): boolean {
  if (typeof secret !== "string" || secret === "") return false;
  if (typeof presented !== "string" || presented === "") return false;
  const n = Math.max(presented.length, secret.length);
  let diff = presented.length ^ secret.length;
  for (let i = 0; i < n; i++) {
    diff |= (presented.charCodeAt(i) || 0) ^ (secret.charCodeAt(i) || 0);
  }
  return diff === 0;
}

const cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, content-type" };
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...cors, "Content-Type": "application/json" } });

const FROM_EMAIL = "support@sacseniorcarecrm.com";
// Recurring-task cadences the sweep reminds (on work days). 'work_day' is not
// here on purpose: daily copies get no sweep reminders.
const REMINDED_CADENCES = new Set(["weekly", "every_other_week", "monthly_first_work_day", "monthly_day"]);
// Task types the sweep never reminds or escalates (no email, no alert, no update).
const SKIP_SWEEP_TASK_TYPES = new Set<string>(["past_due_timesheets", "birthday_heads_up", "appointment_prep", "appointment_followup"]);
// Bulk-created checklist tasks: one summary email per person instead of one email per task.
const WALKTHROUGH_TASK_TYPE = "walkthrough_item";
// Never more than this many emails in one run (reminders, escalations and summaries together).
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

const fmtShort = (s: string) => new Intl.DateTimeFormat("en-US", { timeZone: "America/Los_Angeles", weekday: "short", month: "short", day: "numeric" }).format(new Date(`${s}T12:00:00-07:00`));
const fmtWeekday = (s: string) => new Intl.DateTimeFormat("en-US", { timeZone: "America/Los_Angeles", weekday: "long" }).format(new Date(`${s}T12:00:00-07:00`));
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);

// ── walkthrough summary email (pure; no database, no clock) ──────────────────────────────────
type WtItem = { id: string; title: string; due: string; d: number; high: boolean; stage: string; assigneeId: string | null; home: string };
// High priority first, then the earliest due date, then title (stable for a repeat run).
const wtSort = (a: WtItem, b: WtItem) =>
  (b.high ? 1 : 0) - (a.high ? 1 : 0) || a.due.localeCompare(b.due) || a.title.localeCompare(b.title) || a.home.localeCompare(b.home) || a.id.localeCompare(b.id);

const wtSubject = (rem: WtItem[], esc: WtItem[]) => {
  if (!rem.length) return `Escalation: ${plural(esc.length, "overdue walkthrough task")}`;
  const n = plural(rem.length, "walkthrough task");
  if (new Set(rem.map((i) => i.due)).size === 1) {
    const { d, due } = rem[0];
    if (d < 0) return `You have ${n} due ${fmtWeekday(due)}`;
    if (d === 0) return `You have ${n} due today`;
    return `You have ${n} overdue (was due ${fmtShort(due)})`;
  }
  return `You have ${n} that need attention`;
};
const wtDueText = (i: WtItem) => (i.d < 0 ? `due ${fmtShort(i.due)}` : i.d === 0 ? "due today" : `was due ${fmtShort(i.due)} (${plural(i.d, "day")} overdue)`);

// Only the item label, the home name, the due date and a link: no resident, no description, no "done when".
const wtHome = (i: WtItem) => (i.home ? ` — ${clip(i.home, 80)}` : "");
const wtBody = (first: string, uid: string, rem: WtItem[], esc: WtItem[], names: Map<string, string>) => {
  const intro: string[] = [`Hi ${first},`];
  const blocks: { heading: string; lines: string[] }[] = [];
  if (rem.length) {
    const hi = rem.filter((i) => i.high).length;
    blocks.push({
      heading: `Here ${rem.length === 1 ? "is" : "are"} your ${plural(rem.length, "walkthrough task")}${hi ? ` (${hi} high priority, listed first)` : ""}:`,
      lines: rem.map((i) => `${i.high ? "HIGH PRIORITY — " : ""}${clip(i.title, 200)}${wtHome(i)} — ${wtDueText(i)} — ${link(i.id)}`),
    });
  }
  if (esc.length) {
    blocks.push({
      heading: `${plural(esc.length, "overdue walkthrough task")} you review or assigned and ${esc.length === 1 ? "has" : "have"} not been completed:`,
      lines: esc.map((i) => `${i.high ? "HIGH PRIORITY — " : ""}${clip(i.title, 200)}${wtHome(i)} — ${wtDueText(i)}${i.assigneeId && i.assigneeId !== uid ? ` — assignee: ${names.get(i.assigneeId) || "someone"}` : ""} — ${link(i.id)}`),
    });
  }
  const tail = `Open all your tasks: ${APP}/tasks`;
  const text = [...intro, ...blocks.map((b) => `${b.heading}\n${b.lines.map((l) => `• ${l}`).join("\n")}`), tail].join("\n\n");
  const html = [...intro.map((l) => `<p>${htmlLine(l)}</p>`),
    ...blocks.map((b) => `<p>${htmlLine(b.heading)}</p>\n<ul>\n${b.lines.map((l) => `<li>${htmlLine(l)}</li>`).join("\n")}\n</ul>`),
    `<p>${htmlLine(tail)}</p>`].join("\n");
  return { text, html };
};

const isReminderDay = (p: string, d: number) => p === "high" ? (d === -3 || d === -1 || d >= 0) : p === "low" ? (d >= 0 && d % 3 === 0) : (d >= -2 && d % 2 === 0);
const stageFor = (d: number) => d <= -3 ? "t_minus_3" : d === -2 ? "t_minus_2" : d === -1 ? "t_minus_1" : d === 0 ? "due" : "overdue";
const escalateAt = (p: string) => p === "high" ? 1 : p === "low" ? 5 : 3;

// ── send-failure log (table task_sweep_send_failure) ─────────────────────────────────────────
// Every email that fails to send is recorded: who it was for, which task (none for a walkthrough summary), and why. It only
// RECORDS; who is emailed, what is retried and what is stamped "reminded" are decided elsewhere and are unchanged.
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
  if (!cronTokenMatches(opts?.cron_token, CRON_TOKEN)) return json({ ok: false, error: "unauthorized" }, 401);
  const dryRun = opts?.dry_run === true;
  // A dry run may ask "what would a later day send?". A real run never honours as_of.
  const asOf = dryRun && typeof opts?.as_of === "string" && /^\d{4}-\d{2}-\d{2}$/.test(opts.as_of) ? opts.as_of : null;
  // The email cap can only be LOWERED by a request, never raised above the constant.
  const emailCap = Number.isInteger(opts?.max_emails) && opts.max_emails >= 0 ? Math.min(opts.max_emails, MAX_EMAILS_PER_RUN) : MAX_EMAILS_PER_RUN;

  const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const now = new Date(), nowIso = now.toISOString(), today = asOf ?? laDate(now);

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

  // Home name for each walkthrough task (the same item label repeats at every home). Name only.
  const homeByTask = new Map<string, string>();
  let homeError: string | null = null;
  if (((tasks ?? []) as any[]).some((t) => t.task_type === WALKTHROUGH_TASK_TYPE)) {
    const { data: wf, error: wErr } = await sb.from("task").select("id, facility_id").eq("task_type", WALKTHROUGH_TASK_TYPE).in("status", ["pending", "rework"]);
    const fids = [...new Set(((wf ?? []) as any[]).map((r) => r.facility_id).filter(Boolean).map(String))];
    let fErr: any = null;
    const nameById = new Map<string, string>();
    for (let k = 0; k < fids.length; k += 100) {
      const { data: fr, error: e2 } = await sb.from("facility").select("id, name").in("id", fids.slice(k, k + 100));
      if (e2) fErr = e2;
      for (const f of (fr ?? []) as any[]) if (f.name) nameById.set(String(f.id), String(f.name).trim());
    }
    if (wErr || fErr) homeError = (wErr ?? fErr).message;
    for (const r of (wf ?? []) as any[]) { const n = r.facility_id ? nameById.get(String(r.facility_id)) : null; if (n) homeByTask.set(r.id, n); }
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

  // Returns null on success, else the reason. The caller only COUNTS a failure; what it stamps is unchanged.
  const sendEmail = async (t: any, to: string, subject: string, lines: string[]): Promise<string | null> => {
    const threadId = await threadFor(t);
    try {
      const { data, error: sendErr } = await sb.functions.invoke("crm-send-messages", { body: {
        type: "email", to_email: to, from_email: FROM_EMAIL, from_display_name: FROM_NAME,
        reply_to_email: REPLY_TO, thread_id: threadId || undefined, conversation_id: threadId || undefined,
        subject, text: lines.join("\n\n"), body_html: linesToHtml(lines),
        bypass_sandbox: true, // internal staff notification — never sandbox-redirect
      } });
      if (sendErr) return String((sendErr as any).message ?? sendErr);
      if (data && (data as any).error) return String((data as any).error);
      return null;
    } catch (e) { return String(e); }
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
  let emailsPlanned = 0, capped = 0, sendFailed = 0, walkthroughEmails = 0, sendFailedWalkthrough = 0, deferredNow = 0;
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
  const logSendFailure = async (kind: "single_task" | "walkthrough_digest" | "escalation", taskId: string | null, recipientId: string, reason: string) => {
    if (dryRun) return;
    try {
      const { error: lErr } = await sb.from(SEND_FAILURE_TABLE).insert({ run_at: nowIso, kind, task_id: taskId, recipient_user_id: recipientId, error_text: scrubErrorText(reason) });
      if (lErr) failureLogErrors.push(String(lErr.message ?? lErr)); else failuresLogged++;
    } catch (e) { failureLogErrors.push(String(e)); }
  };

  // One email through crm-send-messages for a summary. Returns null on success, else the reason.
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

  // ── WALKTHROUGH TASKS: one summary email per person (runs first, so the cap never starves it) ──
  const wtTasks = ((tasks ?? []) as any[]).filter((t) => t.task_type === WALKTHROUGH_TASK_TYPE);
  const wtGroups = new Map<string, { rem: WtItem[]; esc: WtItem[]; def: number }>();
  const wtById = new Map<string, any>();
  const wtGroup = (uid: string) => { let g = wtGroups.get(uid); if (!g) { g = { rem: [], esc: [], def: 0 }; wtGroups.set(uid, g); } return g; };
  for (const t of wtTasks) {
    if (!t.due_date) { skipped++; continue; }
    const wd = dayDiff(today, t.due_date); // days past due (negative = days before)
    const prio = t.priority || "normal";
    const item: WtItem = { id: t.id, title: t.title || "Task", due: t.due_date, d: wd, high: prio === "high", stage: stageFor(wd), assigneeId: t.assigned_to ?? null, home: homeByTask.get(t.id) ?? "" };
    wtById.set(t.id, t);
    if ((isReminderDay(prio, wd) || deferredSet.has(t.id)) && t.assigned_to) {
      const firedToday = t.last_reminder_at && laDate(new Date(t.last_reminder_at)) === today && t.reminder_stage === item.stage;
      if (firedToday) skipped++; else { const g = wtGroup(t.assigned_to); g.rem.push(item); if (deferredSet.has(t.id)) g.def++; }
    }
    if (wd >= escalateAt(prio) && !t.escalated_at) {
      const target = t.reviewer_id || t.assigned_by;
      if (target) wtGroup(target).esc.push(item);
    }
  }
  const wtOrder = [...wtGroups.entries()].sort((a, b) => (b[1].def > 0 ? 1 : 0) - (a[1].def > 0 ? 1 : 0) || (b[1].rem.length + b[1].esc.length) - (a[1].rem.length + a[1].esc.length) || a[0].localeCompare(b[0]));
  for (const [uid, g] of wtOrder) {
    const rem = g.rem.sort(wtSort), esc = g.esc.sort(wtSort);
    const rec = await profile(uid);
    const names = new Map<string, string>();
    for (const i of esc) if (i.assigneeId && !names.has(i.assigneeId)) names.set(i.assigneeId, (await profile(i.assigneeId)).first || "");
    const subject = wtSubject(rem, esc);
    const { text, html } = wtBody(rec.first || "there", uid, rem, esc, names);
    const entry: any = { kind: "walkthrough_summary", to: rec.email, name: rec.first, subject, reminder_tasks: rem.length, escalation_tasks: esc.length };
    if (rec.email && emailsPlanned >= emailCap) {
      capped++;
      await deferTasks(rem.map((i) => i.id)); // escalations need no marker: they are tried again every run
      results.push({ ...entry, capped: true, deferred_tasks: rem.length });
      continue;
    }
    if (rec.email) { emailsPlanned++; walkthroughEmails++; }
    if (dryRun) { results.push({ ...entry, would_send: !!rec.email, body: text }); reminders += rem.length; escalations += esc.length; continue; }

    if (rec.email) {
      const failure = await sendDigest(`task_digest_walkthrough_${uid}_${today}`, rec.email, subject, text, html);
      if (failure) { sendFailed++; sendFailedWalkthrough++; await logSendFailure("walkthrough_digest", null, uid, failure); results.push({ ...entry, sent: false, error: failure }); continue; } // nothing stamped: tomorrow retries
    }
    // Per-task bookkeeping is the same as for any other task, only the email was combined.
    for (const i of rem) {
      // Same alert the one-email-per-task path writes (type, severity, title, description, context key).
      const lead = i.d > 0 ? "This task is overdue." : i.d === 0 ? "This task is due today." : "A heads-up on an upcoming task.";
      await ensureAlert({ taskId: i.id, alertType: i.d > 0 ? "task_overdue" : "task_reminder", severity: i.d >= 0 ? "warning" : "info", assignedTo: uid,
        title: i.d > 0 ? `Overdue task: ${i.title}` : i.d === 0 ? `Due today: ${i.title}` : `Upcoming task: ${i.title}`, description: lead, contextKey: `task_reminder_${i.id}` });
    }
    for (const i of esc) {
      await ensureAlert({ taskId: i.id, alertType: "task_escalated", severity: "critical", assignedTo: uid, title: `Escalated (overdue): ${i.title}`,
        description: "A task you review or assigned is overdue and has not been completed.", contextKey: `task_escalated_${i.id}` });
    }
    const stampErrors: string[] = [];
    const byStage = new Map<string, WtItem[]>();
    for (const i of rem) byStage.set(i.stage, [...(byStage.get(i.stage) ?? []), i]);
    for (const [stage, items] of byStage) {
      for (let k = 0; k < items.length; k += 40) {
        const chunk = items.slice(k, k + 40);
        const { error: uErr } = await sb.from("task").update({ reminder_stage: stage, last_reminder_at: nowIso }).in("id", chunk.map((i) => i.id));
        if (uErr) stampErrors.push(uErr.message);
        await sb.from("task_event").insert(chunk.map((i) => ({ task_id: i.id, event: "reminded", actor_id: null, detail: `stage=${stage} (${i.d > 0 ? `${i.d}d overdue` : i.d === 0 ? "due today" : `${-i.d}d before due`}) in walkthrough summary email` })));
      }
    }
    for (let k = 0; k < esc.length; k += 40) {
      const chunk = esc.slice(k, k + 40);
      const { error: uErr } = await sb.from("task").update({ escalated_to: uid, escalated_at: nowIso }).in("id", chunk.map((i) => i.id));
      if (uErr) stampErrors.push(uErr.message);
      await sb.from("task_event").insert(chunk.map((i) => ({ task_id: i.id, event: "escalated", actor_id: null, detail: `to=${uid} at ${i.d}d overdue (walkthrough summary email)` })));
    }
    reminders += rem.length; escalations += esc.length;
    results.push({ ...entry, sent: !!rec.email, stamped_tasks: rem.length + esc.length, stamp_errors: stampErrors.length ? stampErrors : undefined });
  }

  // Reminders held back by an earlier run go first (stable sort: with none held back the order is unchanged).
  const ordered = deferredSet.size ? [...((tasks ?? []) as any[])].sort((a, b) => (deferredSet.has(b.id) ? 1 : 0) - (deferredSet.has(a.id) ? 1 : 0)) : ((tasks ?? []) as any[]);
  for (const t of ordered) {
    if (t.task_type === WALKTHROUGH_TASK_TYPE) continue; // handled above, one summary per person
    if (t.task_type && SKIP_SWEEP_TASK_TYPES.has(t.task_type)) { skipped++; continue; }
    if (t.task_type === "recurring_task") {
      const cadence = cadenceByOcc.get(String(t.source_entity_id)) ?? "";
      if (recurringError || !todayIsWorkDay || !REMINDED_CADENCES.has(cadence)) { recurringSkipped++; continue; }
    }
    if (!t.due_date) { skipped++; continue; }
    const d = dayDiff(today, t.due_date);
    const prio = t.priority || "normal";

    if ((isReminderDay(prio, d) || deferredSet.has(t.id)) && t.assigned_to) {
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
        const overCap = !!rec.email && emailsPlanned >= emailCap; // email cap reached: skip whole (no alert, no stamp); next run retries
        if (!overCap && rec.email) emailsPlanned++;
        if (overCap) { capped++; await deferTasks([t.id]); results.push({ task_id: t.id, kind: "reminder", stage, d, to: rec.email, subject, capped: true, deferred: true }); }
        else if (dryRun) results.push({ task_id: t.id, kind: "reminder", stage, d, to: rec.email, subject, would_send: !!rec.email });
        else {
          await ensureAlert({ taskId: t.id, alertType: d > 0 ? "task_overdue" : "task_reminder", severity: sev, assignedTo: t.assigned_to, title: alertTitle, description: lines[0], contextKey: `task_reminder_${t.id}` });
          const failure = rec.email ? await sendEmail(t, rec.email, subject, [`Hi ${rec.first || "there"},`, ...lines]) : null;
          if (failure) { sendFailed++; await logSendFailure("single_task", t.id, t.assigned_to, failure); }
          await sb.from("task").update({ reminder_stage: stage, last_reminder_at: nowIso }).eq("id", t.id);
          await sb.from("task_event").insert({ task_id: t.id, event: "reminded", actor_id: null, detail: `stage=${stage} (${d > 0 ? `${d}d overdue` : d === 0 ? "due today" : `${-d}d before due`})` });
          results.push({ task_id: t.id, kind: "reminder", stage, d, to: rec.email, subject, sent: !failure, error: failure ?? undefined });
        }
        if (!overCap) reminders++;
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
        const overCap = !!rec.email && emailsPlanned >= emailCap;
        if (!overCap && rec.email) emailsPlanned++;
        if (overCap) { capped++; results.push({ task_id: t.id, kind: "escalation", to: rec.email, target, subject, capped: true }); }
        else if (dryRun) results.push({ task_id: t.id, kind: "escalation", to: rec.email, target, subject, would_send: !!rec.email });
        else {
          await ensureAlert({ taskId: t.id, alertType: "task_escalated", severity: "critical", assignedTo: target, title: `Escalated (overdue): ${title}`, description: lines[0], contextKey: `task_escalated_${t.id}` });
          const failure = rec.email ? await sendEmail(t, rec.email, subject, [`Hi ${rec.first || "there"},`, ...lines]) : null;
          if (failure) { sendFailed++; await logSendFailure("escalation", t.id, target, failure); }
          await sb.from("task").update({ escalated_to: target, escalated_at: nowIso }).eq("id", t.id);
          await sb.from("task_event").insert({ task_id: t.id, event: "escalated", actor_id: null, detail: `to=${target} at ${d}d overdue` });
          results.push({ task_id: t.id, kind: "escalation", to: rec.email, target, subject, sent: !failure, error: failure ?? undefined });
        }
        if (!overCap) escalations++;
      }
    }
  }

  // One in-app alert for the owner seat when anything failed or was held back. No email, no task.
  // Counts only (no names). One open alert per Pacific day: a repeat run the same day updates it.
  const problems = sendFailed > 0 || capped > 0 || deferErrors.length > 0;
  let issueAlert: string | null = null;
  if (problems) {
    if (dryRun) issueAlert = "would_write";
    else {
      const parts: string[] = [];
      if (sendFailed) parts.push(`${plural(sendFailed, "email")} failed to send (${sendFailedWalkthrough} walkthrough summaries are tried again on the next run; a failed single-task email is not). See ${SEND_FAILURE_TABLE} for who and why`);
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
                emails: emailsPlanned, walkthrough_emails: walkthroughEmails, email_cap: emailCap, capped, send_failed: sendFailed,
                deferred: deferredNow, deferred_from_earlier_runs: deferredSet.size, deferred_error: deferredError, defer_errors: deferErrors.length ? deferErrors : undefined,
                send_failures_logged: failuresLogged, send_failure_log_errors: failureLogErrors.length ? failureLogErrors : undefined,
                home_error: homeError, problems, issue_alert: issueAlert, results });
});
