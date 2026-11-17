/**
 * Request Reassignment — the assignee's formal "this belongs somewhere else".
 *
 * WHAT IT DOES
 * ------------
 * Writes ONE row to task_reassignment_request (task_id, requested_by, reason)
 * and alerts Operations. It does NOT change task.assigned_to. The task stays
 * with the current assignee, keeps its due date, keeps ageing and shows as
 * late if it goes late — until Operations actually reassigns it, or declines
 * with a reason. Both outcomes notify the requester.
 *
 * ROUTING
 * -------
 * Same target as Error Found: whoever holds the OPERATIONS_ROLE token on
 * functional_assignment (assigned_role or additional_roles). The constant and
 * the resolver are REUSED from src/lib/taskErrorFound.js — there is one
 * Operations seat, not two. With no holder the request goes to the platform
 * owner and a routing_warning is written, exactly as an error report does.
 *
 * WHO MAY DECIDE
 * --------------
 * canReassignTask (src/lib/permissions.js): executive_director, app_manager,
 * or the operations token. Nobody else can change assigned_to anywhere in the
 * UI — the Edit dialog's assignee select is disabled for everyone else.
 *
 * Everything above the CLAIM section is pure (no React, no data layer).
 */

import {
  OPERATIONS_ROLE,
  OPERATIONS_FALLBACK_ROLE,
  errorFoundRecipients,
} from "./taskErrorFound";

export const REASSIGN_STATUS_PENDING = "pending";
export const REASSIGN_STATUS_REASSIGNED = "reassigned";
export const REASSIGN_STATUS_DECLINED = "declined";

/** The open request on a task, if any (the database allows at most one). */
export function pendingRequestFor(requests, taskId) {
  if (!taskId) return null;
  return (requests || []).find((r) => r?.task_id === taskId && r?.status === REASSIGN_STATUS_PENDING) || null;
}

/** Every open request, oldest first — the Operations queue. */
export function pendingRequests(requests) {
  return (requests || [])
    .filter((r) => r?.status === REASSIGN_STATUS_PENDING)
    .sort((a, b) => String(a.requested_at || "").localeCompare(String(b.requested_at || "")));
}

/**
 * May this viewer file a reassignment request on THIS task? The assignee seat
 * (the assignee, or someone covering their queue), on live work, with no
 * request already open.
 */
export function canRequestReassignment({ task, userId, coveredIds, requests }) {
  if (!task || !userId) return false;
  if (!["pending", "rework"].includes(task.status)) return false;
  if (pendingRequestFor(requests, task.id)) return false;
  const isAssignee = userId === task.assigned_to;
  const isCovering = !!task.assigned_to && !!coveredIds?.has?.(task.assigned_to);
  return isAssignee || isCovering;
}

/**
 * Who is alerted when a request is filed. Reuses the Error Found resolver —
 * every active holder of OPERATIONS_ROLE minus the requester, else the
 * platform owner with `fallback: true`. Same seat, same rules, one constant.
 */
export function reassignmentRecipients({ users, rolesFor, requesterId }) {
  return errorFoundRecipients({ users, rolesFor, requesterId });
}

// Re-exported so callers that only import this module still name the one seat.
export { OPERATIONS_ROLE, OPERATIONS_FALLBACK_ROLE };

/** The row a new request writes. */
export function newRequestRow({ task, userId, reason }) {
  const text = String(reason || "").trim();
  if (!task?.id) throw new Error("A reassignment request needs a task.");
  if (!userId) throw new Error("A reassignment request needs a requester.");
  if (!text) throw new Error("Say where you think this task belongs — a reason is required.");
  return {
    task_id: task.id,
    requested_by: userId,
    previous_assignee_id: task.assigned_to || null,
    reason: text,
    status: REASSIGN_STATUS_PENDING,
  };
}

// ── CLAIM (compare-and-set) ─────────────────────────────────────────────────
//
// Same reasoning as claimApprovalDecision / claimErrorFoundClose: two
// Operations seats can act on the same request within a second. Every decision
// is conditional on `status = 'pending'` and reads back the affected rows; the
// loser matches nothing and gets `claimed: false`.

/**
 * Atomically resolve a pending request.
 *
 * @param supabase        the Supabase client (@/lib/supabaseClient)
 * @param opts.requestId  the request's id
 * @param opts.patch      status + resolved_by/at, and new_assignee_id or resolution_note
 * @returns {Promise<{claimed: boolean, request: object|null}>}
 */
export async function claimReassignmentDecision(supabase, { requestId, patch }) {
  if (!requestId) return { claimed: false, request: null };
  if (!patch?.status || patch.status === REASSIGN_STATUS_PENDING) {
    throw new Error("A decision must set the request to reassigned or declined.");
  }
  const { data, error } = await supabase
    .from("task_reassignment_request")
    .update(patch)
    .eq("id", requestId)
    .eq("status", REASSIGN_STATUS_PENDING)
    .select("*");
  if (error) throw error;
  const row = Array.isArray(data) ? data[0] : null;
  return { claimed: !!row, request: row || null };
}

// ── RECURRING COPIES: move the task FIRST, then resolve the request ──────────
// For an ordinary task Reassign claims the request first (first decision wins)
// and then moves the task. For a recurring copy (task_type 'recurring_task')
// the database can refuse the move: one copy per person per occurrence
// (task_recurring_task_unique) and the guard task_recurring_task_guard. Claiming
// first would leave the request saying "reassigned" on a task that never moved.
// So for a recurring copy:
//   1. moveTask()   — if it throws, nothing else runs and the request stays pending;
//   2. claim()      — resolve the request (compare-and-set on status = 'pending');
//   3. lost claim   — someone else decided the request first: revertTask() puts
//                     the task back with its original assignee, and the result
//                     is { claimed: false } ("Already actioned by someone else").
// With no pending request, only moveTask() runs.
// The three steps are passed in so this stays pure and testable.
export async function reassignRecurringCopy({ hasRequest, moveTask, claim, revertTask }) {
  await moveTask();
  if (!hasRequest) return { claimed: true };
  const { claimed } = await claim();
  if (!claimed) {
    await revertTask();
    return { claimed: false };
  }
  return { claimed: true };
}
