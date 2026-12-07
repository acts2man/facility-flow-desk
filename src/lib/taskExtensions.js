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

/** The FIRST extension on a task applies at once but is limited to this many days after the current due date (the database CHECKs it). */
export const EXTENSION_FIRST_MAX_DAYS = 7;

export const EXTENSION_STATUS_APPLIED = "applied";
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

/** yyyy-mm-dd plus n calendar days, with no time zone in play (UTC arithmetic on a date-only value, formatted back by hand). */
export function addDays(ymd, n) {
  if (!ymd) return "";
  const [y, m, d] = String(ymd).split("-").map(Number);
  const t = new Date(Date.UTC(y, m - 1, d + n));
  const pad = (x) => String(x).padStart(2, "0");
  return `${t.getUTCFullYear()}-${pad(t.getUTCMonth() + 1)}-${pad(t.getUTCDate())}`;
}

/**
 * Is the next request on this task her FREE first extension? The database decides (task_extension_free_available) and counts from the
 * request records: only an extension she made herself through task_extension_submit() uses it up. The task's due date or its
 * original_due_date say nothing about it, because an executive, the owner, Operations or a script may have moved the date.
 * `free` is the database's answer: true / false, or null / undefined when it is not known yet (then the screen does not guess).
 */
export function isFirstExtension(free) {
  return free === true;
}

/** The latest date the first extension may pick. */
export function firstExtensionMaxDate(currentDueDate) {
  return addDays(currentDueDate, EXTENSION_FIRST_MAX_DAYS);
}

/** Calendar days are compared as plain yyyy-mm-dd strings (never a UTC slice of a timestamp). */
export function dateProblem(newDate, currentDueDate, today, { first = false } = {}) {
  if (!newDate) return "Pick the new date.";
  if (today && newDate < today) return "The new date cannot be in the past.";
  if (currentDueDate && newDate <= currentDueDate) return "The new date has to be after the current due date.";
  if (first && currentDueDate && newDate > firstExtensionMaxDate(currentDueDate)) {
    return `Your first extension can be at most ${EXTENSION_FIRST_MAX_DAYS} days after the current due date. Ask again after it for more.`;
  }
  return "";
}

/**
 * Whether the task detail should offer "Ask for more time".
 * Mirrors the first checks of task_extension_submit; the database re-checks every one of them.
 * @param {object} p
 * @param {object} p.task
 * @param {string} p.userId           the signed-in user's id
 * @param {boolean} p.isOverseer      the viewer holds the home_overseer role
 * @param {object|null} p.pendingRequest  a request of hers on this task that is still waiting for a decision (one at a time)
 */
export function canAskForExtension({ task, userId, isOverseer, pendingRequest }) {
  if (!task || !userId || !isOverseer) return false;
  if (task.assigned_to !== userId) return false;
  if (!OPEN_STATUSES.includes(task.status)) return false;
  const type = task.task_type || "task";
  if (type !== "task" || EXTENSION_EXCLUDED_TASK_TYPES.includes(type)) return false;
  if (!task.due_date) return false;
  if (pendingRequest) return false;
  return true;
}

/** The request that is waiting for a decision, if any. */
export function pendingRequestOf(requests) {
  return (Array.isArray(requests) ? requests : []).find((r) => r.status === EXTENSION_STATUS_PENDING) || null;
}

/** Plain-words line for one request. */
export function requestStatusLine(request) {
  if (!request) return "";
  if (request.status === EXTENSION_STATUS_PENDING) return `Waiting for approval: you asked for ${request.requested_due_date}. The due date stays ${request.previous_due_date} until an approver decides.`;
  if (request.status === EXTENSION_STATUS_APPLIED) return `Your first extension was applied: the due date moved to ${request.requested_due_date}.`;
  if (request.status === EXTENSION_STATUS_APPROVED) return `Approved: the new due date is ${request.requested_due_date}.`;
  if (request.status === EXTENSION_STATUS_DECLINED) {
    return `Declined${request.resolution_note ? `: ${request.resolution_note}` : "."} The due date stays ${request.previous_due_date}. You may ask again.`;
  }
  return "";
}

/** The one line to show above the form: the pending request, else the latest decision (newest first). */
export function latestRequestLine(requests) {
  const list = Array.isArray(requests) ? requests : [];
  return requestStatusLine(pendingRequestOf(list) || list[0] || null);
}

/** The note under the form: says whether this request applies now or needs an approver. */
export function extensionModeNote(free) {
  if (free === true) {
    return `This is your first extension on this task: it takes effect now (up to ${EXTENSION_FIRST_MAX_DAYS} days later) and the Team Leads, Home Director and Operations are told. Any later one needs an approver.`;
  }
  if (free === false) {
    return "You have already used your one extension on this task. This request needs an approver's yes, and the date does not change until then.";
  }
  return `Your first extension on a task takes effect now (up to ${EXTENSION_FIRST_MAX_DAYS} days later); any later one needs an approver's yes. The system decides which this is when you send it.`;
}

/** The sentence for a failed call: the database's own message when it wrote one for the person, else a plain fallback. */
export function explainExtensionError(error) {
  const code = error?.code;
  const message = String(error?.message || "").trim();
  if (code === "23505") return "This task already has a request for more time waiting for a decision.";
  if (code === "42501" || code === "22023" || code === "P0002") return message || "That could not be done.";
  return message || "Something went wrong. Nothing was changed.";
}

/** Normalise task_extension_decide's answer. `claimed: false` means somebody else decided first. */
export function parseDecision(data) {
  const claimed = !!data?.claimed;
  return { claimed, status: data?.status || null, dueDate: data?.due_date || null };
}
