// Restricted conditions (bedridden, oxygen, Title 22 "restricted" items) must be approved by a Home Director or
// Executive Director before the lead can be placed (owner rule 2026-12-29). Pure helpers.

export const RESTRICTED_LABEL = "Restricted condition: needs approval";
export const RESTRICTED_EXPLANATION =
  "A condition on this lead (such as oxygen or bedridden) needs a Home Director or Executive Director to approve the placement. You can keep filling in the assessments, but the lead cannot be placed until it is approved.";

/** True when the lead is flagged restricted and has not been approved yet. */
export function placementApprovalMissing(lead) {
  const r = lead?.screening_result;
  return (r === "restricted_flagged" || r === "prohibited_hold") && lead?.approval_status !== "approved";
}

export const PLACEMENT_APPROVAL_REQUIRED_MESSAGE =
  "This lead has a restricted or prohibited condition (such as oxygen, bedridden or a Title 22 prohibited item), so a Home Director or Executive Director must approve the placement first. Move it to Decision, press Submit for approval, and wait for the approval.";

/** Does the finished Full Assessment contain a restricted condition (bedridden or oxygen in use)? */
export function fullAssessmentRestricted(form) {
  const bedridden = form?.ambulatory_status === "Bedridden";
  const o = String(form?.oxygen_flow_rate ?? "").trim();
  return bedridden || (!!o && o.toUpperCase() !== "N/A");
}

export const PROHIBITED_LABEL = "Prohibited condition: rate and approval needed";
export const PROHIBITED_EXPLANATION =
  "A prohibited condition is checked. Enter a proposed monthly rate in the Full Assessment; the Home Director approves the rate together with the condition. A state exception may also be needed: note it in a Working Update.";

// Meeting 2026-12-30: a prohibited condition priced under $10,000 a month is a WARNING to the approver, not an
// automatic decline (the "auto-decline" was said once and not repeated back; still an open question).
export const PROHIBITED_MIN_RATE = 10000;
export function prohibitedRateWarning(lead, rate) {
  if (lead?.screening_result !== "prohibited_hold") return null;
  const n = Number(rate);
  if (!Number.isFinite(n) || n <= 0 || n >= PROHIBITED_MIN_RATE) return null;
  return `The proposed rate is under $${PROHIBITED_MIN_RATE.toLocaleString("en-US")} a month, which is usually too low for a prohibited condition. Nothing is declined automatically; the decision is yours.`;
}
