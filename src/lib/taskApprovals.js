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
 *      `approval_amount` (dollars). The category is always required; the amount
 *      is required for every category except the amount-optional ones (see
 *      AMOUNT_OPTIONAL_CATEGORIES). It may also carry `approval_recurrence`
 *      (how often the cost repeats) and `requested_approver_id` (a named
 *      approver, which narrows the ALERT only — every exec can still act).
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
 * The approval categories, grouped for display. The form renders one section
 * per group; everything that needs the whole list (label lookup, tests, the
 * constraint check) reads the flattened APPROVAL_CATEGORIES below.
 *
 * ⚠ The flattened `value` list must stay in LOCKSTEP with the
 * task_approval_category_check constraint on public.task — the database is the
 * one that rejects an unknown value, and it does so at save time with a
 * constraint error, not a friendly message. Adding a category here without
 * widening the CHECK (or vice versa) breaks the form.
 */
export const APPROVAL_CATEGORY_GROUPS = [
  {
    group: "Finance",
    items: [
      { value: "payment_plan", label: "Payment plan" },
      { value: "write_off", label: "Write-off" },
      { value: "fee_waiver", label: "Fee waiver" },
      { value: "refund", label: "Refund" },
      { value: "ap_disbursement", label: "AP disbursement" },
      { value: "rate_exception", label: "Rate exception" },
    ],
  },
  {
    group: "Purchasing",
    items: [
      { value: "subscription", label: "Subscription / membership" },
      { value: "software", label: "Software / license" },
      { value: "equipment", label: "Equipment / furniture" },
      { value: "supplies", label: "Supplies / bulk order" },
      { value: "vendor_contract", label: "New vendor or contract" },
      { value: "repair", label: "Repair / maintenance" },
      { value: "marketing", label: "Marketing / advertising" },
      { value: "travel", label: "Travel" },
    ],
  },
  {
    group: "People",
    items: [
      { value: "hiring", label: "Hiring / new contractor" },
      { value: "contractor_rate", label: "Contractor pay rate change" },
      { value: "bonus", label: "Bonus / incentive pay" },
    ],
  },
  {
    group: "Other",
    items: [
      { value: "policy_exception", label: "Policy exception" },
      { value: "other", label: "Other" },
    ],
  },
];

/** Every category, flat and in display order — the list the constraint mirrors. */
export const APPROVAL_CATEGORIES = APPROVAL_CATEGORY_GROUPS.flatMap((g) => g.items);

const CATEGORY_LABELS = Object.fromEntries(
  APPROVAL_CATEGORIES.map((c) => [c.value, c.label]),
);

/**
 * How often the approved cost repeats. Stored on task.approval_recurrence; null
 * on every request raised before this field existed, which reads as one-time.
 */
export const APPROVAL_RECURRENCES = [
  { value: "one_time", label: "One-time" },
  { value: "monthly", label: "Monthly" },
  { value: "quarterly", label: "Quarterly" },
  { value: "annual", label: "Annual" },
];

/** What a new request starts on, and what a null recurrence means. */
export const DEFAULT_RECURRENCE = "one_time";

const RECURRENCE_LABELS = Object.fromEntries(
  APPROVAL_RECURRENCES.map((r) => [r.value, r.label]),
);

const RECURRENCE_SUFFIXES = {
  one_time: "",
  monthly: " / month",
  quarterly: " / quarter",
  annual: " / year",
};

/**
 * The per-period tail appended to a formatted amount — " / month", " / quarter",
 * " / year". One-time (and null, and anything unrecognised) yields "", so a
 * caller can append this unconditionally without special-casing the common case.
 */
export function recurrenceSuffix(recurrence) {
  if (!recurrence) return "";
  return RECURRENCE_SUFFIXES[recurrence] ?? "";
}

/** Friendly label for a stored recurrence. Null/unknown -> "One-time". */
export function recurrenceLabel(recurrence) {
  if (!recurrence) return "One-time";
  return RECURRENCE_LABELS[recurrence] || "One-time";
}

/**
 * The two categories that frequently have no dollar figure at all — a policy
 * exception or a catch-all "other" ask is often about permission, not spend.
 * Forcing an amount there would only teach people to type a fake number.
 */
export const AMOUNT_OPTIONAL_CATEGORIES = ["policy_exception", "other"];

/**
 * Is an amount required for this category? True for everything except the two
 * above — INCLUDING an empty category, so the Amount field starts out marked
 * required rather than looking optional until a category is picked.
 */
export function approvalAmountRequired(category) {
  return !AMOUNT_OPTIONAL_CATEGORIES.includes(category);
}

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
 * Format a stored approval_amount for display, optionally with its recurrence —
 * "$98.00 / year". Null/unparseable amount -> "—".
 *
 * The null/"" guard is NOT redundant: Number(null) and Number("") are both 0,
 * which is finite, so without it a request with no amount on file would read as
 * a confident "$0.00" instead of "no amount". When it fires we return the bare
 * em dash with NO suffix — "— / year" says nothing useful about a request that
 * has no figure on it.
 *
 * `recurrence` is optional, so every existing single-argument call site keeps
 * rendering exactly as it did.
 */
export function formatApprovalAmount(amount, recurrence) {
  if (amount === null || amount === undefined || amount === "") return "—";
  const n = Number(amount);
  if (!Number.isFinite(n)) return "—";
  const formatted = new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
  }).format(n);
  return `${formatted}${recurrenceSuffix(recurrence)}`;
}

/**
 * The approval-request half of the create/edit form gate. Callers combine this
 * with the fields every task needs (title / due date / acceptance criteria).
 *
 *   • category   — ALWAYS required. Nothing routes without it.
 *   • amount     — required unless the category is amount-optional
 *                  (approvalAmountRequired). When it IS optional the field may
 *                  be left blank, but anything the user actually TYPED must
 *                  still parse: a half-finished "12x" is a mistake to surface,
 *                  not something to silently drop on the floor and save as null.
 *   • recurrence — never required; null reads as one-time.
 *   • approver   — never required; unset means the whole exec tier.
 *
 * Assignee and reviewer are deliberately not consulted: an approval request has
 * neither (see the header).
 */
export function approvalFormValid(form) {
  if (!form?.approval_category) return false;

  const raw = form?.approval_amount;
  const parsed = parseApprovalAmount(raw);

  if (approvalAmountRequired(form.approval_category)) return parsed !== null;

  const blank = raw === null || raw === undefined || String(raw).trim() === "";
  return blank || parsed !== null;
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

/**
 * Who gets alerted when an approval request is raised.
 *
 * requested_approver_id set  -> ONLY that person, provided they are still in the
 *                               exec tier and active. If they are not (role
 *                               changed, deactivated), fall back to the whole
 *                               tier rather than notifying nobody.
 * requested_approver_id null -> the whole exec tier, as today.
 *
 * The requester is always filtered out — alerting someone about their own
 * request is noise, and they see it on the Approvals tab anyway. That filter is
 * applied LAST, so an exec who names themselves as approver ends up with no
 * recipients and the caller says so, rather than the page quietly emailing them
 * their own request.
 *
 * Targeting only narrows the ALERT. Every exec still sees and can action the
 * request on the Approvals tab, so naming someone who turns out to be away
 * never strands it.
 *
 * @param {Array<object>} opts.users                user_profile rows (active)
 * @param {(u:object)=>string|null} opts.roleFor    raw functional-role resolver
 * @param {string|null} opts.requestedApproverId    the named approver, or null
 * @param {string|null} opts.requesterId            who raised the request
 * @returns {Array<object>} the profiles to alert
 */
export function approvalRecipients({ users, roleFor, requestedApproverId, requesterId }) {
  const execs = execApprovers(users, roleFor);
  const notRequester = (u) => !!u?.id && u.id !== requesterId;

  if (requestedApproverId) {
    const named = execs.filter((u) => u?.id === requestedApproverId);
    // Only honour the target when they ARE still an exec on the live list.
    // Otherwise fall through to the tier — a stale target must never mean
    // "notify nobody".
    if (named.length > 0) return named.filter(notRequester);
  }

  return execs.filter(notRequester);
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
