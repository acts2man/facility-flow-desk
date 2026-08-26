// Task Module — system_alert integration.
//
// The Task module does NOT introduce a new notification system. It writes into
// the existing `system_alert` table using alert_domain='task', following the
// exact insert shape the existing alert generators use (see e.g.
// supabase/functions-snapshot/fire_activation_incomplete_alert.sql):
//   alert_type, alert_domain, severity, assigned_to_user_id, title, description,
//   action_url, context_key, source_entity_type, source_entity_id,
//   triggered_by_action, escalation_status.
//
// NOTE ON assigned_to_user_id: the column is TEXT while user_profile.id is uuid,
// so every write casts the id to a string (String(...)) and every read compares
// as a string. This keeps the targeting consistent between writer and reader.
//
// Idempotency: every task alert carries a deterministic context_key
// (`${alert_type}_${task.id}`); we never insert a second unresolved row for the
// same key — matching the "already processed" guard the SQL generators use.

import { sendTaskAlertEmail } from "./taskAlertEmails";

// Alert types owned by this module (alert_domain='task').
export const TASK_ALERT_TYPES = {
  ASSIGNED: "task_assigned",
  REWORK: "task_rework",
  REVIEW_PENDING: "task_review_pending",
  OVERDUE: "task_overdue",
  // New-comment notification to the OTHER parties on a task. Unlike the alerts
  // above (one per task, each targeting a single role), a comment alert is
  // per-recipient — see notifyTaskComment in src/lib/taskComments.js — so its
  // context_key includes the recipient id.
  COMMENT: "task_comment",
  // Created server-side by the task-reminder-sweep edge function. Listed here so
  // the on-submit/approve resolve logic can clear them; the frontend never
  // creates these itself.
  REMINDER: "task_reminder",
  ESCALATED: "task_escalated",
  // A reviewer's QUESTION back to the assignee. Deliberately its OWN type
  // rather than a reuse of REWORK: a question is not a rejection. It must never
  // read as "sent back" in the assignee's alert list or inbox, and — the whole
  // point of the action — it never increments rework_count. See
  // askQuestionMutation in src/pages/Tasks.jsx.
  QUESTION: "task_question",
};

// Deep-link target for a task alert. The Tasks page reads ?task=<id> to focus a
// row (the whole module lives on one route in v1).
function taskActionUrl(taskId) {
  return `/tasks?task=${taskId}`;
}

function contextKeyFor(alertType, taskId) {
  return `${alertType}_${taskId}`;
}

function copyFor(alertType, task) {
  const title = task.title || "Task";
  const due = task.due_date ? ` (due ${task.due_date})` : "";
  switch (alertType) {
    case TASK_ALERT_TYPES.ASSIGNED:
      return {
        title: `New task: ${title}${due}`,
        description: task.acceptance_criteria
          ? `Done when: ${task.acceptance_criteria}`
          : "A task was assigned to you.",
      };
    case TASK_ALERT_TYPES.REWORK:
      return {
        title: `Sent back: ${title}`,
        description: task.review_note
          ? `Reviewer note: ${task.review_note}`
          : "Your task was sent back for rework.",
      };
    case TASK_ALERT_TYPES.REVIEW_PENDING:
      return {
        title: `Review requested: ${title}`,
        description: "A task was submitted and is waiting for your review.",
      };
    case TASK_ALERT_TYPES.OVERDUE:
      return {
        title: `Overdue task: ${title}`,
        description: task.due_date ? `Was due ${task.due_date}.` : "This task is overdue.",
      };
    // The question text rides in on a transient `question_body` field the caller
    // spreads onto the task (same trick REWORK uses with review_note).
    case TASK_ALERT_TYPES.QUESTION:
      return {
        title: `Question on: ${title}`,
        description: task.question_body
          ? `Question: ${task.question_body}`
          : "Your reviewer asked a question about this task.",
      };
    // Manual escalation from the Tasks page. Same alert_type / context_key the
    // daily sweep uses, so the two can never stack on one task.
    case TASK_ALERT_TYPES.ESCALATED:
      return {
        title: `Escalated: ${title}`,
        description: task.due_date
          ? `This task was escalated to you. Due ${task.due_date}.`
          : "This task was escalated to you.",
      };
    default:
      return { title, description: "" };
  }
}

/**
 * Insert a task alert into system_alert (idempotent on context_key). No-op when
 * there is no target user, or an unresolved alert with the same context_key
 * already exists.
 *
 * On a FRESH insert (not an idempotency skip) we also fire an outbound email
 * notification to the same target — see sendTaskAlertEmail. The email inherits
 * this function's idempotency for free: if the context_key guard trips, we
 * return early and never send. The email is best-effort (its own try/catch) and
 * never blocks or fails alert creation. `actorName` (who performed the action)
 * is passed straight through to the email body; it has no effect on the in-app
 * alert. `commentBody` is likewise email-only — the free-text the action carried
 * (a reviewer's question, a comment) — and is ignored by alert types whose email
 * copy doesn't use it.
 *
 * @returns the created (or existing) alert row, or null when skipped.
 */
export async function createTaskAlert(base44, { task, alertType, severity, assignedToUserId, actorName, commentBody }) {
  if (!task?.id || !assignedToUserId) return null;

  const context_key = contextKeyFor(alertType, task.id);

  // "Already processed" guard — never stack a second unresolved alert of the
  // same kind for the same task. (Also gates the email: no second email either.)
  const existing = await base44.entities.SystemAlert.filter({
    context_key,
    resolved_at: null,
  });
  if (Array.isArray(existing) && existing.length > 0) return existing[0];

  const { title, description } = copyFor(alertType, task);

  const created = await base44.entities.SystemAlert.create({
    alert_type: alertType,
    alert_domain: "task",
    severity,
    assigned_to_user_id: String(assignedToUserId), // text column ← uuid cast
    title,
    description,
    action_url: taskActionUrl(task.id),
    context_key,
    source_entity_type: "task",
    source_entity_id: task.id,
    triggered_by_action: "task_module",
    escalation_status: "none",
  });

  // Fresh alert → send the matching email (best-effort, non-blocking). We do NOT
  // await this so a slow/failed send never delays the task mutation; the email
  // module swallows its own errors.
  sendTaskAlertEmail(base44, {
    task,
    alertType,
    recipientUserId: assignedToUserId,
    actorName,
    commentBody,
  });

  return created;
}

/**
 * Resolve (set resolved_at) unresolved task alerts for a task so we never leave
 * orphaned alerts behind. Optionally restrict to specific alert_type(s).
 *
 * @param {string[]} [opts.types] only resolve these alert_types (default: all)
 * @param {string}   [opts.resolvedBy] audit attribution
 */
export async function resolveTaskAlerts(base44, taskId, opts = {}) {
  if (!taskId) return;
  const { types, resolvedBy } = opts;
  const open = await base44.entities.SystemAlert.filter({
    source_entity_type: "task",
    source_entity_id: taskId,
    resolved_at: null,
  });
  const toResolve = (Array.isArray(open) ? open : []).filter(
    (a) => !types || types.includes(a.alert_type),
  );
  await Promise.all(
    toResolve.map((a) =>
      base44.entities.SystemAlert.update(a.id, {
        resolved_at: new Date().toISOString(),
        resolved_by: resolvedBy || "task_module",
      }),
    ),
  );
}

/**
 * Append one row to the task_event lifecycle audit (the basis for cycle-time
 * metrics — see v_task_metrics). Best-effort: a logging hiccup must never block
 * the task mutation that triggered it. Status changes from the UI pass an
 * actorId (the acting user); the scheduled sweep writes its own reminded/
 * escalated rows server-side with a null actor.
 *
 * @param {string} event  created|submitted|approved|sent_back|reminded|escalated|
 *                        cancelled|edited|question_asked|change_requested|reopened
 */
export async function writeTaskEvent(base44, { taskId, event, fromStatus, toStatus, actorId, detail }) {
  if (!taskId || !event) return;
  try {
    await base44.entities.TaskEvent.create({
      task_id: taskId,
      event,
      from_status: fromStatus || null,
      to_status: toStatus || null,
      actor_id: actorId || null,
      detail: detail || null,
    });
  } catch (e) {
    console.warn("[taskAlerts] writeTaskEvent failed (non-blocking)", e);
  }
}
