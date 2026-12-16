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

/** Her FREE extension applies at once but only for a new date at most this many days after the current due date (the database CHECKs it). A date further out is sent to an approver instead. */
export const EXTENSION_FIRST_MAX_DAYS = 7;

export const EXTENSION_STATUS_APPLIED = "applied";
export const EXTENSION_STATUS_PENDING = "pending";
export const EXTENSION_STATUS_APPROVED = "approved";
export const EXTENSION_STATUS_DECLINED = "declined";

// Task types with their own fixed due-date rules. Never offered an extension (the database refuses them too).
// Walkthrough and MAR-check tasks were taken off this list on 2026-12-16 (owner decision): they follow the ordinary rule.
export const EXTENSION_EXCLUDED_TASK_TYPES = ["recurring_task", "past_due_timesheets"];

// Task types that may be extended: ordinary tasks and the tasks made from a walkthrough or a MAR check (task_extension_submit).
export const EXTENSION_ALLOWED_TASK_TYPES = ["task", "walkthrough_item", "mar_check_item"];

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
 * Is her FREE extension still unused on this task? The database decides (task_extension_free_available) and counts from the
 * request records: only an extension she made herself through the free route of task_extension_submit() uses it up. The task's due date or its
 * original_due_date say nothing about it, because an executive, the owner, Operations or a script may have moved the date, and a
 * request that went to an approver (a date more than 7 days out) does not use it up either.
 * `free` is the database's answer: true / false, or null / undefined when it is not known yet (then the screen does not guess).
 */
export function isFirstExtension(free) {
  return free === true;
}

/** The latest date the free extension may pick. */
export function firstExtensionMaxDate(currentDueDate) {
  return addDays(currentDueDate, EXTENSION_FIRST_MAX_DAYS);
}

/**
 * Which route will THIS request take? The same rule as task_extension_submit:
 *   "now"      her free extension is unused AND the new date is at most 7 days after the current due date: the date moves at once;
 *   "approval" the free extension is used, or the new date is more than 7 days out: an approver decides, the date stays until then,
 *              and the free extension is NOT used up;
 *   "unknown"  the database has not said whether the free extension is there (null), or she has not picked a date yet while it is.
 * A task that is already more than 7 days overdue has no date that is both in the future and within 7 days of its due date, so every
 * date she can pick is "approval": there is no dead end.
 */
export function extensionRoute(free, newDate, currentDueDate) {
  if (free === false) return "approval";
  if (free !== true) return "unknown";
  if (!newDate || !currentDueDate) return "unknown";
  return newDate <= firstExtensionMaxDate(currentDueDate) ? "now" : "approval";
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
 * @param {string} p.userId           the signed-in user's id
 * @param {boolean} p.isOverseer      the viewer holds the home_overseer role
 * @param {object|null} p.pendingRequest  a request of hers on this task that is still waiting for a decision (one at a time)
 */
export function canAskForExtension({ task, userId, isOverseer, pendingRequest }) {
  if (!task || !userId || !isOverseer) return false;
  if (task.assigned_to !== userId) return false;
  if (!OPEN_STATUSES.includes(task.status)) return false;
  const type = task.task_type || "task";
  if (!EXTENSION_ALLOWED_TASK_TYPES.includes(type) || EXTENSION_EXCLUDED_TASK_TYPES.includes(type)) return false;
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

/** The note under the form: says whether THIS request applies now or goes to an approver, and what happens to her free extension. */
export function extensionModeNote(free, newDate, currentDueDate) {
  const route = extensionRoute(free, newDate, currentDueDate);
  if (route === "now") {
    return `This uses your one extension on this task: it takes effect now (a new date up to ${EXTENSION_FIRST_MAX_DAYS} days after the current one) and the Team Leads, Home Director and Operations are told. Any later one needs an approver.`;
  }
  if (route === "approval" && free === true) {
    return `That is more than ${EXTENSION_FIRST_MAX_DAYS} days after the current due date, so it goes to an approver and the date does not change until they decide. It does NOT use up your one extension (a date up to ${EXTENSION_FIRST_MAX_DAYS} days later still takes effect at once).`;
  }
  if (route === "approval") {
    return "You have already used your one extension on this task. This request needs an approver's yes, and the date does not change until then.";
  }
  if (free === true) {
    return `A new date up to ${EXTENSION_FIRST_MAX_DAYS} days after the current due date takes effect now and uses your one extension. A date further out goes to an approver, the date stays until they decide, and your extension is not used up.`;
  }
  return `A new date up to ${EXTENSION_FIRST_MAX_DAYS} days after the current due date takes effect now the first time; any other request needs an approver's yes. The system decides which this is when you send it.`;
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
