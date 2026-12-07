/**
 * Overseer task extension requests: the pure rules (no network, no React).
 *
 * The database is the authority (migration 20261207002800_overseer_task_extension_requests.sql: task_extension_submit /
 * task_extension_decide / task_extension_inbox, and the trigger that stops an overseer moving her own due date). Everything here only
 * decides what the screen offers. `taskExtensions.test.js` pins the two limits below against the migration's own text, so the screen
 * cannot say 20-500 while the database says something else.
 */

export const EXTENSION_REASON_MIN = 20;
export const EXTENSION_REASON_MAX = 500;

export const EXTENSION_STATUS_PENDING = "pending";
export const EXTENSION_STATUS_APPROVED = "approved";
export const EXTENSION_STATUS_DECLINED = "declined";

// Task types with their own fixed due-date rules. Never offered an extension (the database refuses them too).
export const EXTENSION_EXCLUDED_TASK_TYPES = ["walkthrough_item", "mar_check_item", "recurring_task", "past_due_timesheets"];

const OPEN_STATUSES = ["pending", "rework"];

/** The reason as the database counts it: trimmed. */
export function reasonLength(reason) {
  return String(reason ?? "").trim().length;
}

/** "" when the reason is fine, else the sentence to show under the box. */
export function reasonProblem(reason) {
  const n = reasonLength(reason);
  if (n < EXTENSION_REASON_MIN) return `Say why in at least ${EXTENSION_REASON_MIN} characters (${n} so far).`;
  if (n > EXTENSION_REASON_MAX) return `Keep it to ${EXTENSION_REASON_MAX} characters or fewer (${n} now).`;
  return "";
}

/** Calendar days are compared as plain yyyy-mm-dd strings (never a UTC slice of a timestamp). */
export function dateProblem(newDate, currentDueDate, today) {
  if (!newDate) return "Pick the new date.";
  if (today && newDate < today) return "The new date cannot be in the past.";
  if (currentDueDate && newDate <= currentDueDate) return "The new date has to be after the current due date.";
  return "";
}

/**
 * Whether the task detail should offer "Ask for more time".
 * Mirrors the first checks of task_extension_submit; the database re-checks every one of them.
 * @param {object} p
 * @param {object} p.task
 * @param {string} p.userId       the signed-in user's id
 * @param {boolean} p.isOverseer  the viewer holds the home_overseer role
 * @param {object|null} p.request the viewer's existing request for this task, if any (one per task, ever)
 */
export function canAskForExtension({ task, userId, isOverseer, request }) {
  if (!task || !userId || !isOverseer) return false;
  if (task.assigned_to !== userId) return false;
  if (!OPEN_STATUSES.includes(task.status)) return false;
  const type = task.task_type || "task";
  if (type !== "task" || EXTENSION_EXCLUDED_TASK_TYPES.includes(type)) return false;
  if (!task.due_date) return false;
  if (request) return false;
  return true;
}

/** Plain-words status line for a request. */
export function requestStatusLine(request) {
  if (!request) return "";
  if (request.status === EXTENSION_STATUS_PENDING) return `Waiting for approval: you asked for ${request.requested_due_date}.`;
  if (request.status === EXTENSION_STATUS_APPROVED) return `Approved: the new due date is ${request.requested_due_date}.`;
  if (request.status === EXTENSION_STATUS_DECLINED) {
    return `Declined${request.resolution_note ? `: ${request.resolution_note}` : "."} The due date stays ${request.previous_due_date}.`;
  }
  return "";
}

/** The sentence for a failed call: the database's own message when it wrote one for the person, else a plain fallback. */
export function explainExtensionError(error) {
  const code = error?.code;
  const message = String(error?.message || "").trim();
  if (code === "23505") return "A request for more time was already made on this task. Only one is allowed.";
  if (code === "42501" || code === "22023" || code === "P0002") return message || "That could not be done.";
  return message || "Something went wrong. Nothing was changed.";
}

/** Normalise task_extension_decide's answer. `claimed: false` means somebody else decided first. */
export function parseDecision(data) {
  const claimed = !!data?.claimed;
  return { claimed, status: data?.status || null, dueDate: data?.due_date || null };
}
