/**
 * Error Found flow — helpers for internal error reports on the task module.
 *
 * WHAT AN ERROR FOUND REPORT IS
 * -----------------------------
 * An ordinary `task` row with `task_type = 'error_found'`. It records that
 * somebody found and (usually) fixed a routine internal mistake — a payment
 * posted to the wrong invoice, a rate keyed wrongly — so the organisation can
 * count them per month and see what they touched. It differs from a normal
 * task in exactly three ways:
 *
 *   1. It is NOT assigned to one person. `assigned_to` is the REPORTER (so the
 *      report stays visible on their own list) and `reviewer_id` is always
 *      null. It is routed to the Operations seat(s) — see errorFoundRecipients.
 *   2. It carries three optional fields: error_what_wrong, error_what_affected
 *      and error_corrected (boolean, default false).
 *   3. ONLY OPERATIONS CLOSES IT. The reporter cannot "Mark done": the queue
 *      card hides the control (canCloseFromAssigneeSeat), submitMutation
 *      refuses the write, AND the database trigger refuses status='approved'
 *      on an error_found row that has no error_closed_by. The one way to close
 *      it is claimErrorFoundClose below — a compare-and-set update that stamps
 *      error_closed_by, exactly the shape the exec tier uses for approvals.
 *
 * WHY THE NULL REVIEWER CANNOT AUTO-APPROVE IT
 * --------------------------------------------
 * submitMutation's legacy branch self-closes a task with no reviewer straight
 * to 'approved'. An Error Found report also has no reviewer, so that branch
 * would close it on submit. It cannot reach that branch: the button never
 * renders (canCloseFromAssigneeSeat is false for error_found), the mutation
 * throws before writing (isErrorFound guard), and if some future path wrote
 * status='approved' anyway, the trigger raises a check_violation because
 * error_closed_by is null. The self-approval collapse (selfClosesOnSubmit)
 * requires reviewer_id to be NON-null, so a null reviewer never trips it.
 *
 * ROUTING
 * -------
 * Operations is not a functional role of its own in this system — the person
 * who IS Operations holds executive_director as their primary role. Routing
 * therefore keys on an `operations` role TOKEN held on functional_assignment,
 * in either assigned_role or additional_roles (the same additional_roles the
 * Admin Users page already edits and AuthContext already resolves). Whoever
 * holds the token receives the report; nobody else does — in particular it
 * NEVER fans out to the executive tier.
 *
 * Everything above the CLAIM section is PURE (no React, no data layer).
 */

import { TASK_TYPE_ERROR_FOUND, isErrorFound } from "./taskTypes";
import { laDateOf } from "./dateLA";

/**
 * The role token an Error Found report is routed to. Held on
 * functional_assignment.assigned_role OR .additional_roles — see rolesOf in
 * the Tasks page. Assigning or moving it is a DATA change on the Admin Users
 * page; no code changes when the seat changes hands.
 */
export const OPERATIONS_ROLE = "operations";

/**
 * When NO active user holds OPERATIONS_ROLE, the report goes to this role
 * instead — the platform owner, and only the platform owner — so an error
 * report never routes to nobody, and never to the whole executive tier.
 */
export const OPERATIONS_FALLBACK_ROLE = "app_manager";

/**
 * Who may CLOSE an Error Found report: the Operations seat, plus the platform
 * owner (who is also the fallback recipient, so a report that reached them can
 * be closed by them). Deliberately NOT executive_director — the exec tier does
 * not receive these and does not work them.
 */
export const ERROR_FOUND_CLOSER_ROLES = [OPERATIONS_ROLE, OPERATIONS_FALLBACK_ROLE];

function normRole(role) {
  return typeof role === "string" ? role.trim().toLowerCase() : "";
}

/** Every role a user holds, normalised: primary first, then additional. */
function normRoles(roles) {
  return (Array.isArray(roles) ? roles : [roles]).map(normRole).filter(Boolean);
}

/**
 * Does this set of roles (primary + additional) include one that may close an
 * Error Found report?
 *
 * @param {string|null|undefined} functionalRole  primary functional role
 * @param {string[]} [additionalRoles]            functional_assignment.additional_roles
 */
export function canCloseErrorFound(functionalRole, additionalRoles = []) {
  const held = normRoles([functionalRole, ...(Array.isArray(additionalRoles) ? additionalRoles : [])]);
  return held.some((r) => ERROR_FOUND_CLOSER_ROLES.includes(r));
}

/**
 * The active users holding OPERATIONS_ROLE, resolved from live data — never a
 * hardcoded name or id.
 *
 * `rolesFor(user)` must return EVERY role the user holds — primary AND
 * additional — as an array. The Tasks page builds it off the same
 * functional_assignment rows makeUserVisibility uses, plus each row's
 * additional_roles.
 *
 * @param {Array<object>} users              user_profile rows (active)
 * @param {(u:object)=>string[]} rolesFor    all-roles resolver
 */
export function operationsRecipients(users, rolesFor) {
  return (users || []).filter((u) => normRoles(rolesFor?.(u)).includes(OPERATIONS_ROLE));
}

/**
 * Who gets alerted when an Error Found report is raised.
 *
 *   • Every active holder of OPERATIONS_ROLE, minus the reporter.
 *   • If that leaves NOBODY (the role is unassigned, or the reporter is the
 *     only holder) → every active holder of OPERATIONS_FALLBACK_ROLE, minus
 *     the reporter, and `fallback: true` so the caller can write the warning
 *     to the event log and tell the reporter.
 *
 * It never widens beyond those two roles. An error report is a routine
 * internal correction, not an owner-level event, so the executive tier is
 * deliberately not on this list.
 *
 * @returns {{recipients: Array<object>, fallback: boolean, reason: string|null}}
 *          reason: "unassigned" (nobody holds the role) | "requester" (the
 *          reporter is the only holder) | null when Operations was reached.
 */
export function errorFoundRecipients({ users, rolesFor, requesterId }) {
  const notRequester = (u) => !!u?.id && u.id !== requesterId;
  const ops = operationsRecipients(users, rolesFor);
  const opsToNotify = ops.filter(notRequester);
  if (opsToNotify.length > 0) return { recipients: opsToNotify, fallback: false, reason: null };

  const owners = (users || [])
    .filter((u) => normRoles(rolesFor?.(u)).includes(OPERATIONS_FALLBACK_ROLE))
    .filter(notRequester);
  return {
    recipients: owners,
    fallback: true,
    reason: ops.length === 0 ? "unassigned" : "requester",
  };
}

/** The Pacific calendar month ('YYYY-MM') a report was raised in. */
export function errorFoundMonth(task) {
  const day = laDateOf(task?.created_at);
  return day ? day.slice(0, 7) : null;
}

/**
 * Per-month Error Found counts for reporting, newest month first. Cancelled
 * reports are excluded (a cancelled report was mis-filed, not an error).
 *
 * Each row: { month: 'YYYY-MM', reported, corrected, closed }.
 */
export function errorFoundByMonth(tasks) {
  const by = new Map();
  for (const t of tasks || []) {
    if (!isErrorFound(t) || t.status === "cancelled") continue;
    const month = errorFoundMonth(t);
    if (!month) continue;
    const row = by.get(month) || { month, reported: 0, corrected: 0, closed: 0 };
    row.reported += 1;
    if (t.error_corrected) row.corrected += 1;
    if (t.status === "approved") row.closed += 1;
    by.set(month, row);
  }
  return [...by.values()].sort((a, b) => b.month.localeCompare(a.month));
}

/** 'YYYY-MM' → 'Sep 2026'. Unparseable input is returned as-is. */
export function monthLabel(month) {
  const m = /^(\d{4})-(\d{2})$/.exec(String(month || ""));
  if (!m) return String(month || "");
  return new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, 1)).toLocaleString("en-US", {
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  });
}

// ── CLAIM (compare-and-set) ─────────────────────────────────────────────────
//
// Same reasoning as claimApprovalDecision in taskApprovals.js: two Operations
// seats can both hit Close within the same second, and a plain UPDATE ... WHERE
// id = $1 would let the second silently overwrite error_closed_by. Every close
// is therefore conditional on `status = 'pending' AND task_type = 'error_found'`
// and reads back the affected rows; the loser matches nothing and gets
// `claimed: false`.
//
// The patch MUST carry error_closed_by — the task trigger refuses
// status='approved' on an error_found row without it.

/**
 * Atomically close a pending Error Found report.
 *
 * @param supabase        the Supabase client (@/lib/supabaseClient)
 * @param opts.taskId     the report's id
 * @param opts.patch      columns to write (status, error_closed_by, closed_at, …)
 * @returns {Promise<{claimed: boolean, task: object|null}>}
 */
export async function claimErrorFoundClose(supabase, { taskId, patch }) {
  if (!taskId) return { claimed: false, task: null };
  if (!patch?.error_closed_by) {
    throw new Error("error_closed_by is required to close an Error Found report.");
  }

  const { data, error } = await supabase
    .from("task")
    .update(patch)
    .eq("id", taskId)
    .eq("status", "pending")
    .eq("task_type", TASK_TYPE_ERROR_FOUND)
    .select("*");

  if (error) throw error;

  const row = Array.isArray(data) ? data[0] : null;
  return { claimed: !!row, task: row || null };
}
