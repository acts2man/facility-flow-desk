import { isApprovalRequest } from "./taskApprovals";
import { isErrorFound, isInsuranceVerification } from "./taskTypes";

// Shared task display vocabulary — the SINGLE source of truth for how a task's
// status and priority are labelled and coloured. Used by the Tasks page and by
// the resident-detail Tasks tab so the two can never drift (a task that reads
// "Sent back" on /tasks must never read "rework" on /residents/:id).

export const PRIORITY_BADGE = {
  low: "bg-slate-100 text-slate-600",
  normal: "bg-blue-100 text-blue-700",
  high: "bg-red-100 text-red-700",
};

export const STATUS_BADGE = {
  pending: "bg-amber-100 text-amber-700",
  submitted: "bg-indigo-100 text-indigo-700",
  approved: "bg-emerald-100 text-emerald-700",
  rework: "bg-red-100 text-red-700",
  cancelled: "bg-slate-100 text-slate-500",
};

export const STATUS_LABEL = {
  pending: "Open",
  submitted: "In review",
  approved: "Done",
  rework: "Sent back",
  cancelled: "Cancelled",
};

// An approval request reuses the same status column, but the words mean
// something different to a reader: 'pending' is "nobody has decided yet" and
// 'rework' is a DECLINE, not work to redo. Colours are unchanged — only the
// wording differs.
export const APPROVAL_STATUS_LABEL = {
  pending: "Awaiting approval",
  approved: "Approved",
  rework: "Declined",
  cancelled: "Cancelled",
};

// An Error Found report reuses the status column too. It has no reviewer and
// no rework: 'pending' is "Operations has not closed it yet" and 'approved' is
// simply "closed". Colours are unchanged — only the wording differs.
export const ERROR_FOUND_STATUS_LABEL = {
  pending: "Open",
  approved: "Closed",
  cancelled: "Cancelled",
};

/**
 * The label for a task's status, approval-aware. Takes the TASK (not the bare
 * status) because the wording depends on task_type. Every surface that shows a
 * status should call this rather than indexing STATUS_LABEL directly, for the
 * no-drift reason in this file's header.
 */
export function statusLabelFor(task) {
  return (
    (isApprovalRequest(task) ? APPROVAL_STATUS_LABEL[task?.status] : null) ||
    (isErrorFound(task) ? ERROR_FOUND_STATUS_LABEL[task?.status] : null) ||
    (isInsuranceVerification(task) ? insuranceVerificationStatusLabel(task) : null) ||
    STATUS_LABEL[task?.status] ||
    task?.status
  );
}

// An insurance verification closes by recording an OUTCOME, so a closed one
// reads by that outcome ("Verified: active", "Lapsed") rather than "Done".
const VERIFICATION_OUTCOME_STATUS_LABEL = {
  active: "Verified: active",
  lapsed: "Lapsed",
  unable_to_verify: "Unable to verify",
};

function insuranceVerificationStatusLabel(task) {
  if (task?.status === "approved") {
    return VERIFICATION_OUTCOME_STATUS_LABEL[task?.verification_outcome] || "Recorded";
  }
  if (task?.status === "pending" || task?.status === "rework") return "To verify";
  return null;
}

// Resident display name, matching the convention used across the resident pages.
export const residentDisplayName = (r) =>
  `${r?.first_name || ""} ${r?.last_name || ""}`.trim() || "Unknown resident";
