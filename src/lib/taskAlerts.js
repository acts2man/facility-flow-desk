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

import { format } from "date-fns";

// Alert types owned by this module (alert_domain='task').
export const TASK_ALERT_TYPES = {
  ASSIGNED: "task_assigned",
  REWORK: "task_rework",
  REVIEW_PENDING: "task_review_pending",
  OVERDUE: "task_overdue",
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
    default:
      return { title, description: "" };
  }
}

/**
 * Insert a task alert into system_alert (idempotent on context_key). No-op when
 * there is no target user, or an unresolved alert with the same context_key
 * already exists.
 *
 * @returns the created (or existing) alert row, or null when skipped.
 */
export async function createTaskAlert(base44, { task, alertType, severity, assignedToUserId }) {
  if (!task?.id || !assignedToUserId) return null;

  const context_key = contextKeyFor(alertType, task.id);

  // "Already processed" guard — never stack a second unresolved alert of the
  // same kind for the same task.
  const existing = await base44.entities.SystemAlert.filter({
    context_key,
    resolved_at: null,
  });
  if (Array.isArray(existing) && existing.length > 0) return existing[0];

  const { title, description } = copyFor(alertType, task);

  return base44.entities.SystemAlert.create({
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
 * v1 overdue generation "on read". There is intentionally NO pg_cron job in this
 * PR (see PR description) — instead, when the assignee loads their queue we
 * ensure a task_overdue alert exists for each of their still-open, past-due
 * tasks. Idempotent via createTaskAlert's context_key guard.
 *
 * TODO(phase 2): replace this read-time generation with a scheduled
 * (pg_cron / edge-function) sweep so overdue alerts fire even when the assignee
 * never opens the page.
 */
export async function syncOverdueTaskAlerts(base44, tasks, userId) {
  if (!userId || !Array.isArray(tasks)) return;
  const todayStr = format(new Date(), "yyyy-MM-dd");
  const overdue = tasks.filter(
    (t) =>
      t.assigned_to === userId &&
      ["pending", "rework"].includes(t.status) &&
      t.due_date &&
      t.due_date < todayStr,
  );
  await Promise.all(
    overdue.map((t) =>
      createTaskAlert(base44, {
        task: t,
        alertType: TASK_ALERT_TYPES.OVERDUE,
        severity: "warning",
        assignedToUserId: userId,
      }),
    ),
  );
}
