// Which signed-in logins may call issue-timesheet-links. Pure - unit-tested in
// __tests__/timesheetLinkAccess.test.ts (and against the client's canAccess in
// src/lib/__tests__/timesheetLinkAccessGate.test.js, the drift alarm).
//
// WHY. The function is verify_jwt=false. Besides the cron token it accepted ANY signed-in user
// (a caregiver login, a placement agent...) who named a shift: that emails a live timesheet link to the
// caregiver, and with reissue_rejected mints a correction link. There was no role check.
//
// THE RULE. The caller must be able to open the page that holds the button:
//   * the Scheduling board (/scheduling) - the check requested for this fix, reused exactly:
//     the four blanket roles, a platform admin with no role, or the tab grant Workforce / Workforce:scheduling;
//   * the Timesheets page (/timesheets) - its Resend / Reject buttons call the same function
//     (src/lib/timesheetLinkResend.js, timecardReject.js). Same blanket roles; token Workforce:timesheets.
//   * correction links only (reissue_rejected): the Timecard Approval page (/timecard-approval), whose
//     reject action issues the correction link. It lists home_director in ROLE_NAV_ACCESS, plus the
//     token Workforce:timecard-approval. Without this a Home Director could still reject a timecard but
//     the caregiver would get no link to correct it (issueCorrectionLink swallows the failure).
// Each is evaluated with the SAME function (canOpenWorkforcePage) the render-timesheet-pdf gate uses.

import { canOpenWorkforcePage, type AssignmentRow, type ProfileRow } from "./timesheetPdfAccess.ts";

export const SCHEDULING_TAB_TOKENS = ["Workforce", "Workforce:scheduling"] as const;
export const TIMESHEETS_PAGE_TAB_TOKENS = ["Workforce", "Workforce:timesheets"] as const;
export const TIMECARD_APPROVAL_TAB_TOKENS = ["Workforce", "Workforce:timecard-approval"] as const;
export const TIMECARD_APPROVAL_EXTRA_ROLES = ["home_director"] as const;

/** Same rule as canAccess(role, ..., "/scheduling"). */
export function canOpenSchedulingPage(profile: ProfileRow | null, assignments: AssignmentRow[] | null): boolean {
  return canOpenWorkforcePage(profile, assignments, SCHEDULING_TAB_TOKENS);
}

/** Same rule as canAccess(role, ..., "/timesheets"). */
export function canOpenTimesheetsButtonPage(profile: ProfileRow | null, assignments: AssignmentRow[] | null): boolean {
  return canOpenWorkforcePage(profile, assignments, TIMESHEETS_PAGE_TAB_TOKENS);
}

/** Same rule as canAccess(role, ..., "/timecard-approval"). */
export function canOpenTimecardApprovalPage(profile: ProfileRow | null, assignments: AssignmentRow[] | null): boolean {
  return canOpenWorkforcePage(profile, assignments, TIMECARD_APPROVAL_TAB_TOKENS, TIMECARD_APPROVAL_EXTRA_ROLES);
}

/**
 * May this signed-in login issue timesheet links? `reissueRejected` is the correction-link mode, which is
 * the only one the Timecard Approval page uses. Fails closed.
 */
export function canIssueTimesheetLinks(
  profile: ProfileRow | null,
  assignments: AssignmentRow[] | null,
  reissueRejected: boolean,
): boolean {
  if (canOpenSchedulingPage(profile, assignments)) return true;
  if (canOpenTimesheetsButtonPage(profile, assignments)) return true;
  return reissueRejected === true && canOpenTimecardApprovalPage(profile, assignments);
}
