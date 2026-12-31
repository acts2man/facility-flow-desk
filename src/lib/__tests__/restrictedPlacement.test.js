import { describe, it, expect } from "vitest";
import { placementApprovalMissing, fullAssessmentRestricted, prohibitedRateWarning, PROHIBITED_MIN_RATE } from "@/lib/restrictedPlacement";
import { missingRequiredItems } from "@/lib/assessmentDraft";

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

import { requiredItemsFor, missingRequiredItems } from "../assessmentDraft";

describe("prohibited condition needs a proposed rate and approval", () => {
  const OK = { weight_lbs: "150", fall_history: "no", elopement_risk: "no", ambulatory_status: "walks", oxygen_flow_rate: "N/A" };
  it("adds the rate as a required item only for a prohibited lead", () => {
    expect(requiredItemsFor({ prohibited: true }).some((i) => i.key === "placement_rate_agreed")).toBe(true);
    expect(requiredItemsFor({ prohibited: false }).some((i) => i.key === "placement_rate_agreed")).toBe(false);
  });
  it("a prohibited lead cannot complete without a positive rate", () => {
    const keys = (f) => missingRequiredItems(f, { prohibited: true }).map((i) => i.key);
    expect(keys(OK)).toContain("placement_rate_agreed");
    expect(keys({ ...OK, placement_rate_agreed: "0" })).toContain("placement_rate_agreed");
    expect(keys({ ...OK, placement_rate_agreed: "4500" })).not.toContain("placement_rate_agreed");
    expect(missingRequiredItems(OK, { prohibited: false })).toHaveLength(0);
  });
  it("a prohibited lead needs approval before placement", () => {
    expect(placementApprovalMissing({ screening_result: "prohibited_hold", approval_status: "pending" })).toBe(true);
    expect(placementApprovalMissing({ screening_result: "prohibited_hold", approval_status: "approved" })).toBe(false);
  });
});

import { readFileSync } from "node:fs";
describe("database gate on Placed", () => {
  const sql = readFileSync("supabase/migrations/20261230224500_lead_placed_needs_approval_gate.sql", "utf8");
  it("blocks placed for restricted/prohibited leads without approval, as a trigger on lead", () => {
    expect(sql).toMatch(/set local lock_timeout = '3s'/);
    expect(sql).toMatch(/before update of status on public\.lead/);
    expect(sql).toMatch(/'restricted_flagged', 'prohibited_hold'/);
    expect(sql).toMatch(/approval_status, ''\) <> 'approved'/);
  });
});


describe("meeting 2026-12-30 follow-ups", () => {
  it("warns (never declines) on a prohibited lead priced under 10,000", () => {
    expect(PROHIBITED_MIN_RATE).toBe(10000);
    expect(prohibitedRateWarning({ screening_result: "prohibited_hold" }, 9000)).toMatch(/under \$10,000/);
    expect(prohibitedRateWarning({ screening_result: "prohibited_hold" }, 10000)).toBeNull();
    expect(prohibitedRateWarning({ screening_result: "prohibited_hold" }, "")).toBeNull();
    expect(prohibitedRateWarning({ screening_result: "restricted_flagged" }, 100)).toBeNull();
  });
  it("oxygen in use makes cognitive ability required", () => {
    const base = { weight_lbs: "150", fall_history: "No", elopement_risk: "No", ambulatory_status: "Ambulatory", oxygen_flow_rate: "2 L/min" };
    expect(missingRequiredItems(base, { oxygen: true }).map((i) => i.key)).toEqual(["cognitive_status"]);
    expect(missingRequiredItems({ ...base, cognitive_status: "Independent" }, { oxygen: true })).toEqual([]);
    expect(missingRequiredItems(base, {})).toEqual([]);
  });
});
