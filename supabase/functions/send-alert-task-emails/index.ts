// Alert → Task bridge, step 2: tell the assignee they have new work.
//
// Runs five minutes after promote_alerts_to_tasks() (pg_cron
// 'send-alert-task-emails', 50 15 * * * UTC = 08:50 PT). Picks up every
// system_alert that has been turned into a task but has never been emailed
// about — task_id IS NOT NULL AND notified_at IS NULL AND resolved_at IS NULL —
// and sends each assignee ONE email saying how many new tasks they have. It names none
// of them (owner rule 2026-12-31: no titles, names or details outside the CRM).
//
// ONE EMAIL PER PERSON, NOT PER TASK. The morning this was written there were
// ten open ACH gaps, all resolving to the same executive director. Ten separate
// emails is how a real deadline gets filed as noise; one email saying "10 new
// tasks" is a reason to open the list.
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
import { newTasksSubject, privateTaskMail } from "../_shared/privateTaskEmail.ts";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, content-type",
};
const json = (b: unknown, s = 200) =>
  new Response(JSON.stringify(b), { status: s, headers: { ...cors, "Content-Type": "application/json" } });

const FROM_EMAIL = "billing@sacseniorcarecrm.com";
const FROM_NAME = "Sacramento Senior Care — Alerts";
const REPLY_TO = "support@inbox.sacseniorcarecrm.com";
type Row = { id: string; task_id: string; task: { id: string; assigned_to: string | null } | null };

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

  // Every promoted-but-unannounced alert, with the task it became.
  const { data: rows, error: qErr } = await supabase
    .from("system_alert")
    .select("id, task_id, task:task_id(id, assigned_to)")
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
    .from("user_profile").select("id, email")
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

    // How many, and nothing else: no titles, names or deadlines in an email (the list is on the Tasks page).
    const { subject, text, html: body_html } = privateTaskMail(newTasksSubject(items.length));

    if (dryRun) {
      results.push({ user_id: userId, to, subject, tasks: items.length, status: "would_send" });
      continue;
    }

    try {
      const threadId = await threadFor(userId);
      const { data: sendData, error: sendErr } = await supabase.functions.invoke("crm-send-messages", {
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
      // most refusals are a 200 with an `error` field: not sent, so not stamped
      if (sendData?.error) throw new Error(String(sendData.error));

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
