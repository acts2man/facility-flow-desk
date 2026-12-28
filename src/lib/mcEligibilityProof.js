// MasterCare Long-Term: proof that Anthem is active, saved at Verify Anthem eligibility.
// The RSC uploads an Availity screenshot as a lead document of this type. The track cannot
// leave Verify Anthem eligibility until one exists (mc_lt_track_advance checks the same
// thing in the database). Pure helpers; no API calls.

export const ELIGIBILITY_PROOF_DOC_TYPE = "anthem_eligibility_proof";

export const ELIGIBILITY_PROOF_FIRST =
  "Upload the Availity screenshot showing Anthem is active first.";

// What the screenshot must show, the same checks as the weekly insurance check.
export const ELIGIBILITY_PROOF_CHECKS = Object.freeze([
  "Coverage shows as active (green)",
  "The payer is Anthem",
  "Name and date of birth match the lead",
  "The Transaction ID / transaction time line is in the picture",
]);

function byNewest(a, b) {
  return String(b?.uploaded_at || b?.created_at || "").localeCompare(String(a?.uploaded_at || a?.created_at || ""));
}

/** Every proof screenshot on the lead, newest first. */
export function eligibilityProofDocs(documents) {
  return (documents || []).filter((d) => d?.document_type === ELIGIBILITY_PROOF_DOC_TYPE).sort(byNewest);
}

/** True once at least one proof screenshot is on the lead. */
export function hasEligibilityProof(documents) {
  return eligibilityProofDocs(documents).length > 0;
}
