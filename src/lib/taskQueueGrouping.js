/**
 * My Queue grouping rules — pure functions, no React, no data layer.
 *
 * The Tasks screen already loads, permission-filters and snooze-filters the
 * queue (Tasks.jsx `myQueue`). Nothing here fetches or widens that set: it only
 * orders, filters and folds the rows it is handed. Same rule for the optional
 * "finished" rows: they are picked out of the list the screen already holds
 * (`tasks`, already permission-filtered), never from a second query.
 *
 * Imports only dateLA (itself import-free), so the module can be used from the
 * page and from tests without an import cycle.
 */
import { todayLA } from "@/lib/dateLA";

// ── Sections ────────────────────────────────────────────────────────────────
// Order is the screen order. `task.priority` on live holds exactly high / normal
// / low (checked 2026-12-07: 279 / 859 / 1). Anything else renders as Normal,
// which is also what the screen's PriorityBadge does for an unknown value.
export const SECTION_ORDER = ["overdue", "high", "normal", "low"];
export const SECTION_LABELS = { overdue: "Overdue", high: "High", normal: "Normal", low: "Low" };
const PRIORITY_RANK = { high: 0, normal: 1, low: 2 };

/** A section shows this many rows before "Show N more". */
export const COLLAPSE_AFTER = 5;
/** Overdue and High start with every row showing; Normal and Low start folded to COLLAPSE_AFTER. */
export const STARTS_EXPANDED = { overdue: true, high: true, normal: false, low: false };

export function normalizePriority(p) {
  return p === "high" || p === "low" ? p : "normal";
}

// "Overdue" is the screen's own definition (Tasks.jsx isOverdue) so a row can
// never sit in the Overdue section without its red Overdue badge, or the
// reverse. The page passes its function in; this default is for tests and any
// other caller, and uses the Pacific date (CLAUDE.md rule 10).
export function defaultIsOverdue(task, today = todayLA()) {
  return Boolean(task?.due_date) && ["pending", "rework"].includes(task?.status) && task.due_date < today;
}

export function sectionOf(task, isOverdue = defaultIsOverdue) {
  return isOverdue(task) ? "overdue" : normalizePriority(task?.priority);
}

const str = (v) => (v == null ? "" : String(v));

/** Soonest due date first; no date last; ties by priority, then oldest created, then id (stable). */
export function compareByDue(a, b) {
  const da = str(a?.due_date);
  const db = str(b?.due_date);
  if (da !== db) {
    if (!da) return 1;
    if (!db) return -1;
    return da < db ? -1 : 1;
  }
  const pa = PRIORITY_RANK[normalizePriority(a?.priority)];
  const pb = PRIORITY_RANK[normalizePriority(b?.priority)];
  if (pa !== pb) return pa - pb;
  const ca = str(a?.created_at);
  const cb = str(b?.created_at);
  if (ca !== cb) return ca < cb ? -1 : 1;
  const ia = str(a?.id);
  const ib = str(b?.id);
  return ia < ib ? -1 : ia > ib ? 1 : 0;
}

/**
 * Split rows into the four sections, each sorted by due date. Empty sections
 * are left out. Returns [{ key, label, tasks }] in SECTION_ORDER.
 */
export function groupQueue(tasks, { isOverdue = defaultIsOverdue } = {}) {
  const buckets = { overdue: [], high: [], normal: [], low: [] };
  for (const t of tasks || []) buckets[sectionOf(t, isOverdue)].push(t);
  return SECTION_ORDER
    .filter((key) => buckets[key].length > 0)
    .map((key) => ({ key, label: SECTION_LABELS[key], tasks: [...buckets[key]].sort(compareByDue) }));
}

/** The first `n` rows in section order — what to do next. */
export function nextUp(tasks, { isOverdue = defaultIsOverdue, n = 3 } = {}) {
  return groupQueue(tasks, { isOverdue }).flatMap((g) => g.tasks).slice(0, n);
}

/** How many rows a section shows right now. */
export function visibleCount(total, expanded) {
  return expanded ? total : Math.min(total, COLLAPSE_AFTER);
}

// ── Filter chips ────────────────────────────────────────────────────────────
// Only chips with a reliable field on the task row itself are offered:
//   • Due this week   → task.due_date (a date column).
//   • From walkthrough → task.task_type = 'walkthrough_item' (written by
//     walkthrough_submit, migration 20261204012000 / 20261203040000).
//   • MAR              → task.task_type = 'mar_check_item' (written by the MAR
//     check submit, migration 20261203181000).
// "Repairs" is NOT offered: a repair is a walkthrough item whose
// walkthrough_item.category is 'maintenance', and that category lives on
// another table (reachable only through walkthrough_answer.task_id), not on the
// task row. The one text on the task that mentions it (the acceptance_criteria
// sentence "The repair is finished…") is wording, not a field, and would
// silently stop matching if anyone edited that sentence. No second fetch is
// allowed here, so the chip is left out.
export const WALKTHROUGH_TASK_TYPE = "walkthrough_item";
export const MAR_TASK_TYPE = "mar_check_item";

export const FILTER_CHIPS = [
  { id: "due_week", label: "Due this week" },
  { id: "walkthrough", label: "From walkthrough" },
  { id: "mar", label: "MAR" },
];

const TYPE_CHIP_TASK_TYPE = { walkthrough: WALKTHROUGH_TASK_TYPE, mar: MAR_TASK_TYPE };

const parseYmd = (s) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(str(s));
  return m ? Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : null;
};
// Formats a calendar date that was already derived (UTC midnight of a Pacific date), never "now".
const fmtYmd = (ms) => {
  const d = new Date(ms);
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())}`;
};

/** Monday–Sunday week containing `today` ('YYYY-MM-DD'), as { start, end }. */
export function weekBounds(today = todayLA()) {
  const ms = parseYmd(today);
  if (ms == null) return { start: today, end: today };
  const dow = new Date(ms).getUTCDay(); // 0 = Sunday
  const sinceMonday = (dow + 6) % 7;
  const start = ms - sinceMonday * 86400000;
  return { start: fmtYmd(start), end: fmtYmd(start + 6 * 86400000) };
}

/** Due from today through this Sunday. Overdue rows are not "this week": they have their own section. */
export function isDueThisWeek(task, today = todayLA()) {
  const d = str(task?.due_date).slice(0, 10);
  if (!d) return false;
  return d >= today && d <= weekBounds(today).end;
}

export function matchesSearch(task, query) {
  const q = str(query).trim().toLowerCase();
  if (!q) return true;
  return [task?.title, task?.description, task?.acceptance_criteria]
    .some((f) => str(f).toLowerCase().includes(q));
}

/**
 * Apply search and chips. Chips combine like this: "Due this week" narrows
 * (AND); "From walkthrough" and "MAR" are alternatives to each other (OR), so
 * picking both shows both kinds rather than nothing.
 */
export function applyFilters(tasks, { chips = [], search = "", today = todayLA() } = {}) {
  const active = new Set(chips);
  const types = ["walkthrough", "mar"].filter((c) => active.has(c)).map((c) => TYPE_CHIP_TASK_TYPE[c]);
  return (tasks || []).filter((t) => {
    if (!matchesSearch(t, search)) return false;
    if (active.has("due_week") && !isDueThisWeek(t, today)) return false;
    if (types.length > 0 && !types.includes(t?.task_type)) return false;
    return true;
  });
}

// ── Finished rows ───────────────────────────────────────────────────────────
export const FINISHED_STATUSES = ["approved", "cancelled"];
export const isFinished = (task) => FINISHED_STATUSES.includes(task?.status);

const finishedAt = (t) => str(t?.closed_at || t?.reviewed_at || t?.updated_at || t?.created_at);

/**
 * The viewer's finished tasks, newest first: rows from the list the screen
 * already holds that were assigned to them (or to someone they cover) and are
 * approved or cancelled. `tasks` is the page's permission-filtered list, so
 * this can only ever return rows the viewer could already see.
 */
export function finishedForQueue({ tasks, userId, coveredIds }) {
  const mine = (t) => Boolean(userId) && (t.assigned_to === userId || Boolean(coveredIds?.has?.(t.assigned_to)));
  return (tasks || [])
    .filter((t) => isFinished(t) && mine(t))
    .sort((a, b) => (finishedAt(a) < finishedAt(b) ? 1 : finishedAt(a) > finishedAt(b) ? -1 : 0));
}

// ── Remembered view choice ──────────────────────────────────────────────────
export const QUEUE_VIEWS = ["grouped", "flat"];
export const DEFAULT_QUEUE_VIEW = "grouped";
export const queueViewKey = (userId) => `tasks.queueView.v1:${userId || "anon"}`;

/** Grouped unless this user saved "flat". Storage that throws (private mode, blocked) means the default. */
export function readQueueView(userId, storage) {
  try {
    const s = storage ?? globalThis.localStorage;
    const v = s?.getItem(queueViewKey(userId));
    return QUEUE_VIEWS.includes(v) ? v : DEFAULT_QUEUE_VIEW;
  } catch {
    return DEFAULT_QUEUE_VIEW;
  }
}

/** Returns true when the choice was stored; a throwing store is swallowed (the choice then lasts for the visit only). */
export function writeQueueView(userId, view, storage) {
  if (!QUEUE_VIEWS.includes(view)) return false;
  try {
    const s = storage ?? globalThis.localStorage;
    s.setItem(queueViewKey(userId), view);
    return true;
  } catch {
    return false;
  }
}
