import { describe, it, expect } from "vitest";
import { placementApprovalMissing, fullAssessmentRestricted } from "@/lib/restrictedPlacement";

describe("restricted placement", () => {
  it("needs approval until approved", () => {
    expect(placementApprovalMissing({ screening_result: "restricted_flagged", approval_status: null })).toBe(true);
    expect(placementApprovalMissing({ screening_result: "restricted_flagged", approval_status: "pending" })).toBe(true);
    expect(placementApprovalMissing({ screening_result: "restricted_flagged", approval_status: "approved" })).toBe(false);
    expect(placementApprovalMissing({ screening_result: "pass" })).toBe(false);
  });
  it("bedridden or oxygen restricts", () => {
    expect(fullAssessmentRestricted({ ambulatory_status: "Bedridden", oxygen_flow_rate: "N/A" })).toBe(true);
    expect(fullAssessmentRestricted({ ambulatory_status: "Independent", oxygen_flow_rate: "2 L" })).toBe(true);
    expect(fullAssessmentRestricted({ ambulatory_status: "Independent", oxygen_flow_rate: "N/A" })).toBe(false);
  });
});
