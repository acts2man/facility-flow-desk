/**
 * Executive Approval flow — helpers for approval-request tasks.
 *
 * WHAT AN APPROVAL REQUEST IS
 * ---------------------------
 * An ordinary `task` row with `task_type = 'approval_request'`. It differs from
 * a normal task in exactly three ways:
 *
 *   1. It is NOT assigned to one person. `assigned_to` is the REQUESTER (so the
 *      request stays visible to whoever raised it) and `reviewer_id` is always
 *      null. The request is routed to the executive_director / app_manager tier
 *      as a GROUP.
 *   2. It carries `approval_category` (one of APPROVAL_CATEGORIES) and
 *      `approval_amount` (dollars) — both required at create time.
 *   3. FIRST APPROVE WINS. The first exec to act resolves it for everyone:
 *        approve -> status 'approved', approved_by = that exec, closed_at = now
 *        decline -> status 'rework',  approved_by stays null, review_note = why
 *      A decline deliberately does NOT increment rework_count: the requester did
 *      no work to redo, and the count feeds the per-person rework-rate rollup.
 *
 * `approved_by` is the permanent record that the approval existed. It is only
 * ever written by a successful claim (below), and never cleared.
 *
 * Everything above the CLAIM section is PURE (no React, no data layer) so it is
 * unit-testable in a node environment — same convention as userVisibility.js.
 */

/** The task_type value that marks a task as an approval request. */
export const TASK_TYPE_APPROVAL = "approval_request";

/**
 * The six approval categories, in display order. `value` matches the
 * task_approval_category_check constraint in
 * supabase/migrations/20260826130000_task_approval_requests.sql — the two lists
 * must stay in lockstep, or a save fails at the database.
 */
export const APPROVAL_CATEGORIES = [
  { value: "payment_plan", label: "Payment plan" },
  { value: "write_off", label: "Write-off" },
  { value: "fee_waiver", label: "Fee waiver" },
  { value: "refund", label: "Refund" },
  { value: "ap_disbursement", label: "AP disbursement" },
  { value: "rate_exception", label: "Rate exception" },
];

const CATEGORY_LABELS = Object.fromEntries(
  APPROVAL_CATEGORIES.map((c) => [c.value, c.label]),
);

/** Friendly label for a stored category value. Unknown/empty -> "—". */
export function approvalCategoryLabel(value) {
  if (!value) return "—";
  return CATEGORY_LABELS[value] || value;
}

/** True when this task row is an approval request. */
export function isApprovalRequest(task) {
  return task?.task_type === TASK_TYPE_APPROVAL;
}

/**
 * Parse a dollar amount typed into the Amount field. Accepts a number or a
 * string (tolerating "$", commas and surrounding space). Returns a finite
 * POSITIVE number, or null when the input isn't a usable amount — an approval
 * for $0 or a negative sum is not a thing anyone can act on.
 */
export function parseApprovalAmount(input) {
  if (input === null || input === undefined || input === "") return null;
  const cleaned = typeof input === "string" ? input.replace(/[$,\s]/g, "") : input;
  const n = Number(cleaned);
  if (!Number.isFinite(n) || n <= 0) return null;
  return n;
}

/**
 * Format a stored approval_amount for display. Null/unparseable -> "—".
 *
 * The null/"" guard is NOT redundant: Number(null) and Number("") are both 0,
 * which is finite, so without it a request with no amount on file would read as
 * a confident "$0.00" instead of "no amount".
 */
export function formatApprovalAmount(amount) {
  if (amount === null || amount === undefined || amount === "") return "—";
  const n = Number(amount);
  if (!Number.isFinite(n)) return "—";
  return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(n);
}

/**
 * The approval-request half of the create/edit form gate. Category AND a usable
 * amount are both required; assignee and reviewer are NOT (an approval request
 * has no single assignee — see the header). Callers combine this with the
 * fields every task needs (title / due date / acceptance criteria).
 */
export function approvalFormValid(form) {
  return !!(form?.approval_category && parseApprovalAmount(form?.approval_amount) !== null);
}

/**
 * May this task be closed from the ASSIGNEE seat — the "Submit" / "Mark done"
 * control on the queue card and in the thread composer?
 *
 * This is the union of two rules that have to be evaluated together:
 *
 *   1. An approval request is NEVER closable from that seat, by anyone. It has
 *      no reviewer, and submitMutation treats "no reviewer" as *assignee
 *      self-closes* — which would set status='approved' with no exec involved
 *      and forge the very approval the flow exists to record. Only an exec on
 *      the Approvals tab may close one.
 *   2. Otherwise the seat belongs to the assignee OR to whoever is actively
 *      covering for them (src/lib/coverage.js), on live work only.
 *
 * Rule 1 is checked FIRST and short-circuits, so it holds for the assignee and
 * the covering backup alike — coverage widens WHO occupies the assignee seat, it
 * never widens WHAT that seat may do. Kept here, as one pure predicate, so the
 * property is testable and cannot drift apart between the two call sites.
 *
 * @param opts.task        the task row
 * @param opts.userId      the acting user's id
 * @param opts.coveredIds  Set of user ids the actor is actively covering for
 */
export function canCloseFromAssigneeSeat({ task, userId, coveredIds }) {
  if (!task) return false;
  if (isApprovalRequest(task)) return false;
  if (!["pending", "rework"].includes(task.status)) return false;
  const isAssignee = !!userId && userId === task.assigned_to;
  const isCovering = !!task.assigned_to && !!coveredIds?.has?.(task.assigned_to);
  return isAssignee || isCovering;
}

/**
 * Whole-day age of a task, from created_at to now. Used for the "Age" column on
 * the Approvals tab — how long an exec has left this sitting. Returns null when
 * created_at is missing or unparseable.
 */
export function approvalAgeDays(task, now = Date.now()) {
  const t = Date.parse(task?.created_at);
  if (Number.isNaN(t)) return null;
  return Math.max(0, Math.floor((now - t) / 86400000));
}

/**
 * The exec tier an approval request is routed to, resolved from live data —
 * never a hardcoded list of names or ids.
 *
 * `roleFor` must be the RAW functional-role resolver from
 * makeUserVisibility(functional_assignment rows).roleFor — the same
 * case-insensitive user_email -> assigned_role join every other Tasks-page role
 * check uses. Pass the profiles you already fetched (active users).
 *
 * @param {Array<object>} users     user_profile rows
 * @param {(u:object)=>string|null} roleFor  raw role resolver
 * @returns {Array<object>} the exec-tier profiles, order preserved
 */
export function execApprovers(users, roleFor) {
  return (users || []).filter((u) => {
    const r = roleFor?.(u);
    const norm = typeof r === "string" ? r.trim().toLowerCase() : "";
    return norm === "executive_director" || norm === "app_manager";
  });
}

// ── CLAIM (compare-and-set) ─────────────────────────────────────────────────
//
// Two execs can open the Approvals tab and hit Approve on the same row within
// the same second. A plain UPDATE ... WHERE id = $1 would let the second write
// silently overwrite the first exec's approved_by, so BOTH claims appear to
// succeed and the audit trail names the wrong person.
//
// Instead every decision is a conditional update — `WHERE id = $1 AND status =
// 'pending' AND task_type = 'approval_request'` — and we read back the affected
// rows. Postgres serialises the two updates on the row lock: the loser re-checks
// the (now 'approved') status and matches nothing, so it comes back with zero
// rows and `claimed: false`. The caller surfaces that and refreshes.
//
// This goes straight to the Supabase client rather than through
// base44.entities.Task.update() because the entity adapter has no conditional
// form — it keys on id alone and calls .single(), which cannot express "only if
// still pending" and throws rather than reporting zero rows.

/**
 * Atomically claim a pending approval request and apply `patch`.
 *
 * @param supabase        the Supabase client (@/lib/supabaseClient)
 * @param opts.taskId     the approval request's id
 * @param opts.patch      columns to write (status, approved_by, closed_at, …)
 * @returns {Promise<{claimed: boolean, task: object|null}>}
 *          claimed:false means someone else already actioned it.
 */
export async function claimApprovalDecision(supabase, { taskId, patch }) {
  if (!taskId) return { claimed: false, task: null };

  const { data, error } = await supabase
    .from("task")
    .update(patch)
    .eq("id", taskId)
    .eq("status", "pending")
    .eq("task_type", TASK_TYPE_APPROVAL)
    .select("*");

  if (error) throw error;

  const row = Array.isArray(data) ? data[0] : null;
  return { claimed: !!row, task: row || null };
}
