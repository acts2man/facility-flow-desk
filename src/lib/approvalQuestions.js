/**
 * "Ask a question" on an approval request — the approver's THIRD option next to
 * Approve and Decline.
 *
 * A question is NOT a decision. It never touches task.status, approved_by,
 * closed_at or review_note, so it can never trip "the first decision closes the
 * request" (claimApprovalDecision only matches status='pending', which a
 * question leaves alone). Approve and Decline stay available while a question
 * is open.
 *
 * WHERE THE STATE LIVES (database — supabase/migrations/
 * 20261001170620_approval_questions_resident_notes.sql):
 *   • task_comment.kind = 'question' for a question. Any later comment from the
 *     REQUESTER (task.assigned_to / assigned_by) is re-labelled 'reply' by a
 *     trigger, whichever composer wrote it.
 *   • task.question_pending_since is set by the first unanswered question and
 *     cleared by the reply — the "Question pending" badge reads it.
 *   • The same triggers mirror every question / reply / decision into the
 *     linked resident's billing_general note.
 *
 * This module only writes the question row and sends the notifications. The
 * pure helpers at the top are unit-tested.
 */

import { isApprovalRequest } from "./taskApprovals";
import { TASK_ALERT_TYPES, createTaskAlert, resolveTaskAlerts } from "./taskAlerts";
import { CLEAR_SNOOZE } from "./taskSnooze";

/** True while an approval request has an unanswered question. Only an OPEN
 *  request shows it — once decided, the question no longer blocks anything. */
export function isQuestionPending(task) {
  return isApprovalRequest(task) && task?.status === "pending" && !!task?.question_pending_since;
}

/** Who a question goes to: the requester and the assignee (on an approval
 *  request both are normally the requester), never the person asking. */
export function approvalQuestionRecipients(task, askerId) {
  return [...new Set([task?.assigned_by, task?.assigned_to].filter(Boolean))].filter(
    (id) => id !== askerId,
  );
}

/**
 * Who is waiting on an answer when `reply` lands: the authors of every
 * question posted after the previous reply (and before this one). The person
 * replying is never notified about their own answer.
 *
 * @param comments  the task's task_comment rows (any order)
 * @param reply     the reply row just written (kind === 'reply')
 */
export function questionAskersAnsweredBy(comments, reply) {
  if (!reply) return [];
  const at = (c) => String(c?.created_at || "");
  const sorted = [...(comments || [])].sort((a, b) => at(a).localeCompare(at(b)));
  const prevReply = sorted
    .filter((c) => c.kind === "reply" && c.id !== reply.id && at(c) <= at(reply))
    .pop();
  const askers = sorted
    .filter((c) => c.kind === "question")
    .filter((c) => !prevReply || at(c) > at(prevReply))
    .filter((c) => at(c) <= at(reply))
    .map((c) => c.author_id)
    .filter((id) => id && id !== reply.author_id);
  return [...new Set(askers)];
}

/**
 * Post a question on an approval request and notify the requester/assignee.
 * Deliberately does NOT go through postTaskComment: that would also fire the
 * generic "New update" alert + email to the same person, so they would hear
 * about one question twice.
 *
 * @returns the created task_comment row
 */
export async function askApprovalQuestion(base44, { task, question, author, authorName }) {
  const text = String(question ?? "").trim();
  if (!task?.id || !text) throw new Error("A question needs some text.");
  if (!isApprovalRequest(task)) throw new Error("Questions are only for approval requests.");
  if (task.status !== "pending") throw new Error("This request has already been decided.");

  const created = await base44.entities.TaskComment.create({
    task_id: task.id,
    author_id: author?.id || null,
    body: text,
    attachments: [],
    kind: "question",
  });

  // Activity stamp (same as any comment) — never a status change.
  try {
    await base44.entities.Task.update(task.id, {
      last_activity_at: new Date().toISOString(),
      ...CLEAR_SNOOZE,
    });
  } catch (e) {
    console.warn("[approvalQuestions] activity stamp failed (non-blocking)", e);
  }

  for (const recipientId of approvalQuestionRecipients(task, author?.id)) {
    try {
      await createTaskAlert(base44, {
        task: { ...task, question_body: text },
        alertType: TASK_ALERT_TYPES.APPROVAL_QUESTION,
        severity: "info",
        assignedToUserId: recipientId,
        actorName: authorName,
        commentBody: text,
        contextKeySuffix: `${recipientId}_${created.id}`,
      });
    } catch (e) {
      console.warn("[approvalQuestions] question alert failed (non-blocking)", e);
    }
  }
  return created;
}

/**
 * The requester just replied (the comment came back from the database with
 * kind = 'reply'). Clear the requester's open question alerts and tell each
 * asker. Best-effort — never blocks the post.
 *
 * @param opts.task      the task row
 * @param opts.reply     the reply task_comment row
 * @param opts.comments  the task's comments (loaded here when omitted)
 */
export async function notifyApprovalAnswer(base44, { task, reply, comments, authorName }) {
  if (!task?.id || reply?.kind !== "reply") return;
  try {
    await resolveTaskAlerts(base44, task.id, {
      types: [TASK_ALERT_TYPES.APPROVAL_QUESTION],
      resolvedBy: "approval_question_answered",
    });
  } catch (e) {
    console.warn("[approvalQuestions] resolving question alerts failed", e);
  }

  let rows = comments;
  if (!Array.isArray(rows)) {
    try {
      rows = await base44.entities.TaskComment.filter({ task_id: task.id }, "created_at", 500);
    } catch (e) {
      console.warn("[approvalQuestions] loading comments failed", e);
      rows = [];
    }
  }

  for (const askerId of questionAskersAnsweredBy(rows, reply)) {
    try {
      await createTaskAlert(base44, {
        task: { ...task, answer_body: reply.body },
        alertType: TASK_ALERT_TYPES.APPROVAL_ANSWERED,
        severity: "info",
        assignedToUserId: askerId,
        actorName: authorName,
        commentBody: reply.body,
        contextKeySuffix: `${askerId}_${reply.id}`,
      });
    } catch (e) {
      console.warn("[approvalQuestions] answer alert failed (non-blocking)", e);
    }
  }
}
