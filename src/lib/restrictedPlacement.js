// Restricted conditions (bedridden, oxygen, Title 22 "restricted" items) must be approved by a Home Director or
// Executive Director before the lead can be placed (owner rule 2026-12-29). Pure helpers.

export const RESTRICTED_LABEL = "Restricted condition: needs approval";
export const RESTRICTED_EXPLANATION =
  "A condition on this lead (such as oxygen or bedridden) needs a Home Director or Executive Director to approve the placement. You can keep filling in the assessments, but the lead cannot be placed until it is approved.";

/** True when the lead is flagged restricted and has not been approved yet. */
export function placementApprovalMissing(lead) {
  return lead?.screening_result === "restricted_flagged" && lead?.approval_status !== "approved";
}

export const PLACEMENT_APPROVAL_REQUIRED_MESSAGE =
  "This lead has a restricted condition (such as oxygen or bedridden), so a Home Director or Executive Director must approve the placement first. Move it to Decision, press Submit for approval, and wait for the approval.";

/** Does the finished Full Assessment contain a restricted condition (bedridden or oxygen in use)? */
export function fullAssessmentRestricted(form) {
  const bedridden = form?.ambulatory_status === "Bedridden";
  const o = String(form?.oxygen_flow_rate ?? "").trim();
  return bedridden || (!!o && o.toUpperCase() !== "N/A");
}
