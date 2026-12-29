// The monthly filter check task (task_type 'overseer_filter_change', generate_overseer_filter_tasks). Filters do not always
// need changing, so the overseer closes it with one of two answers instead of a plain "Mark done" (owner request
// 2026-12-29). The answer is written to the task's review_note, the same place the birthday report keeps its closing line.

export const FILTER_TASK_TYPE = "overseer_filter_change";

export const FILTER_OUTCOMES = Object.freeze({
  replaced: "Filters replaced",
  not_needed: "Not needed this month",
});

export const isFilterTask = (task) => task?.task_type === FILTER_TASK_TYPE;

export const filterOutcomeLabel = (outcome) =>
  Object.prototype.hasOwnProperty.call(FILTER_OUTCOMES, outcome) ? FILTER_OUTCOMES[outcome] : null;

// Mark done is called as onSubmit(task) from most places and as onSubmit(event) from a bare onClick. Only a known outcome
// string counts; anything else is "no answer given".
export const filterOutcomeArg = (arg) => (typeof arg === "string" && filterOutcomeLabel(arg) ? arg : null);
