// Alert → Task bridge, step 2: tell the assignee they have new work.
//
// Runs five minutes after promote_alerts_to_tasks() (pg_cron
// 'send-alert-task-emails', 50 15 * * * UTC = 08:50 PT). Picks up every
// system_alert that has been turned into a task but has never been emailed
// about — task_id IS NOT NULL AND notified_at IS NULL AND resolved_at IS NULL —
// and sends each assignee ONE digest listing all of their new tasks.
//
// ONE EMAIL PER PERSON, NOT PER TASK. The morning this was written there were
// ten open ACH gaps, all resolving to the same executive director. Ten separate
// emails is how a real deadline gets filed as noise; one email with ten lines
// on it is a to-do list.
//
// INVOCATION — the established edge-function cron pattern (see
// task-reminder-sweep / send-timesheet-reminders): verify_jwt = false,
// self-authenticated on a shared cron token carried in the request body and read
// from the CRON_TOKEN env secret. The token is NEVER hardcoded here — this file
// is committed to git. The scheduling SQL lives in the migration.
//
// EMAIL — sent through crm-send-messages, exactly like task-reminder-sweep, and
// for the same reason: that function applies SANDBOX_MODE /
// SANDBOX_REDIRECT_EMAIL automatically, so outbound mail cannot escape to a real
// external address while the project is sandboxed. We do NOT call Resend
// directly (crm-send-messages is the Resend transport) and we add NO sandbox
// bypass — `bypass_sandbox` is deliberately never set. Each digest is attached to
// a hidden per-recipient thread (external_thread_key='alert_tasks_<user id>',
// inbox_type='task') purely so the send is logged to communication_message like
// every other outbound message; inbox_type 'task' matches no personal/team/
// internal inbox query, so it never surfaces in the CRM inbox.
//
// FAILURE — notified_at is stamped ONLY after a successful send, and only for the
// alerts actually covered by it. A failed send leaves notified_at null so the next
// morning's run retries the same rows, and the error is logged and returned.
//
// dry_run: pass {"dry_run": true} to get the exact digests that WOULD be sent,
// recipients and all, without sending anything or stamping notified_at.

import { createClient } from "npm:@supabase/supabase-js@2";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, content-type",
};
const json = (b: unknown, s = 200) =>
  new Response(JSON.stringify(b), { status: s, headers: { ...cors, "Content-Type": "application/json" } });

const FROM_EMAIL = "billing@sacseniorcarecrm.com";
const FROM_NAME = "Sacramento Senior Care — Alerts";
const REPLY_TO = "support@inbox.sacseniorcarecrm.com";
const APP_BASE_URL = "https://sacseniorcarecrm.com";

const esc = (s: unknown) =>
  String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const taskLink = (id: string) => `${APP_BASE_URL}/tasks?task=${id}`;

// Pacific calendar date (YYYY-MM-DD). All day math is PT so "days remaining"
// against a bank cutoff is the same number the operator would count on a wall
// calendar (CLAUDE.md §3.10) — never a UTC slice.
function laDate(d: Date): string {
  const p = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Los_Angeles", year: "numeric", month: "2-digit", day: "2-digit",
  }).formatToParts(d);
  const g = (t: string) => p.find((x) => x.type === t)?.value ?? "01";
  return `${g("year")}-${g("month")}-${g("day")}`;
}
// Whole-day difference (a - b) between two YYYY-MM-DD strings, via UTC midnight.
function dayDiff(a: string, b: string): number {
  return Math.round((Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`)) / 86400000);
}
function fmtDue(dateStr: string | null): string {
  if (!dateStr) return "no due date";
  const d = new Date(`${dateStr}T12:00:00-07:00`);
  return new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Los_Angeles", weekday: "short", month: "short", day: "numeric",
  }).format(d);
}
// "3 days left" / "due today" / "2 days OVERDUE" — the phrase that decides
// whether somebody opens the link this morning or after lunch.
function countdown(due: string | null, today: string): string {
  if (!due) return "";
  const d = dayDiff(due, today);
  if (d > 1) return `${d} days left`;
  if (d === 1) return "1 day left";
  if (d === 0) return "DUE TODAY";
  if (d === -1) return "1 day OVERDUE";
  return `${Math.abs(d)} days OVERDUE`;
}

// Alert types that carry a hard external deadline (a bank cutoff). These sort to
// the top of every digest and lead with their countdown: missing one does not
// mean a late task, it means somebody gets a paper check.
const CUTOFF_TYPES = new Set(["ach_enrollment_gap"]);

const SEVERITY_RANK: Record<string, number> = { critical: 3, warning: 2, info: 1 };

type Row = {
  id: string; alert_type: string | null; severity: string | null;
  title: string | null; description: string | null; task_id: string;
  task: { id: string; due_date: string | null; assigned_to: string | null } | null;
};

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
    { auth: { persistSession: false } },
  );

  const today = laDate(new Date());

  // Every promoted-but-unannounced alert, with the task it became.
  const { data: rows, error: qErr } = await supabase
    .from("system_alert")
    .select("id, alert_type, severity, title, description, task_id, task:task_id(id, due_date, assigned_to)")
    .not("task_id", "is", null)
    .is("notified_at", null)
    .is("resolved_at", null);

  if (qErr) return json({ ok: false, error: `query_failed: ${qErr.message}` }, 500);
  if (!rows || rows.length === 0) return json({ ok: true, dry_run: dryRun, recipients: 0, sent: 0, failed: 0, note: "nothing to notify" });

  // ── Group by assignee ─────────────────────────────────────────────────────
  const byUser = new Map<string, Row[]>();
  const orphans: string[] = [];
  for (const r of rows as unknown as Row[]) {
    const uid = r.task?.assigned_to;
    // A task with no assignee has nobody to email. Leave notified_at null and
    // report it rather than silently dropping the row.
    if (!uid) { orphans.push(r.id); continue; }
    if (!byUser.has(uid)) byUser.set(uid, []);
    byUser.get(uid)!.push(r);
  }

  const { data: profiles } = await supabase
    .from("user_profile").select("id, email, first_name, display_name")
    .in("id", [...byUser.keys()]);
  const profById = new Map((profiles ?? []).map((p: any) => [p.id, p]));

  // Hidden per-recipient thread, so crm-send-messages logs the send. Mirrors
  // task-reminder-sweep's threadFor() (inbox_type='task' → invisible to every
  // inbox query).
  async function threadFor(userId: string): Promise<string | null> {
    const key = `alert_tasks_${userId}`;
    try {
      const { data: existing } = await supabase.from("communication_thread")
        .select("id").eq("external_thread_key", key).maybeSingle();
      if (existing?.id) return existing.id;
      const { data: made } = await supabase.from("communication_thread")
        .insert({ external_thread_key: key, inbox_type: "task", subject: "Automatic task alerts" })
        .select("id").maybeSingle();
      return made?.id ?? null;
    } catch (e) {
      console.warn("[send-alert-task-emails] thread lookup failed", e);
      return null;   // best effort: a thread hiccup must never block the email
    }
  }

  const results: any[] = [];
  let sent = 0, failed = 0;

  for (const [userId, items] of byUser) {
    const prof: any = profById.get(userId);
    const to = prof?.email?.trim();
    if (!to) {
      failed++;
      results.push({ user_id: userId, status: "no_recipient_email", tasks: items.length });
      continue;   // notified_at stays null → retried tomorrow
    }

    // Bank-cutoff work first, each group by soonest deadline, then by severity.
    items.sort((a, b) => {
      const ac = CUTOFF_TYPES.has(a.alert_type ?? "") ? 0 : 1;
      const bc = CUTOFF_TYPES.has(b.alert_type ?? "") ? 0 : 1;
      if (ac !== bc) return ac - bc;
      const ad = a.task?.due_date ?? "9999-12-31";
      const bd = b.task?.due_date ?? "9999-12-31";
      if (ad !== bd) return ad < bd ? -1 : 1;
      return (SEVERITY_RANK[b.severity ?? "info"] ?? 0) - (SEVERITY_RANK[a.severity ?? "info"] ?? 0);
    });

    // Subject: "9 new tasks — 1 critical". The count is of the HIGHEST severity
    // present, which is the number that decides whether this gets opened now.
    const topRank = Math.max(...items.map((i) => SEVERITY_RANK[i.severity ?? "info"] ?? 1));
    const topSeverity = Object.keys(SEVERITY_RANK).find((k) => SEVERITY_RANK[k] === topRank) ?? "info";
    const topCount = items.filter((i) => (SEVERITY_RANK[i.severity ?? "info"] ?? 1) === topRank).length;
    const subject = `${items.length} new task${items.length === 1 ? "" : "s"} — ${topCount} ${topSeverity}`;

    const who = prof?.first_name || prof?.display_name || "there";
    const textLines: string[] = [
      `${who},`,
      ``,
      `${items.length} new task${items.length === 1 ? " was" : "s were"} added to your list this morning by the system's daily checks.`,
      ``,
    ];
    const htmlParts: string[] = [
      `<p>${esc(who)},</p>`,
      `<p>${items.length} new task${items.length === 1 ? " was" : "s were"} added to your list this morning by the system's daily checks.</p>`,
    ];

    for (const it of items) {
      const due = it.task?.due_date ?? null;
      const cd = countdown(due, today);
      const isCutoff = CUTOFF_TYPES.has(it.alert_type ?? "");
      const link = taskLink(it.task_id);
      // The countdown leads for anything with a bank cutoff.
      const head = isCutoff && cd ? `[BANK CUTOFF — ${cd}] ${it.title ?? "(untitled)"}` : (it.title ?? "(untitled)");

      textLines.push(
        `— ${head}`,
        `  ${it.description ?? ""}`,                       // the detector's words, verbatim
        `  Due ${fmtDue(due)}${cd ? ` (${cd})` : ""}`,
        `  ${link}`,
        ``,
      );
      htmlParts.push(
        `<div style="margin:0 0 18px 0;padding:10px 0 0 0;border-top:1px solid #eee">`,
        `<p style="margin:0 0 4px 0;font-weight:600${isCutoff ? ";color:#b91c1c" : ""}">${esc(head)}</p>`,
        `<p style="margin:0 0 4px 0;color:#333">${esc(it.description ?? "")}</p>`,
        `<p style="margin:0 0 4px 0;color:#666">Due ${esc(fmtDue(due))}${cd ? ` (${esc(cd)})` : ""}</p>`,
        `<p style="margin:0"><a href="${link}">Open this task</a></p>`,
        `</div>`,
      );
    }
    textLines.push(`All of your tasks: ${APP_BASE_URL}/tasks`);
    htmlParts.push(`<p style="margin-top:20px"><a href="${APP_BASE_URL}/tasks">All of your tasks</a></p>`);

    const text = textLines.join("\n");
    const body_html = htmlParts.join("\n");

    if (dryRun) {
      results.push({ user_id: userId, to, subject, tasks: items.length, status: "would_send" });
      continue;
    }

    try {
      const threadId = await threadFor(userId);
      const { error: sendErr } = await supabase.functions.invoke("crm-send-messages", {
        body: {
          type: "email",
          internal_notification: true, // internal staff mail: crm-send-messages drops inactive logins (does NOT bypass the sandbox)
          to_email: to,
          from_email: FROM_EMAIL,
          from_display_name: FROM_NAME,
          reply_to_email: REPLY_TO,
          thread_id: threadId || undefined,
          conversation_id: threadId || undefined,
          subject,
          text,
          body_html,
        },
      });
      if (sendErr) throw sendErr;

      // Only now — and only for the alerts this email actually covered.
      const { error: stampErr } = await supabase
        .from("system_alert")
        .update({ notified_at: new Date().toISOString() })
        .in("id", items.map((i) => i.id));
      if (stampErr) {
        // Sent but not stamped: say so loudly. The retry tomorrow will re-send
        // this digest, which is the safe direction to fail in.
        console.error("[send-alert-task-emails] sent but notified_at not stamped", stampErr);
        results.push({ user_id: userId, to, subject, tasks: items.length, status: "sent_unstamped", error: stampErr.message });
        sent++;
        continue;
      }

      sent++;
      results.push({ user_id: userId, to, subject, tasks: items.length, status: "sent" });
    } catch (e) {
      failed++;
      console.error("[send-alert-task-emails] send failed", userId, e);
      results.push({ user_id: userId, to, subject, tasks: items.length, status: "failed", error: String(e) });
    }
  }

  return json({
    ok: true, dry_run: dryRun,
    recipients: byUser.size, sent, failed,
    unassigned_alerts: orphans.length, results,
  });
});
