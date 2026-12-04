// Task Module — daily reminder + escalation sweep.
//
// Replaces the v1 "overdue on read" behavior (src/lib/taskAlerts.js
// syncOverdueTaskAlerts, removed in this PR) with a real scheduled sweep so
// reminders fire even when the assignee never opens the Tasks page.
//
// INVOCATION — follows the existing edge-function cron pattern (see
// send-timesheet-reminders / issue-timesheet-links): scheduled via pg_cron with
// net.http_post, verify_jwt = false, self-authenticated on a shared cron token
// carried in the request body. The token is read from the CRON_TOKEN env secret
// and is NEVER hardcoded here (this file is committed to git). The SQL to set
// the secret + schedule the job is in the PR description.
//
//   Schedule: 0 15 * * *   Job name: task-reminder-sweep-daily
//
// EMAIL — every reminder/escalation email is sent through the SAME sandboxed
// path the task-email PR uses: the crm-send-messages edge function (invoked
// here as supabase.functions.invoke("crm-send-messages", ...)). That function
// applies SANDBOX_MODE / SANDBOX_REDIRECT_EMAIL automatically and logs the send
// to communication_message when a thread_id is supplied — so we attach every
// mail to the hidden per-task thread (external_thread_key='task_<id>',
// inbox_type='task'), exactly like taskAlertEmails.js. We NEVER call Resend
// directly and add NO sandbox bypass.
//
// dry_run: pass {"dry_run": true} to compute + return everything that WOULD
// fire (reminders + escalations) WITHOUT inserting alerts, sending mail, or
// mutating any task/task_event row. Lets a human watch the sweep on demand.

import { createClient } from "npm:@supabase/supabase-js@2";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, content-type",
};
const json = (b: unknown, s = 200) =>
  new Response(JSON.stringify(b), { status: s, headers: { ...cors, "Content-Type": "application/json" } });

// Sender identity — mirrors src/lib/taskAlertEmails.js. Sandbox redirect still
// applies on top of this inside crm-send-messages.
const TASK_FROM_EMAIL = "support@sacseniorcarecrm.com";
const TASK_FROM_NAME = "Sacramento Senior Care — Tasks";
const TASK_REPLY_TO = "support@inbox.sacseniorcarecrm.com";
const APP_BASE_URL = "https://sacseniorcarecrm.com";

const esc = (s: unknown) =>
  String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const taskLink = (id: string) => `${APP_BASE_URL}/tasks?task=${id}`;

// Pacific calendar date (YYYY-MM-DD) for a Date — all reminder math is in PT so
// the 24h/day thresholds are consistent and DST-safe (CLAUDE.md §6).
function laDate(d: Date): string {
  const p = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Los_Angeles", year: "numeric", month: "2-digit", day: "2-digit",
  }).formatToParts(d);
  const g = (t: string) => p.find((x) => x.type === t)?.value ?? "01";
  return `${g("year")}-${g("month")}-${g("day")}`;
}
// Whole-day difference (a - b) between two YYYY-MM-DD strings, via UTC midnight.
function dayDiff(a: string, b: string): number {
  const ms = Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`);
  return Math.round(ms / 86400000);
}
// Pretty due date "Mon, Jul 28, 2026" from a YYYY-MM-DD string (parsed as PT noon
// to avoid any TZ rollover).
function fmtDue(dateStr: string | null): string {
  if (!dateStr) return "no due date";
  const d = new Date(`${dateStr}T12:00:00-07:00`);
  return new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Los_Angeles", weekday: "short", month: "short", day: "numeric", year: "numeric",
  }).format(d);
}

// ── Reminder cadence, expressed as "is today (d = todayPT − due) a reminder
//    day for this priority?" plus the stage label. Deterministic in d, so the
//    sweep is idempotent regardless of when it last ran; the reminder_stage +
//    last_reminder_at guard only stops a *second* send on the same day.
//
//   high   : 3 & 1 days before, due date, then EVERY day overdue
//   normal : 2 days before, due date, then every 2 days overdue
//   low    : due date, then every 3 days overdue
function isReminderDay(priority: string, d: number): boolean {
  if (priority === "high") return d === -3 || d === -1 || d >= 0;      // -3, -1, 0, 1, 2, ...
  if (priority === "low") return d >= 0 && d % 3 === 0;                // 0, 3, 6, ...
  return d >= -2 && d % 2 === 0;                                       // normal: -2, 0, 2, 4, ...
}
function stageFor(d: number): string {
  if (d <= -3) return "t_minus_3";
  if (d === -2) return "t_minus_2";
  if (d === -1) return "t_minus_1";
  if (d === 0) return "due";
  return "overdue";
}
// Escalate to reviewer/assigner once, at the priority's overdue threshold.
function escalateThreshold(priority: string): number {
  if (priority === "high") return 1;
  if (priority === "low") return 5;
  return 3; // normal
}

type Task = {
  id: string; title: string | null; acceptance_criteria: string | null;
  due_date: string | null; priority: string; status: string;
  assigned_to: string | null; assigned_by: string | null; reviewer_id: string | null;
  reminder_stage: string | null; last_reminder_at: string | null;
  escalated_at: string | null; escalated_to: string | null;
  task_type: string | null;
};

// Task types that are NEVER reminded or escalated by this sweep (no email, no alert).
//   past_due_timesheets - the overseers' 7 AM "past-due time reports" list
//     (supabase/migrations/20261204017000_past_due_timesheet_tasks.sql). It is replaced every
//     weekday morning, and a "Due today" or "Overdue" email about it is exactly the extra
//     email that task exists to avoid. Add a type here only with the owner's OK.
const SKIP_SWEEP_TASK_TYPES = new Set<string>(["past_due_timesheets"]);

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });

  let opts: any = {};
  try { opts = await req.json(); } catch { /* bare cron call */ }

  const CRON_TOKEN = Deno.env.get("CRON_TOKEN");
  if (!CRON_TOKEN) return json({ ok: false, error: "server_misconfigured_no_cron_token" }, 500);
  if (opts?.cron_token !== CRON_TOKEN) return json({ ok: false, error: "unauthorized" }, 401);

  const dryRun = opts?.dry_run === true;
  const supabase = createClient(
    Deno.env.get("SUPABASE_URL")!,
    Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
  );

  const now = new Date();
  const nowIso = now.toISOString();
  const todayPT = laDate(now);

  // Only open work is reminded/escalated.
  const { data: tasks, error } = await supabase.from("task")
    .select("id, title, acceptance_criteria, due_date, priority, status, assigned_to, assigned_by, reviewer_id, reminder_stage, last_reminder_at, escalated_at, escalated_to, task_type")
    .in("status", ["pending", "rework"]);
  if (error) return json({ ok: false, error: error.message }, 500);

  // Small caches so we don't re-fetch the same profile/thread repeatedly.
  const profileCache = new Map<string, { email: string | null; first: string | null }>();
  const threadCache = new Map<string, string | null>();

  async function profile(userId: string) {
    if (profileCache.has(userId)) return profileCache.get(userId)!;
    let out = { email: null as string | null, first: null as string | null };
    try {
      const { data } = await supabase.from("user_profile")
        .select("email, first_name, display_name").eq("id", userId).maybeSingle();
      if (data) {
        out = {
          email: data.email ?? null,
          first: data.first_name || (data.display_name ? String(data.display_name).split(" ")[0] : null)
            || (data.email ? String(data.email).split("@")[0] : null),
        };
      }
    } catch (_) { /* swallow */ }
    profileCache.set(userId, out);
    return out;
  }

  // Hidden per-task thread so crm-send-messages logs the send. Mirrors
  // taskAlertEmails.getOrCreateTaskThread (inbox_type='task' → invisible to every
  // inbox query).
  async function threadFor(task: Task): Promise<string | null> {
    if (threadCache.has(task.id)) return threadCache.get(task.id)!;
    const key = `task_${task.id}`;
    let id: string | null = null;
    try {
      const { data: existing } = await supabase.from("communication_thread")
        .select("id").eq("external_thread_key", key).maybeSingle();
      if (existing?.id) id = existing.id;
      else {
        const { data: created } = await supabase.from("communication_thread").insert({
          external_thread_key: key, inbox_type: "task", source_channel: "system",
          subject: task.title || "Task", status: "open", last_message_at: nowIso,
        }).select("id").maybeSingle();
        id = created?.id ?? null;
      }
    } catch (_) { /* unlogged send is still fine */ }
    threadCache.set(task.id, id);
    return id;
  }

  async function sendEmail(task: Task, to: string, subject: string, lines: string[]) {
    const threadId = await threadFor(task);
    const text = lines.join("\n\n");
    const body_html = lines.map((l) => `<p>${esc(l)}</p>`).join("\n");
    await supabase.functions.invoke("crm-send-messages", {
      body: {
        type: "email",
        to_email: to,
        from_email: TASK_FROM_EMAIL,
        from_display_name: TASK_FROM_NAME,
        reply_to_email: TASK_REPLY_TO,
        thread_id: threadId || undefined,
        conversation_id: threadId || undefined,
        subject,
        text,
        body_html,
      },
    });
  }

  // Ensure a single live in-app alert of a given kind for a task (idempotent on
  // context_key, mirroring src/lib/taskAlerts.createTaskAlert). We refresh an
  // existing unresolved row rather than stacking a new one every reminder day.
  async function ensureAlert(opts2: {
    task: Task; alertType: string; severity: string; assignedTo: string;
    title: string; description: string; contextKey: string;
  }) {
    const { task, alertType, severity, assignedTo, title, description, contextKey } = opts2;
    const { data: existing } = await supabase.from("system_alert")
      .select("id").eq("context_key", contextKey).is("resolved_at", null).limit(1);
    if (Array.isArray(existing) && existing.length > 0) {
      // Refresh in place (incl. alert_type, so a pre-due 'task_reminder' becomes
      // 'task_overdue' once past due) rather than stacking a new row each day.
      await supabase.from("system_alert").update({
        alert_type: alertType, title, description, triggered_at: nowIso, severity,
      }).eq("id", existing[0].id);
      return;
    }
    await supabase.from("system_alert").insert({
      alert_type: alertType,
      alert_domain: "task",
      severity,
      assigned_to_user_id: String(assignedTo), // text column ← uuid cast
      title,
      description,
      action_url: `/tasks?task=${task.id}`,
      context_key: contextKey,
      source_entity_type: "task",
      source_entity_id: task.id,
      triggered_at: nowIso,
      triggered_by_action: "task_reminder_sweep",
      escalation_status: "none",
    });
  }

  async function writeEvent(taskId: string, event: string, detail: string) {
    await supabase.from("task_event").insert({
      task_id: taskId, event, actor_id: null, detail,
    });
  }

  const results: any[] = [];
  let remindersSent = 0, escalationsSent = 0, skipped = 0;

  for (const t of (tasks ?? []) as Task[]) {
    if (t.task_type && SKIP_SWEEP_TASK_TYPES.has(t.task_type)) { skipped++; continue; }
    if (!t.due_date) { skipped++; continue; }
    const d = dayDiff(todayPT, t.due_date); // >0 overdue, 0 due, <0 upcoming
    const priority = t.priority || "normal";

    // ── Reminder ──────────────────────────────────────────────────────────
    if (isReminderDay(priority, d) && t.assigned_to) {
      const stage = stageFor(d);
      const firedTodayForStage =
        t.last_reminder_at != null && laDate(new Date(t.last_reminder_at)) === todayPT
        && t.reminder_stage === stage;
      if (firedTodayForStage) {
        skipped++;
      } else {
        const dueFmt = fmtDue(t.due_date);
        const title = t.title || "Task";
        const link = taskLink(t.id);
        const doneWhen = (t.acceptance_criteria || "").trim() || "(no acceptance criteria specified)";
        let subject: string, alertTitle: string, severity: string, lines: string[];
        if (d > 0) {
          subject = `Overdue: ${title} — was due ${dueFmt}`;
          alertTitle = `Overdue task: ${title}`;
          severity = "warning";
          lines = [`This task is overdue.`, `Task: ${title}`, `Done when: ${doneWhen}`, `Was due: ${dueFmt}`, `Open it here: ${link}`];
        } else if (d === 0) {
          subject = `Due today: ${title}`;
          alertTitle = `Due today: ${title}`;
          severity = "warning";
          lines = [`This task is due today.`, `Task: ${title}`, `Done when: ${doneWhen}`, `Due: ${dueFmt}`, `Open it here: ${link}`];
        } else {
          subject = `Reminder: ${title} — due ${dueFmt}`;
          alertTitle = `Upcoming task: ${title}`;
          severity = "info";
          lines = [`A heads-up on an upcoming task.`, `Task: ${title}`, `Done when: ${doneWhen}`, `Due: ${dueFmt}`, `Open it here: ${link}`];
        }
        // Alert type reuses the existing 'task_overdue' once past due (so the
        // resolve-on-submit logic clears it), and 'task_reminder' before due.
        const alertType = d > 0 ? "task_overdue" : "task_reminder";
        const rec = await profile(t.assigned_to);

        if (dryRun) {
          results.push({ task_id: t.id, kind: "reminder", stage, d, to: rec.email, subject, would_send: !!rec.email });
        } else {
          await ensureAlert({
            task: t, alertType, severity, assignedTo: t.assigned_to,
            title: alertTitle, description: lines[0], contextKey: `task_reminder_${t.id}`,
          });
          if (rec.email) await sendEmail(t, rec.email, subject, [`Hi ${rec.first || "there"},`, ...lines]);
          await supabase.from("task").update({ reminder_stage: stage, last_reminder_at: nowIso }).eq("id", t.id);
          await writeEvent(t.id, "reminded", `stage=${stage} (${d > 0 ? `${d}d overdue` : d === 0 ? "due today" : `${-d}d before due`})`);
          results.push({ task_id: t.id, kind: "reminder", stage, d, to: rec.email, subject, sent: true });
        }
        remindersSent++;
      }
    }

    // ── Escalation (once per task, at the priority threshold) ──────────────
    if (d >= escalateThreshold(priority) && !t.escalated_at) {
      const target = t.reviewer_id || t.assigned_by;
      if (target) {
        const dueFmt = fmtDue(t.due_date);
        const title = t.title || "Task";
        const link = taskLink(t.id);
        const assignee = t.assigned_to ? (await profile(t.assigned_to)).first || "the assignee" : "the assignee";
        const rec = await profile(target);
        const subject = `Escalation: ${title} is overdue`;
        const lines = [
          `A task you review or assigned is overdue and has not been completed.`,
          `Task: ${title}`,
          `Assignee: ${assignee}`,
          `Was due: ${dueFmt} (${d} day${d === 1 ? "" : "s"} overdue)`,
          `Open it here: ${link}`,
        ];
        if (dryRun) {
          results.push({ task_id: t.id, kind: "escalation", to: rec.email, target, subject, would_send: !!rec.email });
        } else {
          await ensureAlert({
            task: t, alertType: "task_escalated", severity: "critical", assignedTo: target,
            title: `Escalated (overdue): ${title}`, description: lines[0],
            contextKey: `task_escalated_${t.id}`,
          });
          if (rec.email) await sendEmail(t, rec.email, subject, [`Hi ${rec.first || "there"},`, ...lines]);
          await supabase.from("task").update({ escalated_to: target, escalated_at: nowIso }).eq("id", t.id);
          await writeEvent(t.id, "escalated", `to=${target} at ${d}d overdue`);
          results.push({ task_id: t.id, kind: "escalation", to: rec.email, target, subject, sent: true });
        }
        escalationsSent++;
      }
    }
  }

  return json({
    ok: true, dry_run: dryRun, considered: tasks?.length ?? 0,
    reminders: remindersSent, escalations: escalationsSent, skipped, results,
  });
});
