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
 * The healthy state is EXACTLY ONE active holder (operationsRoutingHealth):
 *   • 0 holders  → 'unassigned'. The report goes to the platform owner alone,
 *                  a routing_warning event is written, and the Tasks page /
 *                  System Health page show a warning until the token is set.
 *   • 2+ holders → 'multiple'. EVERY holder is alerted (a report is never
 *                  dropped), AND it is treated as a misconfiguration: a
 *                  routing_warning event is written and the same two pages
 *                  warn that ownership is ambiguous until it is one person.
 * Moving the seat is a data change on Admin Users (Additional Roles); see
 * docs/TASK_ERROR_FOUND_ROUTING.md.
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

function normEmail(email) {
  return typeof email === "string" ? email.trim().toLowerCase() : "";
}

/**
 * Build the all-roles resolver the routing helpers take, from raw
 * functional_assignment rows: primary assigned_role first, then every
 * additional_roles entry. Case-insensitive email join, same as
 * makeUserVisibility. Shared by the Tasks page (routing) and System Health
 * (the routing check) so the two can never disagree about who holds the token.
 *
 * @param {Array<object>} assignments  functional_assignment rows
 * @returns {(u:object)=>string[]}
 */
export function rolesForFromAssignments(assignments) {
  const byEmail = {};
  for (const a of assignments || []) {
    const email = normEmail(a?.user_email);
    if (!email) continue;
    byEmail[email] = [a.assigned_role, ...(Array.isArray(a.additional_roles) ? a.additional_roles : [])]
      .map(normRole)
      .filter(Boolean);
  }
  return (u) => byEmail[normEmail(u?.email)] || [];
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
 * Is Error Found routing configured correctly RIGHT NOW? Read by the Tasks
 * page banner and the System Health check. `users` should be the ACTIVE
 * profiles — a deactivated holder does not count.
 *
 * @returns {{status: "ok"|"unassigned"|"multiple", holders: Array<object>}}
 */
export function operationsRoutingHealth(users, rolesFor) {
  const holders = operationsRecipients(users, rolesFor);
  if (holders.length === 0) return { status: "unassigned", holders };
  if (holders.length > 1) return { status: "multiple", holders };
  return { status: "ok", holders };
}

/** The wording the banner and the health check both use. */
export function operationsRoutingMessage(health, nameOf = (u) => u?.email || u?.id) {
  if (!health || health.status === "ok") return null;
  if (health.status === "unassigned") {
    return `No active user holds the "${OPERATIONS_ROLE}" role. Possible corrections are going to the platform owner instead of Operations. Fix: Admin Users → Additional Roles → add "Operations" to the Operations lead.`;
  }
  const names = health.holders.map(nameOf).join(", ");
  return `${health.holders.length} users hold the "${OPERATIONS_ROLE}" role (${names}). Every one of them is alerted on each possible correction, but ownership is ambiguous — it should be exactly one person. Fix: Admin Users → Additional Roles → remove it from all but the Operations lead.`;
}

/**
 * Who gets alerted when an Error Found report is raised.
 *
 *   • Every active holder of OPERATIONS_ROLE, minus the reporter. With more
 *     than one holder EVERY holder is alerted — a report is never dropped on
 *     a misconfiguration — and `multiple: true` comes back so the caller can
 *     record the ambiguity.
 *   • If that leaves NOBODY (the role is unassigned, or the reporter is the
 *     only holder) → every active holder of OPERATIONS_FALLBACK_ROLE, minus
 *     the reporter, and `fallback: true` so the caller can write the warning
 *     to the event log and tell the reporter.
 *
 * It never widens beyond those two roles. An error report is a routine
 * internal correction, not an owner-level event, so the executive tier is
 * deliberately not on this list.
 *
 * @returns {{recipients: Array<object>, fallback: boolean, multiple: boolean, reason: string|null}}
 *          reason: "unassigned" (nobody holds the role) | "requester" (the
 *          reporter is the only holder) | null when Operations was reached.
 */
export function errorFoundRecipients({ users, rolesFor, requesterId }) {
  const notRequester = (u) => !!u?.id && u.id !== requesterId;
  const ops = operationsRecipients(users, rolesFor);
  const opsToNotify = ops.filter(notRequester);
  if (opsToNotify.length > 0) {
    return { recipients: opsToNotify, fallback: false, multiple: ops.length > 1, reason: null };
  }

  const owners = (users || [])
    .filter((u) => normRoles(rolesFor?.(u)).includes(OPERATIONS_FALLBACK_ROLE))
    .filter(notRequester);
  return {
    recipients: owners,
    fallback: true,
    multiple: false,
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

// ── WHO MADE THE ERROR (record-keeping only) ────────────────────────────────
//
// task.error_made_by is an OPTIONAL staff member: the reporter's guess at
// creation, confirmed or changed by Operations before close. It is data only —
// it routes nothing, alerts nobody, and grants the named person NO visibility
// of the report (can_see_task is untouched). "Confirmed" is
// error_made_by_confirmed_by + error_made_by_confirmed_at, stamped only by a
// user who may close Error Found reports (canCloseErrorFound). A confirmed
// NULL means Operations settled on "not a person / not known".

/** "" / undefined from the picker means "not specified" — store NULL, never "". */
export function errorMadeByValue(value) {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

/**
 * The display line for the "made by" fact on a report.
 *
 * @param {object} task
 * @param {(id:string)=>string} nameFor
 * @returns {{ name: string, specified: boolean, confirmed: boolean, confirmedBy: string|null }}
 */
export function errorMadeByDisplay(task, nameFor = (id) => id) {
  const id = task?.error_made_by || null;
  const confirmed = !!(task?.error_made_by_confirmed_by && task?.error_made_by_confirmed_at);
  return {
    name: id ? nameFor(id) : "Not specified",
    specified: !!id,
    confirmed,
    confirmedBy: confirmed ? nameFor(task.error_made_by_confirmed_by) : null,
  };
}

/**
 * Operations confirming (or changing) who made the error. Throws unless the
 * caller may close Error Found reports — the same gate as the close itself.
 * Never touches status: saving the person does not close the report.
 *
 * @param {object}  opts
 * @param {object}  opts.task        the report
 * @param {string}  opts.madeBy      picker value ("" = not specified)
 * @param {boolean} opts.mayConfirm  canCloseErrorFound for the signed-in user
 * @param {string}  opts.confirmerId the signed-in user's id
 * @param {string}  opts.nowIso
 * @param {(id:string)=>string} [opts.nameFor]
 * @returns {{ patch: object, detail: string }}
 */
export function errorMadeByConfirmPatch({ task, madeBy, mayConfirm, confirmerId, nowIso, nameFor = (id) => id }) {
  if (!mayConfirm) {
    throw new Error("Only Operations can confirm who made the error.");
  }
  if (!isErrorFound(task)) {
    throw new Error("Only an Error Found report records who made the error.");
  }
  if (!confirmerId) throw new Error("A signed-in user is required to confirm.");
  const prev = task.error_made_by || null;
  const next = errorMadeByValue(madeBy);
  const label = (id) => (id ? nameFor(id) : "not specified");
  return {
    patch: {
      error_made_by: next,
      error_made_by_confirmed_by: confirmerId,
      error_made_by_confirmed_at: nowIso,
    },
    detail:
      prev === next
        ? `made by ${label(next)} (confirmed by Operations)`
        : `made by ${label(prev)} → ${label(next)} (confirmed by Operations)`,
  };
}

/**
 * The Edit dialog's contribution for error_made_by, or null when unchanged.
 * An Operations editor's change counts as a confirmation; anyone else's change
 * (the reporter) is a fresh guess, so any earlier confirmation is cleared —
 * the record never shows "confirmed" against a name Operations did not pick.
 */
export function errorMadeByEditPatch({ task, madeBy, mayConfirm, editorId, nowIso, nameFor = (id) => id }) {
  if (!isErrorFound(task)) return null;
  const prev = task.error_made_by || null;
  const next = errorMadeByValue(madeBy);
  if (prev === next) return null;
  const label = (id) => (id ? nameFor(id) : "not specified");
  const confirm = !!(mayConfirm && editorId);
  return {
    patch: {
      error_made_by: next,
      error_made_by_confirmed_by: confirm ? editorId : null,
      error_made_by_confirmed_at: confirm ? nowIso : null,
    },
    detail: `made by ${label(prev)} → ${label(next)}${confirm ? " (confirmed by Operations)" : ""}`,
  };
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
