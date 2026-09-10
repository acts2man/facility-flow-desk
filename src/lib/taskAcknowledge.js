/**
 * Acknowledge — the assignee's read receipt on a task.
 *
 * WHAT IT IS AND IS NOT
 * ---------------------
 * One click, no dialog: stamps task.acknowledged_at / acknowledged_by so the
 * creator can see the assignee has SEEN the work. That is all it does. It is
 * NOT a gate: a task submits, is approved, is sent back, closes and cancels
 * exactly as before whether or not it was acknowledged. Nothing in this
 * module is consulted by any other action, and nothing here should ever be.
 *
 * WHO SEES THE CONTROL
 * --------------------
 * Only where the creator (assigned_by) is NOT the assignee. A task someone
 * created for themselves has nobody to receipt — the control is hidden
 * entirely (needsAcknowledgment). Approval requests and Error Found reports
 * carry assigned_to = assigned_by (the requester / reporter) and so never show
 * it either; no special-casing needed.
 *
 * Pure — no React, no data layer.
 */

/**
 * Does this task carry an acknowledgment at all — i.e. was it handed to
 * someone other than the person who created it?
 */
export function needsAcknowledgment(task) {
  if (!task?.assigned_to || !task?.assigned_by) return false;
  return task.assigned_to !== task.assigned_by;
}

/** True once the assignee (or their backup) has acknowledged it. */
export function isAcknowledged(task) {
  return !!task?.acknowledged_at;
}

/**
 * "Assigned but not acknowledged" — the filterable state. Only meaningful on
 * live work: a closed or cancelled task no longer needs a receipt.
 */
export function isUnacknowledged(task) {
  if (!needsAcknowledgment(task)) return false;
  if (isAcknowledged(task)) return false;
  return ["pending", "rework", "submitted"].includes(task?.status);
}

/**
 * May this viewer acknowledge THIS task right now? The assignee seat — the
 * assignee, or someone covering their queue — on a task that needs a receipt
 * and has none, while it is still live.
 *
 * @param {{task:object, userId:string|null|undefined, coveredIds?:Set<string>}} opts
 */
export function canAcknowledge({ task, userId, coveredIds }) {
  if (!task || !userId) return false;
  if (!needsAcknowledgment(task) || isAcknowledged(task)) return false;
  if (!["pending", "rework", "submitted"].includes(task.status)) return false;
  const isAssignee = userId === task.assigned_to;
  const isCovering = !!coveredIds?.has?.(task.assigned_to);
  return isAssignee || isCovering;
}

/** The two columns an acknowledgment writes. Nothing else. */
export function acknowledgePatch(userId, nowIso = new Date().toISOString()) {
  return { acknowledged_at: nowIso, acknowledged_by: userId };
}

// ── All Tasks filter ─────────────────────────────────────────────────────────
export const ACK_FILTER_ALL = "all";
export const ACK_FILTER_UNACKNOWLEDGED = "unacknowledged";
export const ACK_FILTER_ACKNOWLEDGED = "acknowledged";
export const ACK_FILTER_NOT_APPLICABLE = "none";

export const ACK_FILTER_OPTIONS = [
  { value: ACK_FILTER_ALL, label: "Any acknowledgment" },
  { value: ACK_FILTER_UNACKNOWLEDGED, label: "Assigned, not acknowledged" },
  { value: ACK_FILTER_ACKNOWLEDGED, label: "Acknowledged" },
  { value: ACK_FILTER_NOT_APPLICABLE, label: "No acknowledgment needed" },
];

/** Does a task match the All Tasks "Acknowledgment" filter value? */
export function ackFilterMatches(task, filter) {
  switch (filter) {
    case ACK_FILTER_UNACKNOWLEDGED: return isUnacknowledged(task);
    case ACK_FILTER_ACKNOWLEDGED: return needsAcknowledgment(task) && isAcknowledged(task);
    case ACK_FILTER_NOT_APPLICABLE: return !needsAcknowledgment(task);
    default: return true;
  }
}
