/**
 * The "how does this task close?" hint on a Tasks-page card (PURE — node-testable).
 *
 * Shown after "Due <date>". A task may have no reviewer (the reviewer is
 * optional on an ordinary task): then Mark done closes it, and the hint must say
 * so instead of "needs review to close".
 */

export const HINT_APPROVAL = " · awaiting an executive decision";
export const HINT_ERROR_FOUND = " · awaiting Operations";
export const HINT_VERIFICATION = " · closes when you record the outcome (open the task)";
export const HINT_NO_REVIEWER = " · no reviewer — Mark done closes it";
export const HINT_SELF_REVIEWER = " · you are the reviewer — Mark done closes it";
export const HINT_NEEDS_REVIEW = " · needs review to close";

export function taskCloseHint(task, { approval = false, errorReport = false, verification = false, selfCloses = false } = {}) {
  if (approval) return HINT_APPROVAL;
  if (errorReport) return HINT_ERROR_FOUND;
  if (verification) return HINT_VERIFICATION;
  if (!task?.reviewer_id) return HINT_NO_REVIEWER;
  if (selfCloses) return HINT_SELF_REVIEWER;
  return HINT_NEEDS_REVIEW;
}

/** The "Reviewer:" text in the task detail window, for an ordinary task. */
export function reviewerLine(task, { nameFor, selfCloses = false }) {
  if (!task?.reviewer_id) return "none — Mark done closes it";
  return `${nameFor(task.reviewer_id)}${selfCloses ? " (self — closes on Mark done)" : ""}`;
}
