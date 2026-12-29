// The "Approve placement" task (task_type 'placement_approval', made by the database when a lead is
// submitted for approval; migrations 20261229000500 and 20261229003000). It closes only through a
// decision on the lead (Approve / Deny), never through Mark done. Pure helpers, unit-tested.

export const PLACEMENT_APPROVAL_TASK_TYPE = "placement_approval";
export const PLACEMENT_DECISION_TASK_TYPE = "placement_decision_notice";

export function isPlacementApprovalTask(task) {
  return task?.task_type === PLACEMENT_APPROVAL_TASK_TYPE && task?.source_entity_type === "lead" && !!task?.source_entity_id;
}

/** The comment posted by "Ask a question": marked so the agent reading the thread sees it is a question. */
export function placementQuestionBody(text) {
  const t = String(text ?? "").trim();
  return t ? `Question about this placement: ${t}` : "";
}
