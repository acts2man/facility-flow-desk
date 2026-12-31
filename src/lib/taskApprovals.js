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
 *      null. An UNTARGETED request is routed to the executive_director tier as a
 *      GROUP (never app_manager — see execApprovers).
 *   2. It carries `approval_category` (one of APPROVAL_CATEGORIES) and
 *      `approval_amount` (dollars). The category is always required; the amount
 *      is required for every category except the amount-optional ones (see
 *      AMOUNT_OPTIONAL_CATEGORIES). It may also carry `approval_recurrence`
 *      (how often the cost repeats) and `requested_approver_id` (a named
 *      approver — see the two-tier note above execApprovers: naming someone
 *      narrows the alert AND makes the request theirs to decide, while the
 *      general tier still sees it).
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

import { TASK_TYPE_APPROVAL, isErrorFound, isInsuranceVerification } from "./taskTypes";

/** The task_type value that marks a task as an approval request. Defined in
 *  src/lib/taskTypes.js alongside the other manual types; re-exported here so
 *  every existing import keeps working. */
export { TASK_TYPE_APPROVAL };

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
      { value: "reimbursement", label: "Reimbursement" },
    ],
  },
  {
    group: "People",
    items: [
      { value: "hiring", label: "Hiring / new contractor" },
      { value: "contractor_rate", label: "Contractor pay rate change" },
      { value: "bonus", label: "Bonus / incentive pay" },
      { value: "holiday_pay", label: "Holiday / special day pay" },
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

/**
 * The category of the approval task that an overseer's SECOND (or later) request for more time creates
 * (task_extension_submit, migration 20261207002800). It is in the database CHECK but deliberately NOT in APPROVAL_CATEGORIES /
 * APPROVAL_CATEGORY_GROUPS: nobody picks it on the "new approval request" form. Only the extension functions create it, and only
 * task_extension_decide may approve or decline it (a trigger refuses every direct write to its status).
 */
/** A request to be paid back for something already bought (receipt attached). It can point at the earlier purchase approval, or say
 *  it was an urgent purchase with no prior approval. Approving it records the decision only: no payment is sent or recorded. */
export const REIMBURSEMENT_CATEGORY = "reimbursement";

/**
 * Other reimbursement requests that point at the SAME earlier purchase approval as this one. A warning only: two can be legitimate
 * (a partial refund and a second receipt), so nothing is blocked. Declined / cancelled ones do not count.
 */
export function duplicateReimbursements(task, allTasks) {
  if (!task || task.approval_category !== REIMBURSEMENT_CATEGORY) return [];
  if (task.source_entity_type !== "approval_request" || !task.source_entity_id) return [];
  return (allTasks || []).filter(
    (t) =>
      t.id !== task.id &&
      t.task_type === "approval_request" &&
      t.approval_category === REIMBURSEMENT_CATEGORY &&
      t.source_entity_type === "approval_request" &&
      t.source_entity_id === task.source_entity_id &&
      !["cancelled", "declined", "rejected"].includes(t.status),
  );
}

export const TASK_EXTENSION_CATEGORY = "task_extension";

const CATEGORY_LABELS = {
  ...Object.fromEntries(APPROVAL_CATEGORIES.map((c) => [c.value, c.label])),
  [TASK_EXTENSION_CATEGORY]: "Extension request",
};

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

/** An approval task made by a request for more time. Decided through task_extension_decide, never by the generic approve / decline. */
export function isExtensionApproval(task) {
  return isApprovalRequest(task) && task?.approval_category === TASK_EXTENSION_CATEGORY;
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
  // A reimbursement names the earlier approval it follows, or says it was an urgent purchase made without asking first.
  if (form.approval_category === REIMBURSEMENT_CATEGORY && !form.prior_approval_id && !form.reimb_urgent) return false;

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
 *   1b. An Error Found report is refused for exactly the same reason: it too
 *      has no reviewer, and it closes ONLY through Operations
 *      (src/lib/taskErrorFound.js). The database enforces this as well — the
 *      task trigger refuses status='approved' on an error_found row without
 *      error_closed_by — so this predicate is the UI half of a two-layer guard.
 *   2. Otherwise the seat belongs to the assignee OR to whoever is actively
 *      covering for them (src/lib/coverage.js), on live work only.
 *
 * Rules 1 and 1b are checked FIRST and short-circuit, so they hold for the
 * assignee and the covering backup alike — coverage widens WHO occupies the
 * assignee seat, it never widens WHAT that seat may do. Kept here, as one pure
 * predicate, so the property is testable and cannot drift between call sites.
 *
 * @param opts.task        the task row
 * @param opts.userId      the acting user's id
 * @param opts.coveredIds  Set of user ids the actor is actively covering for
 */
export function canCloseFromAssigneeSeat({ task, userId, coveredIds }) {
  if (!task) return false;
  if (isApprovalRequest(task)) return false;
  if (isErrorFound(task)) return false;
  // Closes by recording an outcome (src/lib/insuranceVerification.js), never
  // from the queue — same reason as the two above: no reviewer, so "Mark done"
  // would self-close it with nothing recorded.
  if (isInsuranceVerification(task)) return false;
  // Placement approval: closes only by Approve / Deny on the lead (the database closes every copy).
  if (task.task_type === "placement_approval") return false;
  // Civil penalty pay task: closes only by Mark paid on the Civil Penalties page, which records how it was paid
  // (task_civil_penalty_guard refuses a direct status change).
  if (task.task_type === "civil_penalty_payment") return false;
  if (!["pending", "rework"].includes(task.status)) return false;
  const isAssignee = !!userId && userId === task.assigned_to;
  const isCovering = !!task.assigned_to && !!coveredIds?.has?.(task.assigned_to);
  return isAssignee || isCovering;
}

/**
 * SELF-APPROVAL COLLAPSE — does closing this task from the assignee seat land
 * it straight on 'approved', skipping the 'submitted' (In review) state?
 *
 * True when the reviewer IS the assignee: the review step would be the same
 * person approving their own submission, so there is nothing to wait for. The
 * CREATOR is deliberately not consulted — a task someone created for themselves
 * with an OUTSIDE reviewer keeps its review step.
 *
 * This is the UI twin of Rule 1 in the task trigger
 * (20260908120000_task_error_found_and_self_close): the database rewrites any
 * 'submitted' row whose reviewer = assignee to 'approved' regardless of what
 * wrote it, so this predicate only decides what the button says and which
 * events/alerts the client records — it is never the enforcement point.
 *
 * A null reviewer is NOT a self-close here: that is the reviewer-less branch in
 * submitMutation (the reviewer is optional on an ordinary task, so Mark done
 * closes it). Keeping the two apart matters because an Error Found report also
 * has a null reviewer and must never close from this seat at all.
 */
export function selfClosesOnSubmit(task) {
  if (!task?.reviewer_id || !task?.assigned_to) return false;
  return task.reviewer_id === task.assigned_to;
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

/** Normalise a functional role for comparison (trim + lowercase). Mirrors the
 *  normRole in userVisibility.js — same join, same casing tolerance. */
function normApprovalRole(role) {
  return typeof role === "string" ? role.trim().toLowerCase() : "";
}

/**
 * TWO TIERS, deliberately different
 * --------------------------------
 * execApprovers()   — the ROUTING tier. Who an UNTARGETED request fans out to,
 *                     and who a stale named approver falls back to.
 * approverOptions() — the PICKER tier. Who may be NAMED on a specific request.
 *
 * home_director is in the second and not the first: a Home Director may be
 * handed one approval directly, but is never a default recipient for the whole
 * queue. Everything a Home Director can do with that named request is scoped to
 * it alone — see canDecideApproval() in src/lib/permissions.js.
 */

/** Roles that may be NAMED as the approver on a request (the picker tier).
 *  app_manager and it_department are SYSTEM roles and are never in this list. */
export const NAMED_APPROVER_ROLES = ["executive_director", "home_director"];

/**
 * The exec tier an approval request is ROUTED to, resolved from live data —
 * never a hardcoded list of names or ids.
 *
 * The routing tier is `executive_director` ONLY. `app_manager` is deliberately
 * excluded: it is a SYSTEM role (SYSTEM_ROLES in src/lib/userVisibility.js — an
 * infrastructure identity that must never render in operator-facing UI), so the
 * builder account must neither be offered as an approver nor alerted on every
 * untargeted request. `home_director` is excluded too — they are nameable (see
 * approverOptions) but are not a default recipient for the whole queue.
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
  return (users || []).filter(
    (u) => normApprovalRole(roleFor?.(u)) === "executive_director",
  );
}

/**
 * Who may be NAMED as the approver on a request — the list the Approver picker
 * renders. Same shape, same live-data contract and same normalisation as
 * execApprovers, but matching NAMED_APPROVER_ROLES instead of the routing tier.
 *
 * This is the PICKER tier, and it is WIDER than the routing tier by exactly one
 * role: home_director. Naming a Home Director hands them that one request; it
 * never puts them on the general queue.
 *
 * app_manager and it_department must NEVER appear here — they are SYSTEM_ROLES
 * (src/lib/userVisibility.js) and are not staff a requester picks from a list.
 *
 * @param {Array<object>} users     user_profile rows
 * @param {(u:object)=>string|null} roleFor  raw role resolver
 * @returns {Array<object>} the nameable profiles, order preserved
 */
export function approverOptions(users, roleFor) {
  return (users || []).filter((u) =>
    NAMED_APPROVER_ROLES.includes(normApprovalRole(roleFor?.(u))),
  );
}

/**
 * Who gets alerted when an approval request is raised.
 *
 * requested_approver_id set  -> ONLY that person, provided they are still a
 *                               VALID NAMED APPROVER (approverOptions) and
 *                               active. If they are not (role changed,
 *                               deactivated), fall back to the ROUTING tier
 *                               (execApprovers) rather than notifying nobody.
 * requested_approver_id null -> the whole routing tier, as today.
 *
 * The two tiers are deliberately different lists. The "is the named approver
 * still valid" check runs against approverOptions() — the picker tier — because
 * a home_director may legitimately be named on a request and must not read as
 * stale. The FALLBACK is execApprovers() — the executive tier, never the builder
 * account (app_manager is a SYSTEM role and is in neither list).
 *
 * The requester is always filtered out — alerting someone about their own
 * request is noise, and they see it on the Approvals tab anyway. That filter is
 * applied LAST, so an approver who names themselves ends up with no recipients
 * and the caller says so, rather than the page quietly emailing them their own
 * request.
 *
 * @param {Array<object>} opts.users                user_profile rows (active)
 * @param {(u:object)=>string|null} opts.roleFor    raw functional-role resolver
 * @param {string|null} opts.requestedApproverId    the named approver, or null
 * @param {string|null} opts.requesterId            who raised the request
 * @returns {Array<object>} the profiles to alert
 */
export function approvalRecipients({ users, roleFor, requestedApproverId, requesterId }) {
  const notRequester = (u) => !!u?.id && u.id !== requesterId;

  if (requestedApproverId) {
    const named = approverOptions(users, roleFor).filter(
      (u) => u?.id === requestedApproverId,
    );
    // Only honour the target when they are still a valid named approver on the
    // live list. Otherwise fall through to the routing tier — a stale target
    // must never mean "notify nobody".
    if (named.length > 0) return named.filter(notRequester);
  }

  return execApprovers(users, roleFor).filter(notRequester);
}

/**
 * The toast shown after an approval request is saved, built from what really happened.
 *
 * Who gets alerted is decided by the database (task_approval_notify_executives), so this only reports the outcome:
 *   • notifyFailed  — the alert could not be sent at all (the server call failed AND this screen could not build a list).
 *   • execCount 0   — the server ran and found nobody to alert: no other active executive_director, or the requester named herself.
 *   • otherwise     — says how many were alerted, or who, when a named approver was chosen.
 * The old text blamed a missing executive_director OR app_manager role; app_manager is not in the routing tier (see execApprovers),
 * and an overseer's screen could not see the roles at all, so that sentence was often untrue.
 *
 * @returns {{title:string, description:string, variant?:string}} props for toast()
 */
export function approvalNotifyOutcome({ execCount, targetedName, notifyFailed } = {}) {
  if (notifyFailed) {
    return {
      title: "Approval request saved — executives were NOT alerted",
      description:
        "The request is on the Approvals tab, but the alert to the executives could not be sent. Ask an executive to open the Approvals tab.",
      variant: "destructive",
    };
  }
  if (!execCount) {
    return {
      title: "Approval request saved — no one to alert",
      description:
        "No other active executive_director could be alerted (you are the only one, or you named yourself as the approver). The request is on the Approvals tab.",
      variant: "destructive",
    };
  }
  if (targetedName) {
    return {
      title: "Approval request sent",
      description: `${targetedName} was notified — any executive can still action it, so it won't stall.`,
    };
  }
  return {
    title: "Approval request sent",
    description: `${execCount} executive${execCount === 1 ? "" : "s"} notified — the first decision closes it.`,
  };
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

/**
 * Contractor pay rate change (owner rule 2026-12-29): the requester never types or sees anyone's current rate. The Amount box
 * is the INCREASE they are asking for, with what it is per (task.approval_rate_unit, CHECK in migration 20261230053500). Approving
 * the request changes nobody's pay by itself; whoever runs pay changes the rate on the staff profile.
 */
export const RATE_INCREASE_CATEGORY = "contractor_rate";
export const RATE_UNITS = [
  { value: "hour", label: "per hour" },
  { value: "day", label: "per day" },
  { value: "week", label: "per week" },
  { value: "month", label: "per month" },
];
export const DEFAULT_RATE_UNIT = "day";

export function isRateIncrease(category) {
  return category === RATE_INCREASE_CATEGORY;
}

export function rateUnitLabel(unit) {
  return RATE_UNITS.find((u) => u.value === unit)?.label || "";
}

/**
 * What a request asks for, the way every screen and email shows it: "+$2.00 per day increase" for a pay rate change (no unit on
 * a row saved before the unit existed), otherwise the amount with its recurrence, exactly as formatApprovalAmount.
 */
export function formatApprovalAsk(task) {
  if (isRateIncrease(task?.approval_category)) {
    const base = formatApprovalAmount(task?.approval_amount);
    if (base === "—") return base;
    const unit = rateUnitLabel(task?.approval_rate_unit);
    return `+${base}${unit ? ` ${unit}` : ""} increase`;
  }
  return formatApprovalAmount(task?.approval_amount, task?.approval_recurrence);
}
