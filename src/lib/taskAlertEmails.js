// Task Module — outbound email notifications.
//
// These emails are an ADDITION to the in-app system_alert rows created in
// src/lib/taskAlerts.js — they fire at the exact same moments (a fresh alert is
// created) and never replace or alter in-app alert behavior.
//
// HARD REUSE RULE: every task email goes through the SAME shared Resend sender
// the CRM inbox uses — the `crm-send-messages` edge function, invoked as
// base44.functions.invoke("crmSendMessage", …). We do NOT talk to Resend
// directly. That sender:
//   • applies SANDBOX_MODE / SANDBOX_REDIRECT_EMAIL automatically (redirects the
//     recipient + tags the subject) UNLESS the individual message opts out with
//     `bypass_sandbox: true` — which task mail deliberately does, see below;
//   • logs the send to `communication_message` (from_email, to_email, subject,
//     body_text, body_html, resend_email_id, …) — but ONLY when a thread_id is
//     supplied. So we attach every task email to a hidden per-task thread (see
//     getOrCreateTaskThread) purely so the send is logged like all other
//     outbound mail. That thread uses a non-inbox inbox_type ("task") so it
//     never surfaces in any personal / team / internal inbox query.
//
// SANDBOX OPT-OUT (deliberate): task email is INTERNAL staff notification —
// "you were assigned this", "this is overdue", "your task was sent back". It is
// never payer-facing, so it must reach the actual person; redirecting it to the
// sandbox address means the assignee simply never learns they have work waiting.
// Every task send therefore passes `bypass_sandbox: true`, the per-message opt-in
// the crm-send-messages edge function supports. This changes NOTHING for anyone
// else: payer-facing senders (invoices, statements, MasterCare reports) never set
// the flag and keep sandboxing exactly as before.
//
// Best-effort by design: a missing recipient email, a thread hiccup, or a send
// failure is swallowed (logged to console) — it must NEVER block or fail the
// in-app alert / task mutation that triggered it.

import { eventSubject, privateTaskMail, TASK_FROM_NAME } from "../../supabase/functions/_shared/privateTaskEmail.ts";

// Alert type keys, mirrored locally to keep the dependency ONE-directional
// (taskAlerts.js imports this module; this module must not import back, or Vite
// reports a resolve cycle — see CLAUDE.md §15). These strings are the single
// source of truth's values from TASK_ALERT_TYPES in taskAlerts.js.
const ALERT = {
  ASSIGNED: "task_assigned",
  REWORK: "task_rework",
  REVIEW_PENDING: "task_review_pending",
  OVERDUE: "task_overdue",
  COMMENT: "task_comment",
  QUESTION: "task_question",
  ESCALATED: "task_escalated",
  // Executive Approval flow (see src/lib/taskApprovals.js).
  APPROVAL_REQUESTED: "task_approval_requested",
  APPROVAL_GRANTED: "task_approval_granted",
  APPROVAL_DECLINED: "task_approval_declined",
  APPROVAL_QUESTION: "task_approval_question",
  APPROVAL_ANSWERED: "task_approval_answered",
  // Error Found flow (see src/lib/taskErrorFound.js).
  ERROR_REPORTED: "task_error_reported",
  ERROR_CLOSED: "task_error_closed",
  // Request Reassignment flow (see src/lib/taskReassignment.js).
  REASSIGN_REQUESTED: "task_reassign_requested",
  REASSIGNED: "task_reassigned",
  REASSIGN_DECLINED: "task_reassign_declined",
};

// Verified sending identity on the sacseniorcarecrm.com domain (same domain the
// department senders use). Sandbox redirect still applies on top of this.
const TASK_FROM_EMAIL = "support@sacseniorcarecrm.com";
const TASK_REPLY_TO = "support@inbox.sacseniorcarecrm.com";

// Deep link into the app (absolute — this rides in an email).
const APP_BASE_URL = "https://sacseniorcarecrm.com";

function taskLink(taskId) {
  return `${APP_BASE_URL}/tasks?task=${taskId}`;
}

/**
 * Build one task email: a general sentence and a link. No title, name, amount, comment or reason, ever (owner rule
 * 2026-12-31): the details are on the task. Returns null for an alert type that has no email. crm-send-messages
 * rebuilds every task email the same way, so adding words here would not send them.
 */
function buildEmail(alertType, task) {
  if (!Object.values(ALERT).includes(alertType)) return null;
  return privateTaskMail(eventSubject(alertType), taskLink(task.id));
}

/**
 * Hidden per-task thread, idempotent on external_thread_key='task_<id>'. Exists
 * ONLY so crm-send-messages logs the send to communication_message. Uses
 * inbox_type='task' — a value no personal/team/internal inbox query matches — so
 * it never appears in the CRM inbox.
 */
async function getOrCreateTaskThread(base44, task) {
  const external_thread_key = `task_${task.id}`;
  try {
    const existing = await base44.entities.CommunicationThread.filter({ external_thread_key });
    if (Array.isArray(existing) && existing.length > 0) return existing[0];
  } catch (e) {
    console.warn("[taskAlertEmails] thread lookup failed", e);
  }
  return base44.entities.CommunicationThread.create({
    external_thread_key,
    inbox_type: "task", // non-inbox type → invisible in every inbox query
    source_channel: "system",
    subject: task.title || "Task",
    status: "open",
    last_message_at: new Date().toISOString(),
  });
}

/**
 * Send ONE task alert email through the shared CRM sender. Best-effort: any
 * failure is logged and swallowed so it can never break alert creation.
 *
 * Recipient email = the target user's user_profile.email. If it is null, we skip
 * the email SILENTLY (the in-app alert has already been created by the caller).
 *
 * @param base44          the client (legacy alias → Supabase)
 * @param opts.task       the task row (only its id reaches the email)
 * @param opts.alertType  one of TASK_ALERT_TYPES
 * @param opts.recipientUserId  user_profile.id of the person to email
 */
export async function sendTaskAlertEmail(base44, { task, alertType, recipientUserId }) {
  try {
    if (!task?.id || !recipientUserId) return false;

    // Resolve the recipient's profile → email + first name.
    let recipient = null;
    try {
      const rows = await base44.entities.User.filter({ id: recipientUserId });
      recipient = Array.isArray(rows) ? rows[0] : null;
    } catch (e) {
      console.warn("[taskAlertEmails] recipient lookup failed", e);
    }
    if (recipient && recipient.is_active === false) return false; // inactive login: no email
    const to = recipient?.email?.trim();
    if (!to) return false; // no email on file → skip silently (in-app alert still stands)

    const built = buildEmail(alertType, task);
    if (!built) return false;

    // Attach to the hidden per-task thread so the send is logged like other mail.
    let threadId = null;
    try {
      const thread = await getOrCreateTaskThread(base44, task);
      threadId = thread?.id || null;
    } catch (e) {
      console.warn("[taskAlertEmails] thread getOrCreate failed; sending unlogged", e);
    }

    // Single recipient only — no cc, no bcc. `bypass_sandbox` is the per-message
    // opt-out described in the header: internal staff notification must reach the
    // real person, so it skips SANDBOX_MODE / SANDBOX_REDIRECT_EMAIL for THIS
    // message only. No other sender is affected.
    await base44.functions.invoke("crmSendMessage", {
      type: "email",
      bypass_sandbox: true,
      to_email: to,
      from_email: TASK_FROM_EMAIL,
      from_display_name: TASK_FROM_NAME,
      reply_to_email: TASK_REPLY_TO,
      thread_id: threadId || undefined,
      conversation_id: threadId || undefined,
      subject: built.subject,
      text: built.text,
      body_html: built.html,
    });
    return true;
  } catch (e) {
    // Never let an email problem surface to the task flow.
    console.warn("[taskAlertEmails] send failed (non-blocking)", e);
    return false;
  }
}
