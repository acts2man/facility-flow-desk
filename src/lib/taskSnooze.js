// ── Task snooze (task.snoozed_until) ─────────────────────────────────────────
//
// A snooze is "not now" — NOT "done". It hides a task from the queues until a
// date and changes NOTHING else: not the status, not the due date, not the
// assignee. The task is still open, still owed, still counted the moment the
// snooze lapses.
//
// TWO RULES THIS MODULE EXISTS TO KEEP HONEST:
//
//  1. A snooze is a HIDE, never a close. Every list filters on the same
//     predicate (isSnoozed) and every list can show them again with a
//     "Show snoozed" toggle, so nothing can be lost behind one.
//
//  2. ANY activity on a task cancels its snooze. Commenting on, submitting,
//     approving, sending back, reassigning or editing a task means someone is
//     working it now — leaving it hidden until a stale date would bury live
//     work. Spread CLEAR_SNOOZE into every task-mutating patch.
//
// snoozed_until is a DATE column, so the comparison is against the PACIFIC
// calendar day (todayLA) — a UTC "today" rolls forward after ~4pm PT and would
// un-hide every task snoozed to tomorrow, several hours early.

import { todayLA } from "./dateLA";

/** Spread into any task update patch to cancel an outstanding snooze. */
export const CLEAR_SNOOZE = Object.freeze({ snoozed_until: null });

/** Preset snooze lengths offered in the menu, in days. */
export const SNOOZE_PRESETS = Object.freeze([3, 7, 14, 30]);

const pad = (n) => String(n).padStart(2, "0");

/**
 * `dateStr` + `days`, as 'YYYY-MM-DD'.
 *
 * Arithmetic is done in UTC on a date-only value, so it never crosses a DST
 * boundary and never depends on the browser's zone. (Deliberately NOT
 * `toISOString().slice(0,10)` — see the ESLint rule in eslint.config.js.)
 *
 * @param {string} dateStr 'YYYY-MM-DD'
 * @param {number} days
 * @returns {string|null}
 */
export function addDays(dateStr, days) {
  if (!dateStr) return null;
  const [y, m, d] = String(dateStr).slice(0, 10).split("-").map(Number);
  if (!y || !m || !d) return null;
  const dt = new Date(Date.UTC(y, m - 1, d));
  dt.setUTCDate(dt.getUTCDate() + days);
  return `${dt.getUTCFullYear()}-${pad(dt.getUTCMonth() + 1)}-${pad(dt.getUTCDate())}`;
}

/** The date a snooze of `days` from today (Pacific) lands on. */
export function snoozeUntil(days, today = todayLA()) {
  return addDays(today, days);
}

/** Is this task currently hidden by a snooze? */
export function isSnoozed(task, today = todayLA()) {
  const until = task?.snoozed_until;
  if (!until) return false;
  return String(until).slice(0, 10) > today;
}

/**
 * Drop snoozed tasks from a list unless the viewer asked to see them.
 *
 * @param {Array} tasks
 * @param {{showSnoozed?: boolean, today?: string}} [opts]
 */
export function filterSnoozed(tasks, { showSnoozed = false, today = todayLA() } = {}) {
  if (!Array.isArray(tasks)) return [];
  if (showSnoozed) return tasks;
  return tasks.filter((t) => !isSnoozed(t, today));
}

/** How many of these tasks are currently hidden by a snooze. */
export function snoozedCount(tasks, today = todayLA()) {
  if (!Array.isArray(tasks)) return 0;
  return tasks.filter((t) => isSnoozed(t, today)).length;
}

/** 'YYYY-MM-DD' → 'Mar 4, 2026', with no timezone shift. */
export function formatSnoozeDate(dateStr) {
  if (!dateStr) return "";
  const [y, m, d] = String(dateStr).slice(0, 10).split("-").map(Number);
  if (!y || !m || !d) return String(dateStr);
  return new Date(y, m - 1, d).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}
