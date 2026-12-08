/**
 * Task TYPE vocabulary — the single source of truth for what `task.task_type`
 * means on a task a person creates from the New Task dialog.
 *
 * `task_type` is a plain nullable text column with NO check constraint, and
 * that is deliberate: the alert-to-task bridge (promote_alerts_to_tasks) and
 * the ACH rollup maintainer write each detector's alert_type into the same
 * column so the Tasks screen can name the detector on its "Auto" chip without a
 * second query. So the values here are the MANUAL vocabulary, not an
 * exhaustive enum — a detector name reads as an ordinary task (taskTypeBucket).
 *
 * Rows created before 20260908120000_task_error_found_and_self_close were
 * written with task_type = null; that migration backfills the manual and
 * timecard-reject rows to 'task'. A null that survives (the one ACH rollup row,
 * or anything written by a path that never sets the column) still buckets as
 * 'task' below, so nothing is ever hidden by the Type filter.
 *
 * Pure constants and predicates only — no React, no data layer — so this can
 * be imported from anywhere (taskApprovals, taskDisplay, tests) without a cycle.
 */

export const TASK_TYPE_TASK = "task";
export const TASK_TYPE_APPROVAL = "approval_request";
export const TASK_TYPE_ERROR_FOUND = "error_found";
// A hand-made Maintenance request. Created from the New task dialog, assigned by
// the database's answer to maintenance_request_owner() (the Maintenance Primary),
// and otherwise an ordinary task. NOT 'walkthrough_item': that type is created
// by the walkthrough only and has its own repair rows and guard.
export const TASK_TYPE_MAINTENANCE = "maintenance_request";
// Raised by the database (generate_insurance_verification_tasks), never from
// the New Task dialog — so it is a FILTER bucket, not a creatable type. See
// src/lib/insuranceVerification.js.
export const TASK_TYPE_INSURANCE_VERIFICATION = "insurance_verification";

/** The "Task type" dropdown, in display order. Do not reorder. */
export const TASK_TYPE_OPTIONS = [
  { value: TASK_TYPE_TASK, label: "Task" },
  { value: TASK_TYPE_APPROVAL, label: "Approval request" },
  { value: TASK_TYPE_ERROR_FOUND, label: "Possible correction" },
  { value: TASK_TYPE_MAINTENANCE, label: "Maintenance" },
];

/**
 * The All Tasks "Type" FILTER: the three creatable types plus the buckets the
 * system raises on its own. A system-raised type is listed here so it can be
 * found, but never in TASK_TYPE_OPTIONS, so it can never be created by hand.
 */
export const TASK_TYPE_FILTER_OPTIONS = [
  ...TASK_TYPE_OPTIONS,
  { value: TASK_TYPE_INSURANCE_VERIFICATION, label: "Insurance verification" },
];

const TYPE_LABELS = Object.fromEntries(TASK_TYPE_FILTER_OPTIONS.map((o) => [o.value, o.label]));

/** True when this task row is an Error Found report. */
export function isErrorFound(task) {
  return task?.task_type === TASK_TYPE_ERROR_FOUND;
}

/** True when this task row is a monthly insurance verification. */
export function isInsuranceVerification(task) {
  return task?.task_type === TASK_TYPE_INSURANCE_VERIFICATION;
}

/**
 * Which bucket a row belongs to — the Type filter on the All Tasks tab and the
 * per-month reporting both read this, never the raw column. Approval requests,
 * Error Found reports, Maintenance requests and insurance verifications are their own buckets;
 * EVERYTHING else (the literal 'task', a detector's alert_type, null) is an
 * ordinary task.
 */
export function taskTypeBucket(task) {
  const t = task?.task_type;
  if (
    t === TASK_TYPE_APPROVAL ||
    t === TASK_TYPE_ERROR_FOUND ||
    t === TASK_TYPE_MAINTENANCE ||
    t === TASK_TYPE_INSURANCE_VERIFICATION
  ) {
    return t;
  }
  return TASK_TYPE_TASK;
}

/** Friendly label for the bucket a task falls in. */
export function taskTypeLabel(task) {
  return TYPE_LABELS[taskTypeBucket(task)];
}
