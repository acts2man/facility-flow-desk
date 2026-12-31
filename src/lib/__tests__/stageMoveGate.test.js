import { describe, it, expect } from "vitest";
import { stageMoveBlock, isDone, isPreAssessmentDone } from "../stageMoveRules";

const base = { preDone: true, fullDone: true, approved: true };

describe("stageMoveBlock", () => {
  it("blocks skipping the Pre-Assessment", () => {
    expect(stageMoveBlock({ ...base, fromStage: "lead", toStage: "full_assessment", preDone: false })).toMatch(/Pre-Assessment/);
  });
  it("blocks Decision without a Full Assessment", () => {
    expect(stageMoveBlock({ ...base, fromStage: "full_assessment", toStage: "decision", fullDone: false })).toMatch(/Full Assessment/);
  });
  it("blocks Placed without approval", () => {
    expect(stageMoveBlock({ ...base, fromStage: "decision", toStage: "placed", approved: false })).toMatch(/approved/);
  });
  it("allows Placed when everything is done", () => {
    expect(stageMoveBlock({ ...base, fromStage: "decision", toStage: "placed" })).toBeNull();
  });
  it("never blocks a move backward", () => {
    expect(stageMoveBlock({ fromStage: "decision", toStage: "lead", preDone: false, fullDone: false, approved: false })).toBeNull();
  });
  it("treats a legacy status as its current column", () => {
    expect(stageMoveBlock({ ...base, fromStage: "decision_pending", toStage: "placed", approved: false })).toMatch(/approved/);
  });
});
describe("stageMoveBlock: MasterCare Long-Term (SBA and Wrap approval before Placed)", () => {
  const to = { ...base, fromStage: "decision", toStage: "placed" };
  it("blocks Placed until the Wrap is approved", () => {
    expect(stageMoveBlock({ ...to, mcLt: { wrapApproved: false, sbaUploaded: true } })).toMatch(/Wrap approved/);
  });
  it("blocks Placed until the approved SBA is uploaded", () => {
    expect(stageMoveBlock({ ...to, mcLt: { wrapApproved: true, sbaUploaded: false } })).toMatch(/approved SBA/);
  });
  it("allows Placed with both", () => {
    expect(stageMoveBlock({ ...to, mcLt: { wrapApproved: true, sbaUploaded: true } })).toBeNull();
  });
  it("leaves every other payer alone", () => {
    expect(stageMoveBlock({ ...to, mcLt: null })).toBeNull();
  });
  it("approval is still checked first", () => {
    expect(stageMoveBlock({ ...to, approved: false, mcLt: { wrapApproved: false, sbaUploaded: false } })).toMatch(/not been approved/);
  });
});

describe("isDone", () => {
  it("needs a complete, non-deleted record", () => {
    expect(isDone([])).toBe(false);
    expect(isDone([{ status: "draft" }])).toBe(false);
    expect(isDone([{ status: "complete" }])).toBe(true);
    expect(isDone([{ status: "complete", is_soft_deleted: true }])).toBe(false);
  });
});

describe("isPreAssessmentDone", () => {
  it("counts a finished PreScreen on the lead with no pre_assessment row", () => {
    expect(isPreAssessmentDone({ pre_assessment_completed_at: "2026-12-18T10:00:00Z" }, [])).toBe(true);
  });
  it("still counts an older completed pre_assessment row", () => {
    expect(isPreAssessmentDone({}, [{ status: "complete" }])).toBe(true);
  });
  it("is false when neither exists", () => {
    expect(isPreAssessmentDone({ pre_assessment_completed_at: null }, [])).toBe(false);
    expect(isPreAssessmentDone(null, [])).toBe(false);
  });
  it("lets a lead with a finished PreScreen and Full Assessment reach Decision", () => {
    const preDone = isPreAssessmentDone({ pre_assessment_completed_at: "2026-12-18T10:00:00Z" }, []);
    expect(stageMoveBlock({ fromStage: "full_assessment", toStage: "decision", preDone, fullDone: true, approved: false })).toBeNull();
  });
});
