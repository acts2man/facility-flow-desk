// Task Module — comment threads (progress updates + review discussion).
//
// A comment is the "report progress without submitting for review" path: it
// writes a public.task_comment row, stamps task.last_activity_at, and notifies
// the OTHER parties on the task. It never changes task.status.
//
// The unified task timeline (see TaskTimeline in src/pages/Tasks.jsx) merges
// these task_comment rows with the task_event lifecycle rows, so a comment is
// deliberately NOT also written as a task_event — that would double it up.
//
// Accountability rules (Step 6 of the spec):
//   • No hard deletes — ever.
//   • Authors may edit ONLY their own comment, and only within 15 minutes of
//     posting; every edit records edited_at. Both rules are enforced here (the
//     table is reachable only through the app's Supabase client).
//
// Notification throttle (Step 4): at most ONE unresolved task_comment alert per
// task per recipient. If one is already open we refresh it in place and do NOT
// send another email — the next email waits until the recipient has viewed the
// task (which resolves their alert; see markTaskCommentsViewed). This keeps a
// busy back-and-forth from emailing on every message.

import { TASK_ALERT_TYPES } from "./taskAlerts";
import { sendTaskAlertEmail } from "./taskAlertEmails";
import { CLEAR_SNOOZE } from "./taskSnooze";
import { notifyApprovalAnswer } from "./approvalQuestions";

// How long after posting an author may still edit their own comment.
export const COMMENT_EDIT_WINDOW_MS = 15 * 60 * 1000;

// Millis since a comment was created, using the same instant basis on both
// sides (created_at is a timestamptz → ISO). Returns Infinity when unparseable
// so an unknown timestamp is treated as "past the edit window" (safe default).
function ageMs(createdAt) {
  const t = Date.parse(createdAt);
  return Number.isNaN(t) ? Infinity : Date.now() - t;
}

/**
 * True when `userId` may still edit the given comment: they authored it AND it
 * is within the 15-minute window. Used to gate the edit affordance in the UI
 * and re-checked in editTaskComment before writing.
 */
export function canEditComment(comment, userId) {
  if (!comment || !userId) return false;
  if (comment.author_id !== userId) return false;
  return ageMs(comment.created_at) <= COMMENT_EDIT_WINDOW_MS;
}

/**
 * Post a new comment on a task. Writes the task_comment row, stamps
 * task.last_activity_at, and fires the throttled notifications. Returns the
 * created row.
 *
 * @param opts.task         the task row (needs id, title, and the party ids)
 * @param opts.body         the comment text (required, non-empty)
 * @param opts.attachments  array of { name, url, uploaded_at, uploaded_by }
 * @param opts.author       the acting user ({ id, ...profile }) — never notified
 * @param opts.authorName   display name of the author, for the notifications
 */
export async function postTaskComment(base44, { task, body, attachments = [], author, authorName }) {
  const text = String(body ?? "").trim();
  if (!task?.id || !text) throw new Error("A comment needs a task and a message.");

  const created = await base44.entities.TaskComment.create({
    task_id: task.id,
    author_id: author?.id || null,
    body: text,
    attachments: Array.isArray(attachments) ? attachments : [],
  });

  // Every meaningful touch bumps last_activity_at (drives the silence marker).
  await stampActivity(base44, task.id);

  // Notify the other parties (best-effort — never block the post).
  try {
    await notifyTaskComment(base44, { task, commentBody: text, author, authorName });
  } catch (e) {
    console.warn("[taskComments] notifyTaskComment failed (non-blocking)", e);
  }

  // Approval request: the database labels the requester's comment 'reply' when
  // it answers an open question (see src/lib/approvalQuestions.js). On an
  // approval request the generic comment alert above only reaches the
  // requester, so the person who ASKED is told here.
  if (created?.kind === "reply") {
    try {
      await notifyApprovalAnswer(base44, { task, reply: created, authorName });
    } catch (e) {
      console.warn("[taskComments] notifyApprovalAnswer failed (non-blocking)", e);
    }
  }

  return created;
}

/**
 * Edit an existing comment. Enforces author-only + the 15-minute window, and
 * records edited_at. Never deletes. Throws if the edit isn't allowed so the
 * caller can surface it.
 */
export async function editTaskComment(base44, { comment, body, userId }) {
  const text = String(body ?? "").trim();
  if (!text) throw new Error("A comment can't be empty.");
  if (!canEditComment(comment, userId)) {
    throw new Error("You can only edit your own comment within 15 minutes of posting.");
  }
  return base44.entities.TaskComment.update(comment.id, {
    body: text,
    edited_at: new Date().toISOString(),
  });
}

/**
 * Stamp task.last_activity_at = now(). Called on comment, submit, approve, and
 * send-back. Best-effort: a failure here must not fail the surrounding action.
 *
 * Activity also CANCELS any outstanding snooze (CLEAR_SNOOZE). Someone talking
 * on the thread is someone working the task now — leaving it hidden behind a
 * stale snoozed_until would bury live work. See src/lib/taskSnooze.js.
 */
export async function stampActivity(base44, taskId) {
  if (!taskId) return;
  try {
    await base44.entities.Task.update(taskId, {
      last_activity_at: new Date().toISOString(),
      ...CLEAR_SNOOZE,
    });
  } catch (e) {
    console.warn("[taskComments] stampActivity failed (non-blocking)", e);
  }
}

// Deterministic per-recipient context_key for a comment alert.
function commentContextKey(taskId, recipientId) {
  return `${TASK_ALERT_TYPES.COMMENT}_${taskId}_${recipientId}`;
}

/**
 * Notify the other parties on a task about a new comment. Recipients = the
 * distinct set of { assigned_to, reviewer_id, assigned_by } MINUS the author.
 *
 * Throttle: for each recipient we key an alert on
 * `task_comment_<taskId>_<recipientId>`. If an unresolved one already exists we
 * refresh it in place and send NO email (the recipient hasn't caught up yet).
 * Only a FRESH alert triggers an email — so once they view the task (which
 * resolves the alert) the next comment emails again.
 */
export async function notifyTaskComment(base44, { task, commentBody, author, authorName }) {
  if (!task?.id) return;
  const authorId = author?.id || null;
  const recipients = [...new Set(
    [task.assigned_to, task.reviewer_id, task.assigned_by].filter((id) => id && id !== authorId),
  )];
  if (recipients.length === 0) return;

  const actor = authorName || "A teammate";
  const title = task.title || "Task";
  const description = truncate(`${actor}: ${String(commentBody ?? "").trim()}`, 240);

  for (const recipientId of recipients) {
    const context_key = commentContextKey(task.id, recipientId);
    let existing = [];
    try {
      existing = await base44.entities.SystemAlert.filter({ context_key, resolved_at: null });
    } catch (e) {
      console.warn("[taskComments] alert lookup failed", e);
    }

    if (Array.isArray(existing) && existing.length > 0) {
      // Already an open, unviewed comment alert → refresh it, no second email.
      try {
        await base44.entities.SystemAlert.update(existing[0].id, {
          title: `New update: ${title}`,
          description,
          triggered_at: new Date().toISOString(),
        });
      } catch (e) {
        console.warn("[taskComments] alert refresh failed", e);
      }
      continue;
    }

    // Fresh alert → create it AND send the one email.
    try {
      await base44.entities.SystemAlert.create({
        alert_type: TASK_ALERT_TYPES.COMMENT,
        alert_domain: "task",
        severity: "info",
        assigned_to_user_id: String(recipientId), // text column ← uuid cast
        title: `New update: ${title}`,
        description,
        action_url: `/tasks?task=${task.id}`,
        context_key,
        source_entity_type: "task",
        source_entity_id: task.id,
        triggered_by_action: "task_comment",
        escalation_status: "none",
      });
    } catch (e) {
      console.warn("[taskComments] alert create failed", e);
      continue; // if the alert didn't land, don't email either
    }

    // Non-awaited: a slow/failed send must not delay the post.
    sendTaskAlertEmail(base44, {
      task,
      alertType: TASK_ALERT_TYPES.COMMENT,
      recipientUserId: recipientId,
      actorName: actor,
      commentBody,
    });
  }
}

/**
 * Mark that `viewerId` has viewed a task's thread: resolve their unresolved
 * task_comment alert(s) for the task. This is the signal that re-arms email —
 * the next comment after a view creates a fresh alert (and thus a fresh email).
 * Best-effort and idempotent.
 */
export async function markTaskCommentsViewed(base44, { taskId, viewerId }) {
  if (!taskId || !viewerId) return;
  try {
    const open = await base44.entities.SystemAlert.filter({
      context_key: commentContextKey(taskId, viewerId),
      resolved_at: null,
    });
    await Promise.all(
      (Array.isArray(open) ? open : []).map((a) =>
        base44.entities.SystemAlert.update(a.id, {
          resolved_at: new Date().toISOString(),
          resolved_by: "task_comment_viewed",
        }),
      ),
    );
  } catch (e) {
    console.warn("[taskComments] markTaskCommentsViewed failed (non-blocking)", e);
  }
}

function truncate(s, n) {
  const str = String(s ?? "");
  return str.length > n ? `${str.slice(0, n)}…` : str;
}
