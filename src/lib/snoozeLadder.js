/**
 * Snooze ladder + manager-approval mapping — PURE logic, no I/O.
 *
 * Used by the screen (FollowUpSnoozeModal copy, button state). The database ENFORCES the same ladder in
 * note_snooze_follow_up / note_request_snooze_approval / note_decide_snooze_approval
 * (migration 20261216010000_note_snooze_manager_approval.sql); managerRoleFor has a SQL twin,
 * note_snooze_manager_role(), and snoozeApproval.test.js fails if the two differ.
 *
 * Ladder semantics (snooze_count is the count BEFORE the snooze being attempted):
 *   0 -> 1, 1 -> 2, 2 -> 3 : allowed, normal
 *   3 -> 4                  : allowed, AND fires a notification to the note author
 *                            (escalation_notified = true)
 *   4+                      : BLOCKED unless manager_approval_granted === true. A manager
 *                            approval covers exactly ONE snooze; the next one needs a new
 *                            approval. There is no hard maximum.
 */

/**
 * Decide what happens for a snooze attempt.
 * @param {number} count current snooze_count (before this attempt)
 * @param {boolean} approvalGranted manager_approval_granted flag on the follow-up
 * @returns {{allowed:boolean, notifiesAuthor:boolean, requiresApproval:boolean, reason:string}}
 */
export function nextSnoozeState(count, approvalGranted = false) {
  const c = Number(count) || 0;
  if (c <= 2) {
    return { allowed: true, notifiesAuthor: false, requiresApproval: false, reason: "normal" };
  }
  if (c === 3) {
    // 3 -> 4: allowed but notifies the author
    return { allowed: true, notifiesAuthor: true, requiresApproval: false, reason: "notify_author" };
  }
  // c >= 4: every further snooze needs its own manager approval
  if (approvalGranted) {
    return { allowed: true, notifiesAuthor: false, requiresApproval: false, reason: "approved" };
  }
  return { allowed: false, notifiesAuthor: false, requiresApproval: true, reason: "needs_manager_approval" };
}

/**
 * Banner copy + tone for the snooze modal, keyed to the attempt number being made.
 * attemptNumber = current snooze_count + 1 (the attempt the user is about to make).
 * @param {number} count current snooze_count (before this attempt)
 * @param {string} [authorName] note author display name, for the warning copy
 * @returns {{tone:"info"|"amber"|"red", title:string, body:string, requestApprovalMode:boolean}}
 */
export function snoozeBannerCopy(count, authorName = "the note author", approval = {}) {
  const c = Number(count) || 0;
  const { granted = false, requested = false } = approval || {};
  const attempt = c + 1;
  if (c <= 1) {
    // attempts 1, 2
    return {
      tone: "info",
      title: `Snooze ${attempt} of 3`,
      body: "",
      requestApprovalMode: false,
    };
  }
  if (c === 2) {
    // attempt 3 — amber, last normal snooze
    return {
      tone: "amber",
      title: "Snooze 3 of 3",
      body: "After this, the next snooze notifies the note author.",
      requestApprovalMode: false,
    };
  }
  if (c === 3) {
    // attempt 4 — stronger warning, will notify author
    return {
      tone: "amber",
      title: "Heads up",
      body: `This snooze will notify ${authorName}. Every snooze after this needs a manager's approval.`,
      requestApprovalMode: false,
    };
  }
  // c >= 4: an approval covers exactly one snooze
  if (granted) {
    return {
      tone: "amber",
      title: "Manager approved one more snooze",
      body: "The next snooze after this one needs a new approval.",
      requestApprovalMode: false,
    };
  }
  if (requested) {
    return {
      tone: "amber",
      title: "Waiting for a manager",
      body: "A manager has been asked to approve one more snooze. You can still complete the follow-up.",
      requestApprovalMode: false,
      waitingForApproval: true,
    };
  }
  return {
    tone: "red",
    title: "Manager approval required",
    body: "You've reached the snooze limit. Request manager approval to snooze once more.",
    requestApprovalMode: true,
  };
}

/**
 * Manager-mapping for snooze approval routing.
 * Returns the role that should approve a snooze for an assignee of the given role.
 * @param {string} assigneeRole functional role of the follow-up assignee
 * @returns {string} manager role (defaults to executive_director)
 */
export function managerRoleFor(assigneeRole) {
  switch (assigneeRole) {
    case "accounting_manager": return "executive_director";
    case "accounting": return "accounting_manager"; // non-manager accounting users
    case "home_admin": return "home_director";
    case "home_overseer": return "home_director";
    case "compliance_manager": return "home_director"; // Team Leads report to the Home Director
    case "home_director": return "executive_director";
    case "office_manager": return "executive_director";
    case "resident_services_coordinator": return "executive_director";
    case "executive_director": return "app_manager";
    case "caregiver": return "home_admin"; // caregivers shouldn't have follow-ups in practice
    default: return "executive_director";
  }
}

/** The executive tier may always decide a snooze approval, besides the assignee's manager role. */
export const SNOOZE_APPROVAL_ALWAYS_ROLES = Object.freeze(["executive_director", "app_manager"]);
