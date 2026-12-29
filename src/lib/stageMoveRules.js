import { normalizeStatus } from "@/lib/assessmentPipeline";

// Forward moves along the main pipeline must pass through the steps that come
// before them. Moving backward, or into a side lane, is never blocked here.
const RANK = { lead: 0, pre_assessment: 1, full_assessment: 2, facility_tour: 3, decision: 4, placed: 5 };

export function isDone(rows) {
  return (rows || []).some((r) => r && !r.is_soft_deleted && (r.status === "complete" || !!r.completed_at));
}

/**
 * The Pre-Assessment counts as done when the lead's Pre-Assessment (PreScreen) was finished, which stamps
 * lead.pre_assessment_completed_at, OR an older pre_assessment form row is complete. The PreScreen never writes a
 * pre_assessment row (one row exists on live, from 2026-06), so reading only the table blocked every lead.
 */
export function isPreAssessmentDone(lead, rows) {
  return !!lead?.pre_assessment_completed_at || isDone(rows);
}

/** Pure rule: what is missing for a move, given what exists. Returns a message or null. */
// mcLt (only for a MasterCare Long-Term lead): { wrapApproved, sbaUploaded }. Owner rule 2026-12-28: "we get the SBA
// and approval before we place them", so such a lead cannot reach Placed until MasterCare approved the Wrap and the
// approved SBA is on the lead.
export function stageMoveBlock({ fromStage, toStage, preDone, fullDone, approved, mcLt = null }) {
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
  if (to === RANK.placed && mcLt && !mcLt.wrapApproved) {
    return "MasterCare has not approved the Wrap packet yet. On the MasterCare card, press 'Wrap approved' once MasterCare approves, then upload the approved SBA. Then Placed unlocks.";
  }
  if (to === RANK.placed && mcLt && !mcLt.sbaUploaded) {
    return "Upload the approved SBA on the MasterCare card first. Then Placed unlocks.";
  }
  return null;
}

