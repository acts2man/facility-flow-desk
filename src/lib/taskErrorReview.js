/**
 * Error Found ("Possible correction" on screen) — review outcome and type.
 *
 * Two record-keeping facts on an error_found task, both added by migration
 * 20261017045917_task_error_review_outcome_and_type.sql:
 *
 *   error_review_outcome   Operations' decision: needs_review / confirmed_error
 *                          / not_an_error. NULL reads as needs_review (there is
 *                          no column default — see the migration). A decision
 *                          stamps error_review_decided_by + _at, which the
 *                          database requires together and only on a decision.
 *   error_type             an optional category from a fixed list of six.
 *
 * Setting the outcome closes nothing, routes nothing and alerts nobody. Only a
 * user who may close Error Found reports (canCloseErrorFound) may set it, on an
 * open or a closed report. The reporter never sees it on screen (the card, the
 * detail dialog and the timeline hide it from anyone who cannot set it).
 *
 * The type may be changed by Operations at any time and by the reporter while
 * the report is still open.
 *
 * Everything here is PURE (no React, no data layer). Internal values are the
 * database values; only the labels are user-facing.
 */

import { isErrorFound } from "./taskTypes";

// ── Review outcome ──────────────────────────────────────────────────────────

export const ERROR_REVIEW_NEEDS_REVIEW = "needs_review";
export const ERROR_REVIEW_CONFIRMED = "confirmed_error";
export const ERROR_REVIEW_NOT_AN_ERROR = "not_an_error";

const OUTCOME_LABELS = {
  [ERROR_REVIEW_NEEDS_REVIEW]: "Needs review",
  [ERROR_REVIEW_CONFIRMED]: "Confirmed error",
  [ERROR_REVIEW_NOT_AN_ERROR]: "Not an error",
};

/** The outcomes that count as a decision (and so carry decided_by/_at). */
const DECIDED = new Set([ERROR_REVIEW_CONFIRMED, ERROR_REVIEW_NOT_AN_ERROR]);

/** The task_event detail prefix for an outcome change. The timeline hides
 *  lines with this prefix from anyone who cannot set the outcome. */
export const ERROR_REVIEW_EVENT_PREFIX = "review outcome";

/** A report's outcome, with NULL / unknown read as needs_review. */
export function errorReviewOutcome(task) {
  const v = task?.error_review_outcome;
  return DECIDED.has(v) ? v : ERROR_REVIEW_NEEDS_REVIEW;
}

export function errorReviewOutcomeLabel(outcome) {
  return OUTCOME_LABELS[DECIDED.has(outcome) ? outcome : ERROR_REVIEW_NEEDS_REVIEW];
}

/** True when the timeline line is an outcome change (see the prefix above). */
export function isErrorReviewEventDetail(detail) {
  return typeof detail === "string" && detail.startsWith(ERROR_REVIEW_EVENT_PREFIX);
}

/**
 * Operations setting (or changing, or clearing) the outcome. Throws unless the
 * caller may close Error Found reports. Returns null when nothing changes.
 * Moving back to needs review writes NULL and clears the who/when pair.
 *
 * @returns {{ patch: object, detail: string } | null}
 */
export function errorReviewOutcomePatch({ task, outcome, mayDecide, deciderId, nowIso }) {
  if (!mayDecide) throw new Error("Only Operations can review a possible correction.");
  if (!isErrorFound(task)) throw new Error("Only a possible correction has a review outcome.");
  if (!deciderId) throw new Error("A signed-in user is required to record the outcome.");
  if (outcome !== ERROR_REVIEW_NEEDS_REVIEW && !DECIDED.has(outcome)) {
    throw new Error(`Unknown review outcome: ${outcome}`);
  }
  const prev = errorReviewOutcome(task);
  if (prev === outcome) return null;
  const decided = DECIDED.has(outcome);
  return {
    patch: {
      error_review_outcome: decided ? outcome : null,
      error_review_decided_by: decided ? deciderId : null,
      error_review_decided_at: decided ? nowIso : null,
    },
    detail: `${ERROR_REVIEW_EVENT_PREFIX} ${errorReviewOutcomeLabel(prev).toLowerCase()} → ${errorReviewOutcomeLabel(outcome).toLowerCase()}`,
  };
}

// ── Type ────────────────────────────────────────────────────────────────────

/** The Type dropdown, in display order. Values are the database values. */
export const ERROR_TYPE_OPTIONS = [
  { value: "wrong_account_or_invoice", label: "Payment posted to the wrong place" },
  { value: "payment_not_posted", label: "Payment not posted" },
  { value: "wrong_amount", label: "Wrong amount" },
  { value: "check_not_logged", label: "Check not logged in the check registry" },
  { value: "wrong_status_or_coding", label: "Wrong status or coding" },
  { value: "other", label: "Other" },
];

const TYPE_LABELS = Object.fromEntries(ERROR_TYPE_OPTIONS.map((o) => [o.value, o.label]));

/** "" / unknown from the picker means "not given" — store NULL, never "". */
export function errorTypeValue(value) {
  return Object.prototype.hasOwnProperty.call(TYPE_LABELS, value) ? value : null;
}

/** Label for a stored type, or null when none is set. */
export function errorTypeLabel(value) {
  return TYPE_LABELS[value] || null;
}

/**
 * May this user change the type? Operations always; the reporter (the row's
 * assignee — an Error Found report is assigned to whoever filed it) only while
 * the report is still open.
 */
export function canEditErrorType({ task, mayClose, userId }) {
  if (!isErrorFound(task)) return false;
  if (mayClose) return true;
  return !!userId && task.assigned_to === userId && task.status === "pending";
}

/**
 * The Edit dialog's contribution for error_type, or null when unchanged.
 * Throws when the editor may not change it (the dialog disables the select,
 * so this is defence in depth).
 */
export function errorTypeEditPatch({ task, errorType, mayEdit }) {
  if (!isErrorFound(task)) return null;
  const prev = task.error_type || null;
  const next = errorTypeValue(errorType);
  if (prev === next) return null;
  if (!mayEdit) throw new Error("Only Operations can change the type once the report is closed.");
  const label = (v) => errorTypeLabel(v) || "not set";
  return {
    patch: { error_type: next },
    detail: `type ${label(prev)} → ${label(next)}`,
  };
}

// ── Attachments ─────────────────────────────────────────────────────────────

/**
 * One task.attachments entry, in the exact shape the card "Attach" button
 * writes: { name, url, uploaded_at, uploaded_by }. `upload` is the result of
 * uploadFileToSupabase.
 */
export function taskAttachmentEntry(upload, { uploadedBy, nowIso }) {
  return {
    name: upload.filename,
    url: upload.file_url,
    uploaded_at: nowIso,
    uploaded_by: uploadedBy || null,
  };
}
