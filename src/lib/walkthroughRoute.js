// Rules for the walkthrough's maintenance choice ("I'll handle it" / "Forward to leadership"). Moved here, verbatim, from overseerWalkthroughLogic.js
// when #1387 was rebased onto main: walkthroughAnswers.js (new in #1387) needs them, and scripts/lint-import-cycles.mjs fails on any import cycle,
// so they cannot stay in the file that re-exports walkthroughAnswers.js. overseerWalkthroughLogic.js re-exports every name below.
// This file imports nothing.

// The maintenance choice (walkthrough_answer.maintenance_route). Neither is preselected. The two values and the sentence
// the database refuses with must match supabase/migrations/20261204012000_walkthrough_maintenance_route.sql.
export const MAINTENANCE_ROUTES = ["self", "refer"];
export const ROUTE_LABELS = { self: "I'll handle it", refer: "Forward to leadership" };
export const ROUTE_PROMPT = "Who handles this repair?";
export const ROUTE_MISSING_MESSAGE = "Choose \"I'll handle it\" or \"Forward to leadership\" before you move on.";

export const showsHint = (status) => status === "needs_attention" || status === "not_met";

/** Is this a maintenance item answered Needs attention or Not met? Then the overseer must pick who handles it. */
export const showsRouteChoice = (item, answer) => item?.category === "maintenance" && showsHint(answer?.status);

/** The picked route, or null when nothing is picked (or the value is not one of the two). Never defaults to either box. */
export const pickedRoute = (answer) => (MAINTENANCE_ROUTES.includes(answer?.maintenance_route) ? answer.maintenance_route : null);

/**
 * The patch to merge when the status button `nextStatus` is pressed. Moving to any status that does not need a pick
 * clears a stale pick, so a draft never holds a choice for an answer that no longer needs one (the database does the same).
 */
export function statusPatch(item, answer, nextStatus) {
  const patch = { status: nextStatus };
  if (!showsRouteChoice(item, { status: nextStatus }) && answer?.maintenance_route != null) patch.maintenance_route = null;
  return patch;
}
