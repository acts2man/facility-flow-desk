import { describe, it, expect } from "vitest";
import { buildInPersonPayload } from "@/lib/assessmentLeadFacts";

// in_person_assessment_diet_in_rate_check allows only 'yes', 'no' or NULL; an unanswered "" made Complete assessment fail.
describe("blank diet answers on the Full Assessment save", () => {
  it("are sent as null", () => {
    const p = buildInPersonPayload({ diet_in_rate: "", diet_reason: "", food_texture: "", diet_type: "" });
    expect(p.diet_in_rate).toBeNull(); expect(p.diet_reason).toBeNull(); expect(p.food_texture).toBeNull();
  });
  it("keep real answers", () => {
    expect(buildInPersonPayload({ diet_in_rate: "no" }).diet_in_rate).toBe("no");
  });
});
