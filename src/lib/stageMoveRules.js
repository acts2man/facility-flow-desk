import { normalizeStatus } from "@/lib/assessmentPipeline";

// Forward moves along the main pipeline must pass through the steps that come
// before them. Moving backward, or into a side lane, is never blocked here.
const RANK = { lead: 0, pre_assessment: 1, full_assessment: 2, facility_tour: 3, decision: 4, placed: 5 };

export function isDone(rows) {
  return (rows || []).some((r) => r && !r.is_soft_deleted && (r.status === "complete" || !!r.completed_at));
}

/** Pure rule: what is missing for a move, given what exists. Returns a message or null. */
export function stageMoveBlock({ fromStage, toStage, preDone, fullDone, approved }) {
  const from = RANK[normalizeStatus(fromStage)];
  const to = RANK[toStage];
  if (to == null || from == null || to <= from) return null;
  if (to >= RANK.full_assessment && !preDone) {
    return "Go back and complete the Pre-Assessment first. A lead cannot move forward without it.";
  }
  if (to >= RANK.decision && !fullDone) {
    return "Go back and complete the Full Assessment first. A lead cannot move to Decision or Placed without it.";
  }
  if (to === RANK.placed && !approved) {
    return "This placement has not been approved yet. Open the lead, move it to Decision, press Submit for approval on the Placement review card, and wait for a Home Director or Executive Director to approve it. Then Placed unlocks.";
  }
  return null;
}

