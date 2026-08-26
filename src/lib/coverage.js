// User Coverage — "work X's task queue while X is out."
//
// A public.user_coverage row grants covering_user_id the ability to SEE and ACT
// ON covered_user_id's open tasks (and review inbox) for the window
// [starts_on, coalesce(ends_on, infinity)]. It is deliberately NOT a
// reassignment: task.assigned_to / task.reviewer_id are never touched, so the
// work still belongs to the person who is out and lands back with them intact.
//
// ATTRIBUTION IS THE POINT. Every action a covering user takes records the
// COVERING user as task_event.actor_id / task_comment.author_id — exactly as if
// they were acting on their own task. The helpers at the bottom of this file
// add a *second* fact to the audit detail ("covering for <name>") so the
// timeline can say both who did it and whose queue it came out of. Nothing here
// ever writes the covered user as the actor.
//
// Dates are plain calendar dates ('YYYY-MM-DD'), compared as strings — which is
// correct for ISO dates — against todayLA() (CLAUDE.md §3.10: never a UTC
// ISO slice).

import { format } from "date-fns";

import { todayLA } from "./dateLA";

/**
 * Display a coverage boundary: 'YYYY-MM-DD' -> 'Sep 3, 2026'.
 *
 * Built from the date PARTS, never `new Date('2026-09-03')` — a bare ISO date
 * string parses as UTC midnight, which renders as the previous day in Pacific.
 * Returns the input unchanged if it isn't a plain calendar date.
 */
export function formatCoverageDate(ymd) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(ymd ?? ""));
  if (!m) return ymd ? String(ymd) : "";
  return format(new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])), "MMM d, yyyy");
}

/** A coverage row is live when today falls inside its window (ends_on is inclusive). */
export function isCoverageActive(row, today = todayLA()) {
  if (!row?.starts_on) return false;
  if (row.starts_on > today) return false;
  return !row.ends_on || row.ends_on >= today;
}

/** A coverage row that has not started yet. */
export function isCoverageUpcoming(row, today = todayLA()) {
  return !!row?.starts_on && row.starts_on > today;
}

/** A coverage row whose window has already closed. */
export function isCoverageEnded(row, today = todayLA()) {
  return !!row?.ends_on && row.ends_on < today;
}

/**
 * The rows that put `coveringUserId` on the hook TODAY.
 *
 * @param {object[]} rows  every user_coverage row the page loaded
 * @param {string}   coveringUserId  the acting user's id
 * @returns {object[]} active rows, earliest start first
 */
export function activeCoverageFor(rows, coveringUserId, today = todayLA()) {
  if (!coveringUserId || !Array.isArray(rows)) return [];
  return rows
    .filter((r) => r?.covering_user_id === coveringUserId && isCoverageActive(r, today))
    .sort((a, b) => String(a.starts_on).localeCompare(String(b.starts_on)));
}

/**
 * The set of user ids whose queue `coveringUserId` may work today. Used to widen
 * the My Queue / Review Inbox filters — membership in this set is the ONLY thing
 * that grants a covering user standing over someone else's task.
 *
 * @returns {Set<string>}
 */
export function coveredUserIds(rows, coveringUserId, today = todayLA()) {
  return new Set(activeCoverageFor(rows, coveringUserId, today).map((r) => r.covered_user_id));
}

/**
 * Rows worth showing an admin: everything still live or still to come, soonest
 * first. Rows whose window has closed drop off (the history stays in the table).
 */
export function currentAndUpcoming(rows, today = todayLA()) {
  return (Array.isArray(rows) ? rows : [])
    .filter((r) => isCoverageActive(r, today) || isCoverageUpcoming(r, today))
    .sort((a, b) => String(a.starts_on).localeCompare(String(b.starts_on)));
}

// ── Audit-detail encoding ────────────────────────────────────────────────────
// task_event has no "on behalf of" column and we are not adding one: actor_id
// must stay the single, unambiguous answer to "who did this". The coverage fact
// rides in the free-text `detail` column under a fixed prefix so the timeline
// renderer can pull it back out and show it alongside the actor's name.

// The marker is BRACKETED so it can never be confused with free text: `detail`
// also carries human-typed content (a send-back note), and a note that merely
// contains the words "covering for" must not be read as the audit marker.
// Segments in `detail` are joined with " · " (see mergeDetail).
const COVERING_RE = /\[covering for ([^\]]+)\]/;

/** The detail segment recording whose queue an action was taken from. */
export function coveringDetail(coveredName) {
  const name = String(coveredName ?? "").replace(/[[\]]/g, "").trim();
  return name ? `[covering for ${name}]` : null;
}

/** Join detail segments, dropping empties. Returns null when nothing is left. */
export function mergeDetail(...parts) {
  const joined = parts.filter((p) => p != null && String(p).trim() !== "").join(" · ");
  return joined || null;
}

/** The covered person's name recorded in a detail string, or null. */
export function coveringFromDetail(detail) {
  const m = COVERING_RE.exec(String(detail ?? ""));
  return m ? m[1].trim() : null;
}

/**
 * `detail` with the coverage segment removed, so a renderer that shows the
 * coverage separately does not print it twice. Returns "" when nothing is left.
 */
export function detailWithoutCovering(detail) {
  return String(detail ?? "")
    .replace(COVERING_RE, "")
    .replace(/\s·\s*$/, "")
    .replace(/^\s*·\s*/, "")
    .trim();
}
