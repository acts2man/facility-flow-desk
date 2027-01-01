// The ONLY words a task email or a task phone notification may carry.
//
// Owner rule (2026-12-31): a task alert says how many and what kind, and "Open the CRM." It never carries a
// resident, a person, a home, a task title, an amount, a comment or any other typed text, because an email and a
// phone lock screen are outside the CRM's sign-in. The details stay on the Tasks page.
//
// Used by task-reminder-sweep, send-alert-task-emails, src/lib/taskAlertEmails.js (they build the sentence) and by
// crm-send-messages (which REBUILDS every task email from privateTaskMail(), so an old browser tab or a new sender
// that passes other words still sends only these). No imports on purpose: Deno, Vite and vitest all load it.

export const CRM_URL = "https://sacseniorcarecrm.com";
export const TASK_FROM_NAME = "Sacramento Senior Care — Tasks";
const OPEN = "Open the CRM.";

/** Used whenever the words we were given are not on the list below. */
export const FALLBACK_SUBJECT = `You have a task update. ${OPEN}`;

/** One fixed sentence per event (keys = TASK_ALERT_TYPES in src/lib/taskAlerts.js). */
export const EVENT_SUBJECTS: Record<string, string> = {
  task_comment: `You have a new comment on a task. ${OPEN}`,
  task_assigned: `You have 1 new task. ${OPEN}`,
  task_rework: `A task was sent back to you. ${OPEN}`,
  task_review_pending: `You have a task ready for review. ${OPEN}`,
  task_overdue: `You have 1 task overdue. ${OPEN}`,
  task_question: `You have a question on a task. ${OPEN}`,
  task_approval_question: `You have a question on an approval request. ${OPEN}`,
  task_approval_answered: `You have an answer on an approval request. ${OPEN}`,
  task_escalated: `You have 1 task to follow up on. ${OPEN}`,
  task_approval_requested: `You have an approval waiting for your decision. ${OPEN}`,
  task_approval_granted: `Your request was approved. ${OPEN}`,
  task_approval_declined: `Your request was declined. ${OPEN}`,
  task_error_reported: `You have a possible correction to look at. ${OPEN}`,
  task_error_closed: `A possible correction was closed. ${OPEN}`,
  task_reassign_requested: `You have a reassignment request. ${OPEN}`,
  task_reassigned: `A task was reassigned. ${OPEN}`,
  task_reassign_declined: `A reassignment request was declined. ${OPEN}`,
};

export const eventSubject = (type: unknown): string =>
  (typeof type === "string" && Object.prototype.hasOwnProperty.call(EVENT_SUBJECTS, type)) ? EVENT_SUBJECTS[type] : FALLBACK_SUBJECT;

const tasksWord = (n: number) => `${n} task${n === 1 ? "" : "s"}`;
const joinAnd = (p: string[]) => p.length < 2 ? (p[0] ?? "") : `${p.slice(0, -1).join(", ")} and ${p[p.length - 1]}`;
const whole = (n: unknown) => (Number.isInteger(n) && (n as number) > 0 ? (n as number) : 0);

export type TaskCounts = { overdue?: number; dueToday?: number; dueSoon?: number; followUp?: number };

/** "You have 3 tasks overdue, 2 tasks due today and 1 task due soon. Open the CRM." */
export function countsSubject(c: TaskCounts): string {
  const parts: string[] = [];
  if (whole(c.overdue)) parts.push(`${tasksWord(whole(c.overdue))} overdue`);
  if (whole(c.dueToday)) parts.push(`${tasksWord(whole(c.dueToday))} due today`);
  if (whole(c.dueSoon)) parts.push(`${tasksWord(whole(c.dueSoon))} due soon`);
  if (whole(c.followUp)) parts.push(`${tasksWord(whole(c.followUp))} to follow up on`);
  return parts.length ? `You have ${joinAnd(parts)}. ${OPEN}` : FALLBACK_SUBJECT;
}

export const newTasksSubject = (n: number): string =>
  whole(n) ? `You have ${whole(n)} new task${n === 1 ? "" : "s"}. ${OPEN}` : FALLBACK_SUBJECT;

const ITEM = "\\d{1,5} tasks? (?:overdue|due today|due soon|to follow up on)";
const COUNTS_RE = new RegExp(`^You have ${ITEM}(?:(?:, ${ITEM})* and ${ITEM})?\\. Open the CRM\\.$`);
const NEW_RE = /^You have \d{1,5} new tasks?\. Open the CRM\.$/;
const FIXED = new Set([FALLBACK_SUBJECT, ...Object.values(EVENT_SUBJECTS)]);

/** True only for a sentence this file can produce. */
export const isPrivateSubject = (s: unknown): boolean =>
  typeof s === "string" && (FIXED.has(s) || COUNTS_RE.test(s) || NEW_RE.test(s));

const TASK_LINK_RE = /https:\/\/sacseniorcarecrm\.com\/tasks\?task=([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?![0-9a-z-])/gi;

/** The one task a text links to, as a path. No link, or several different ones: the Tasks page. */
export function taskPath(text: unknown): string {
  const ids = new Set([...String(text ?? "").matchAll(TASK_LINK_RE)].map((m) => m[1].toLowerCase()));
  return ids.size === 1 ? `/tasks?task=${[...ids][0]}` : "/tasks";
}

export type PrivateMail = { subject: string; text: string; html: string; path: string };

/** The whole email, rebuilt from scratch: the sentence (or the fallback) and one link. Nothing else survives. */
export function privateTaskMail(subject: unknown, bodyText?: unknown): PrivateMail {
  const s = isPrivateSubject(subject) ? (subject as string) : FALLBACK_SUBJECT;
  const path = taskPath(bodyText);
  const url = `${CRM_URL}${path}`;
  return {
    subject: s,
    text: `${s}\n\n${url}`,
    html: `<p>${s}</p>\n<p><a href="${url}" style="color:#2563eb;text-decoration:underline">Open the CRM</a></p>`,
    path,
  };
}
