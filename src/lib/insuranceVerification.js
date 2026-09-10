/**
 * Monthly Anthem insurance verification — the client half.
 *
 * The tasks themselves are raised in Postgres by
 * generate_insurance_verification_tasks() (pg_cron, daily), one per affected
 * MasterCare billing profile per month, staggered over the first five Pacific
 * business days. See supabase/migrations/20260909120100_insurance_verification_tasks.sql.
 *
 * This module is what the Tasks page needs to WORK one: the outcome vocabulary,
 * who may record an outcome, the patch that closes the task with it, and the
 * month-to-date rollup. Pure — no React, no data layer.
 *
 * CLOSING RULE: an insurance verification never closes from the queue's "Mark
 * done". It closes by recording an outcome — the database trigger (Rule 3)
 * refuses status='approved' without verification_outcome, canCloseFromAssigneeSeat
 * hides the button, and the page's submit mutation refuses the write.
 */

import { TASK_TYPE_INSURANCE_VERIFICATION, isInsuranceVerification } from "./taskTypes";
import { todayLA } from "./dateLA";

export { TASK_TYPE_INSURANCE_VERIFICATION, isInsuranceVerification };

export const VERIFICATION_OUTCOME_ACTIVE = "active";
export const VERIFICATION_OUTCOME_LAPSED = "lapsed";
export const VERIFICATION_OUTCOME_UNABLE = "unable_to_verify";

export const VERIFICATION_OUTCOMES = [
  { value: VERIFICATION_OUTCOME_ACTIVE, label: "Active", hint: "Anthem confirms coverage is in force." },
  { value: VERIFICATION_OUTCOME_LAPSED, label: "Lapsed", hint: "Coverage has ended or is not in force." },
  { value: VERIFICATION_OUTCOME_UNABLE, label: "Unable to verify", hint: "Could not confirm either way — say why in the note." },
];

const OUTCOME_LABELS = Object.fromEntries(VERIFICATION_OUTCOMES.map((o) => [o.value, o.label]));

export function outcomeLabel(value) {
  return OUTCOME_LABELS[value] || "";
}

/** 'YYYY-MM' for a Pacific calendar date ('YYYY-MM-DD'); defaults to today. */
export function periodOf(day = todayLA()) {
  return String(day || "").slice(0, 7);
}

/** 'YYYY-MM' → 'September 2026'. Unparseable input is returned as-is. */
export function periodLabel(period) {
  const m = /^(\d{4})-(\d{2})$/.exec(String(period || ""));
  if (!m) return String(period || "");
  return new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, 1)).toLocaleString("en-US", {
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  });
}

/**
 * May this viewer record the outcome on THIS task? The assignee seat (assignee
 * or coverage backup), or anyone with edit standing over the task (creator /
 * reviewer / exec tier — passed in as `mayEdit`), while it is still open.
 */
export function canRecordOutcome({ task, userId, coveredIds, mayEdit = false }) {
  if (!isInsuranceVerification(task) || !userId) return false;
  if (!["pending", "rework"].includes(task.status)) return false;
  const isAssignee = userId === task.assigned_to;
  const isCovering = !!task.assigned_to && !!coveredIds?.has?.(task.assigned_to);
  return isAssignee || isCovering || !!mayEdit;
}

/**
 * The write that records an outcome AND closes the task in one step. The
 * trigger requires verification_outcome alongside status='approved', so the
 * two must travel together — never write one without the other.
 *
 * @throws when the outcome is not one of VERIFICATION_OUTCOMES
 */
export function recordOutcomePatch({ outcome, note, nowIso = new Date().toISOString() }) {
  if (!OUTCOME_LABELS[outcome]) {
    throw new Error("Choose an outcome: active, lapsed, or unable to verify.");
  }
  const text = String(note || "").trim();
  if (outcome !== VERIFICATION_OUTCOME_ACTIVE && !text) {
    throw new Error(`A note is required when the outcome is "${outcomeLabel(outcome)}".`);
  }
  return {
    status: "approved",
    verification_outcome: outcome,
    verification_note: text || null,
    reviewed_at: nowIso,
    closed_at: nowIso,
    last_activity_at: nowIso,
  };
}

/**
 * Month-to-date rollup from the task rows on hand. Mirrors the columns of the
 * SQL insurance_verification_month_summary() so the two can be shown side by
 * side; the SQL one is authoritative under RLS, this one drives the row list.
 */
export function verificationRollup(tasks, period = periodOf()) {
  const rows = (tasks || []).filter(
    (t) => isInsuranceVerification(t) && t.verification_period === period,
  );
  const outcome = (v) => rows.filter((t) => t.verification_outcome === v).length;
  return {
    period,
    raised: rows.length,
    verifiedActive: outcome(VERIFICATION_OUTCOME_ACTIVE),
    lapsed: outcome(VERIFICATION_OUTCOME_LAPSED),
    unableToVerify: outcome(VERIFICATION_OUTCOME_UNABLE),
    outstanding: rows.filter(
      (t) => ["pending", "rework", "submitted"].includes(t.status) && !t.verification_outcome,
    ).length,
    cancelled: rows.filter((t) => t.status === "cancelled").length,
    rows: rows.sort((a, b) => String(a.due_date || "").localeCompare(String(b.due_date || ""))),
  };
}

/** The distinct periods present in a task list, newest first. */
export function verificationPeriods(tasks) {
  const set = new Set();
  for (const t of tasks || []) {
    if (isInsuranceVerification(t) && t.verification_period) set.add(t.verification_period);
  }
  return [...set].sort((a, b) => b.localeCompare(a));
}
