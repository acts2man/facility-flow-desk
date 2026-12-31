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

import { format, parseISO } from "date-fns";
import { approvalCategoryLabel, formatApprovalAsk } from "./taskApprovals";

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

// Trim a comment body to a sane length for the email preview so a long update
// doesn't bloat the message (the full text always lives on the task timeline).
function previewBody(body) {
  const s = String(body ?? "").trim();
  if (!s) return "(no message)";
  return s.length > 600 ? `${s.slice(0, 600)}…` : s;
}

// Verified sending identity on the sacseniorcarecrm.com domain (same domain the
// department senders use). Sandbox redirect still applies on top of this.
const TASK_FROM_EMAIL = "support@sacseniorcarecrm.com";
const TASK_FROM_NAME = "Sacramento Senior Care — Tasks";
const TASK_REPLY_TO = "support@inbox.sacseniorcarecrm.com";

// Deep link into the app (absolute — this rides in an email).
const APP_BASE_URL = "https://sacseniorcarecrm.com";

function taskLink(taskId) {
  return `${APP_BASE_URL}/tasks?task=${taskId}`;
}

function firstNameOf(profile) {
  return (
    profile?.first_name ||
    profile?.display_name?.split(" ")[0] ||
    (profile?.email ? profile.email.split("@")[0] : "there")
  );
}

// A 'yyyy-MM-dd' date string → "Mon, Jul 28, 2026". Falls back to the raw value.
function fmtDate(dateStr) {
  if (!dateStr) return "no due date";
  try {
    return format(parseISO(dateStr), "EEE, MMM d, yyyy");
  } catch {
    return dateStr;
  }
}

// An ISO timestamp → "Jul 28, 2026 at 2:14 PM". Falls back to the raw value.
function fmtDateTime(iso) {
  if (!iso) return "recently";
  try {
    return format(parseISO(iso), "MMM d, yyyy 'at' h:mm a");
  } catch {
    return iso;
  }
}

/**
 * Build the subject + plain-text lines for one task email. Returns { subject,
 * lines } where `lines` is an array of paragraph strings. Deliberately plain —
 * no marketing styling, no logo, no priority in the subject.
 */
function buildEmail(alertType, { task, recipient, actorName, commentBody }) {
  const title = task.title || "Task";
  const first = firstNameOf(recipient);
  const doneWhen = task.acceptance_criteria?.trim() || "(no acceptance criteria specified)";
  const due = fmtDate(task.due_date);
  const link = taskLink(task.id);
  const actor = actorName || "A teammate";
  // Approval-request context — unused by the ordinary task cases below.
  const approvalCategory = approvalCategoryLabel(task.approval_category);
  const approvalAmount = formatApprovalAsk({ ...task, approval_recurrence: null });

  switch (alertType) {
    case ALERT.COMMENT:
      return {
        subject: `New update on: ${title}`,
        lines: [
          `Hi ${first},`,
          `${actor} posted an update on a task you're on.`,
          `Task: ${title}`,
          `${actor}: ${previewBody(commentBody)}`,
          `Open the thread here: ${link}`,
        ],
      };
    case ALERT.ASSIGNED:
      return {
        subject: `New task: ${title} — due ${due}`,
        lines: [
          `Hi ${first},`,
          `${actor} assigned you a new task.`,
          `Task: ${title}`,
          `Done when: ${doneWhen}`,
          `Due: ${due}`,
          `Open it here: ${link}`,
        ],
      };
    case ALERT.REWORK:
      return {
        subject: `Sent back: ${title}`,
        lines: [
          `Hi ${first},`,
          `${actor} sent your task back for rework.`,
          `Task: ${title}`,
          `Done when: ${doneWhen}`,
          `Due: ${due}`,
          `Reviewer note: ${task.review_note?.trim() || "(no note left)"}`,
          `Open it here: ${link}`,
        ],
      };
    case ALERT.REVIEW_PENDING: {
      const attachmentCount = Array.isArray(task.attachments) ? task.attachments.length : 0;
      return {
        subject: `Ready for review: ${title}`,
        lines: [
          `Hi ${first},`,
          `${actor} submitted a task for your review.`,
          `Task: ${title}`,
          `Done when: ${doneWhen}`,
          `Due: ${due}`,
          `Submitted: ${fmtDateTime(task.submitted_at)}`,
          `Attachments: ${attachmentCount}`,
          `Review it here: ${link}`,
        ],
      };
    }
    case ALERT.OVERDUE:
      return {
        subject: `Overdue: ${title} — was due ${due}`,
        lines: [
          `Hi ${first},`,
          `This task is now overdue.`,
          `Task: ${title}`,
          `Done when: ${doneWhen}`,
          `Was due: ${due}`,
          `Open it here: ${link}`,
        ],
      };
    // A reviewer's question. The copy goes out of its way to say this is NOT a
    // rejection — the assignee's rework count is untouched and the task simply
    // came back to them for an answer.
    case ALERT.QUESTION:
      return {
        subject: `Question on: ${title}`,
        lines: [
          `Hi ${first},`,
          `${actor} asked a question about your task. This is not a rework — the task is back with you so you can answer it.`,
          `Task: ${title}`,
          `Question: ${previewBody(commentBody)}`,
          `Answer it here: ${link}`,
        ],
      };
    // A question on an approval request. Not a decision — the request is
    // still open and can still be approved or declined.
    case ALERT.APPROVAL_QUESTION:
      return {
        subject: `Question on approval request: ${title}`,
        lines: [
          `Hi ${first},`,
          `${actor} asked a question about an approval request. It has not been decided — it is still open.`,
          `Request: ${title}`,
          `Question: ${previewBody(commentBody)}`,
          `Reply on the request here: ${link}`,
        ],
      };
    case ALERT.APPROVAL_ANSWERED:
      return {
        subject: `Answer on approval request: ${title}`,
        lines: [
          `Hi ${first},`,
          `${actor} answered your question on an approval request.`,
          `Request: ${title}`,
          `Answer: ${previewBody(commentBody)}`,
          `Open the request here: ${link}`,
        ],
      };
    // Manual escalation raised from the Tasks page. Deliberately worded like the
    // sweep's own escalation mail (task-reminder-sweep/index.ts) so the two read
    // as the same event to the recipient.
    case ALERT.ESCALATED:
      return {
        subject: `Escalation: ${title}`,
        lines: [
          `Hi ${first},`,
          `${actor} escalated a task you review or assigned.`,
          `Task: ${title}`,
          `Done when: ${doneWhen}`,
          `Due: ${due}`,
          `Open it here: ${link}`,
        ],
      };

    // ── Executive Approval flow ──────────────────────────────────────────────
    // REQUESTED goes to every exec at once. The "first decision closes it" line
    // is load-bearing: it tells four people why the request may already be gone
    // by the time they open it.
    case ALERT.APPROVAL_REQUESTED:
      return {
        subject: `Approval needed: ${approvalCategory} ${approvalAmount} — ${title}`,
        lines: [
          `Hi ${first},`,
          `${actor} raised an approval request.`,
          `Request: ${title}`,
          `Category: ${approvalCategory}`,
          `Amount: ${approvalAmount}`,
          `Details: ${task.description?.trim() || "(none given)"}`,
          `This went to every executive — the FIRST decision closes it.`,
          `Approve or decline here: ${link}`,
        ],
      };
    case ALERT.APPROVAL_GRANTED:
      return {
        subject: `Approved: ${approvalCategory} ${approvalAmount} — ${title}`,
        lines: [
          `Hi ${first},`,
          `${actor} approved your request.`,
          `Request: ${title}`,
          `Category: ${approvalCategory}`,
          `Amount: ${approvalAmount}`,
          `View it here: ${link}`,
        ],
      };
    case ALERT.APPROVAL_DECLINED:
      return {
        subject: `Declined: ${approvalCategory} ${approvalAmount} — ${title}`,
        lines: [
          `Hi ${first},`,
          `${actor} declined your request.`,
          `Request: ${title}`,
          `Category: ${approvalCategory}`,
          `Amount: ${approvalAmount}`,
          `Reason: ${task.review_note?.trim() || "(no reason left)"}`,
          `View it here: ${link}`,
        ],
      };

    // ── Error Found flow ─────────────────────────────────────────────────────
    // REPORTED goes to every Operations seat. It is an internal correction
    // record, not an approval: the recipient reviews it and closes it.
    case ALERT.ERROR_REPORTED:
      return {
        subject: `Possible correction: ${title}`,
        lines: [
          `Hi ${first},`,
          `${actor} submitted a possible correction.`,
          `Item: ${title}`,
          `What was wrong: ${task.error_what_wrong?.trim() || "(not given)"}`,
          `What it affected: ${task.error_what_affected?.trim() || "(not given)"}`,
          `Done when: ${doneWhen}`,
          `Review and close it here: ${link}`,
        ],
      };
    case ALERT.ERROR_CLOSED:
      return {
        subject: `Possible correction closed: ${title}`,
        lines: [
          `Hi ${first},`,
          `${actor} closed your possible correction.`,
          `Item: ${title}`,
          `View it here: ${link}`,
        ],
      };

    // ── Request Reassignment flow ────────────────────────────────────────────
    // REQUESTED goes to every Operations seat. The "stays with them" line is
    // load-bearing: nothing has moved, and the task keeps ageing until they act.
    case ALERT.REASSIGN_REQUESTED:
      return {
        subject: `Reassignment requested: ${title}`,
        lines: [
          `Hi ${first},`,
          `${actor} asks for a task to be reassigned.`,
          `Task: ${title}`,
          `Done when: ${doneWhen}`,
          `Due: ${due}`,
          `Where they think it belongs: ${task.reassign_reason?.trim() || "(no reason given)"}`,
          `The task stays with them, and keeps its due date, until you reassign it or decline.`,
          `Reassign or decline here: ${link}`,
        ],
      };
    case ALERT.REASSIGNED:
      return {
        subject: `Reassigned: ${title}`,
        lines: [
          `Hi ${first},`,
          `${actor} reassigned the task you asked about${task.reassign_new_assignee_name ? ` to ${task.reassign_new_assignee_name}` : ""}.`,
          `Task: ${title}`,
          `It is no longer on your list.`,
          `View it here: ${link}`,
        ],
      };
    case ALERT.REASSIGN_DECLINED:
      return {
        subject: `Reassignment declined: ${title} — due ${due}`,
        lines: [
          `Hi ${first},`,
          `${actor} declined to reassign this task. It stays with you.`,
          `Task: ${title}`,
          `Done when: ${doneWhen}`,
          `Due: ${due}`,
          `Reason: ${task.reassign_decline_reason?.trim() || "(no reason given)"}`,
          `Open it here: ${link}`,
        ],
      };
    default:
      return null;
  }
}

// Escape the small amount of user-supplied text we drop into the HTML body.
function esc(s) {
  return String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

// One HTML paragraph's worth of text: escape first (never trust the task text),
// THEN turn any bare http(s) URL into a real anchor so the "Open it here: …"
// link is clickable instead of dead text. Escaping runs first so the anchor is
// the only markup that can ever reach the body. The plain-text half of the
// email keeps the raw URL untouched — see `text` in sendTaskAlertEmail.
// (Identical to the fix in the task-reminder-sweep edge function.)
function htmlLine(l) {
  return esc(l).replace(
    /(https?:\/\/[^\s<]+)/g,
    '<a href="$1" style="color:#2563eb;text-decoration:underline">$1</a>',
  );
}

function linesToHtml(lines) {
  return lines.map((l) => `<p>${htmlLine(l)}</p>`).join("\n");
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
 * @param opts.task       the task row (title, acceptance_criteria, due_date,
 *                        review_note, submitted_at, attachments, …)
 * @param opts.alertType  one of TASK_ALERT_TYPES
 * @param opts.recipientUserId  user_profile.id of the person to email
 * @param opts.actorName  display name of who performed the action (optional)
 * @param opts.commentBody  the comment text, for ALERT.COMMENT only (optional)
 */
export async function sendTaskAlertEmail(base44, { task, alertType, recipientUserId, actorName, commentBody }) {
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
    const to = recipient?.email?.trim();
    if (!to) return false; // no email on file → skip silently (in-app alert still stands)

    const built = buildEmail(alertType, { task, recipient, actorName, commentBody });
    if (!built) return false;

    // Attach to the hidden per-task thread so the send is logged like other mail.
    let threadId = null;
    try {
      const thread = await getOrCreateTaskThread(base44, task);
      threadId = thread?.id || null;
    } catch (e) {
      console.warn("[taskAlertEmails] thread getOrCreate failed; sending unlogged", e);
    }

    const text = built.lines.join("\n\n");
    const body_html = linesToHtml(built.lines);

    // Single recipient only — no cc, no bcc. Internal staff notification must reach
    // the real person, so it skips SANDBOX_MODE / SANDBOX_REDIRECT_EMAIL for THIS
    // message only. The SERVER decides that: crm-send-messages grants the skip for
    // `purpose: "task_alert"` from this sender to an active CRM login, and ignores
    // the request flag (supabase/functions/_shared/crmSendBypass.ts).
    // `bypass_sandbox: true` is still sent ONLY so a not-yet-redeployed (older)
    // function keeps working; the new function never reads it for a browser login.
    // Remove it once the new function is live.
    await base44.functions.invoke("crmSendMessage", {
      type: "email",
      purpose: "task_alert",
      bypass_sandbox: true,
      to_email: to,
      from_email: TASK_FROM_EMAIL,
      from_display_name: TASK_FROM_NAME,
      reply_to_email: TASK_REPLY_TO,
      thread_id: threadId || undefined,
      conversation_id: threadId || undefined,
      subject: built.subject,
      text,
      body_html,
    });
    return true;
  } catch (e) {
    // Never let an email problem surface to the task flow.
    console.warn("[taskAlertEmails] send failed (non-blocking)", e);
    return false;
  }
}
