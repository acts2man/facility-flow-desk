// Pure rules for the leadership view of a submitted walkthrough (testable in node).
// Leadership = executive_director, app_manager, home_director, Team Lead (compliance_manager), as decided by the
// database (overseer__is_leadership()). This file decides only what the screen SHOWS; the RPCs decide what is allowed.
import { statusLabel, categoryLabel } from "@/lib/overseerWalkthroughLogic";

export const WALKTHROUGH_STATUS_LABELS = { draft: "In progress (not submitted)", submitted: "Submitted", cancelled: "Cancelled" };
export const walkthroughStatusLabel = (s) => WALKTHROUGH_STATUS_LABELS[s] || (s ? String(s) : "Unknown");

export const PHOTO_FAILED_TEXT = "Photo could not be loaded.";
export const TASKS_UNAVAILABLE_TEXT = "Task status could not be loaded.";
export const OVERSEER_SOURCE_NOTE = "Overseer(s) assigned to this home. The walkthrough record itself does not name who filled it in.";

/** Heading for one past-walkthrough row, e.g. "Dec 4, 2026 - Submitted". Dates are plain YYYY-MM-DD strings (no timezone math). */
export function formatDay(ymd) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(ymd || ""));
  if (!m) return "Date not recorded";
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  return `${months[Number(m[2]) - 1] || m[2]} ${Number(m[3])}, ${m[1]}`;
}

/** Arrival / departure clock text in Pacific time, or "" when there is no timestamp. */
export function formatClock(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleTimeString("en-US", { timeZone: "America/Los_Angeles", hour: "numeric", minute: "2-digit" });
}

export function rowHeading(w) {
  return `${formatDay(w?.walkthrough_date || w?.week_start)} - ${walkthroughStatusLabel(w?.status)}`;
}

export function rowCountsLine(counts) {
  const c = counts || {};
  return `Met ${c.met ?? 0}, Needs attention ${c.needs_attention ?? 0}, Not met ${c.not_met ?? 0}`;
}

/**
 * Index the open tasks that overseer_today returns (status pending / rework / submitted) by task id.
 * Returns null when the call failed, so the screen says "could not load" instead of calling every task closed.
 */
export function indexOpenTasks(todayResult) {
  if (!todayResult || todayResult.ok !== true || !Array.isArray(todayResult.tasks)) return null;
  const out = new Map();
  for (const t of todayResult.tasks) if (t && t.id) out.set(t.id, t);
  return out;
}

const TASK_STATUS_TEXT = { pending: "Open", rework: "Open - sent back for rework", submitted: "Open - waiting for review" };

/**
 * State of the task linked to one answer.
 *  none    - the answer made no task
 *  open    - the task is still open (overseer_today lists it)
 *  closed  - the task is not in the open list, so it is closed or cancelled
 *  unknown - the open list could not be loaded, so nothing is claimed either way
 */
export function linkedTaskState(answer, openIndex) {
  const id = answer?.task_id;
  if (!id) return { kind: "none", label: "" };
  if (!openIndex) return { kind: "unknown", label: TASKS_UNAVAILABLE_TEXT };
  const t = openIndex.get(id);
  if (!t) return { kind: "closed", label: "Closed" };
  return { kind: "open", label: TASK_STATUS_TEXT[t.status] || "Open", dueDate: t.due_date || null, urgent: !!t.urgent };
}

/** Every answer, in the order the server gave, with the display fields the screen needs. Nothing is dropped. */
export function describeAnswers(answers, openIndex) {
  return (Array.isArray(answers) ? answers : []).map((a) => ({
    id: a.id || a.item_id,
    code: a.code || "",
    label: a.label || "Item",
    status: a.status || null,
    statusText: statusLabel(a.status),
    flagged: a.status === "needs_attention" || a.status === "not_met",
    note: (a.note || "").trim(),
    urgent: !!a.urgent,
    residentLabel: (a.resident_label || "").trim(),
    route: a.maintenance_route || null,
    photoPaths: Array.isArray(a.photo_paths) ? a.photo_paths.filter(Boolean) : [],
    task: linkedTaskState(a, openIndex),
  }));
}

export function summarizeAnswers(described) {
  const s = { total: described.length, met: 0, needsAttention: 0, notMet: 0, na: 0, unanswered: 0, urgent: 0, tasks: 0, openTasks: 0, photos: 0 };
  for (const a of described) {
    if (a.status === "met") s.met += 1;
    else if (a.status === "needs_attention") s.needsAttention += 1;
    else if (a.status === "not_met") s.notMet += 1;
    else if (a.status === "na") s.na += 1;
    else s.unanswered += 1;
    if (a.urgent) s.urgent += 1;
    if (a.task.kind !== "none") s.tasks += 1;
    if (a.task.kind === "open") s.openTasks += 1;
    s.photos += a.photoPaths.length;
  }
  return s;
}

/** Group answers by category-less section is not available from the RPC; keep one flat list, flagged items first only when asked. */
export function orderForReading(described, flaggedFirst = false) {
  if (!flaggedFirst) return described;
  const rank = (a) => (a.urgent ? 0 : a.flagged ? 1 : 2);
  return described.map((a, i) => ({ a, i })).sort((x, y) => rank(x.a) - rank(y.a) || x.i - y.i).map((x) => x.a);
}

/**
 * Names of the overseer(s) assigned to one home, from three plain reads:
 *   access      user_facility_access rows for the home  [{ user_id, user_email }]
 *   assignments functional_assignment rows              [{ user_email, assigned_role }]
 *   profiles    user_profile rows                       [{ id, email, first_name, last_name }]
 * An overseer is someone with a home_overseer assignment AND access to this home. The result is a list of display names
 * (first name + last initial is NOT used: leadership sees the full name, like every other staff list).
 */
export function overseerNamesForHome(access, assignments, profiles) {
  const overseerEmails = new Set(
    (assignments || []).filter((a) => a?.assigned_role === "home_overseer" && a.user_email).map((a) => String(a.user_email).toLowerCase()),
  );
  const names = [];
  for (const row of access || []) {
    const email = String(row?.user_email || "").toLowerCase();
    if (!email || !overseerEmails.has(email)) continue;
    const p = (profiles || []).find((x) => (row.user_id && x.id === row.user_id) || String(x.email || "").toLowerCase() === email);
    const full = [p?.first_name, p?.last_name].filter(Boolean).join(" ").trim();
    names.push(full || row.user_email);
  }
  return [...new Set(names)];
}

export const walkthroughCategoryText = categoryLabel;

/**
 * The count chips above a walkthrough's answers are buttons (owner ask 2026-12-29): a tap shows only those answers and jumps to
 * them; tapping the same chip again (or "N answers") shows every answer. Keys: all, met, needs_attention, not_met, urgent, tasks.
 */
export const ANSWER_FILTERS = ["all", "met", "needs_attention", "not_met", "urgent", "tasks"];
export function filterAnswers(described, key) {
  const list = described || [];
  switch (key) {
    case "met": case "needs_attention": case "not_met": return list.filter((a) => a.status === key);
    case "urgent": return list.filter((a) => !!a.urgent);
    case "tasks": return list.filter((a) => a.task && a.task.kind !== "none");
    default: return list;
  }
}
/** Next filter after a chip tap: the same chip again goes back to all. */
export function nextAnswerFilter(current, tapped) {
  if (!ANSWER_FILTERS.includes(tapped) || tapped === "all") return "all";
  return current === tapped ? "all" : tapped;
}
