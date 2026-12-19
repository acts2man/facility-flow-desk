import { describe, it, expect } from "vitest";
import { placementSteps } from "@/lib/placementSteps";
import { wrapApprovalChecklist } from "@/lib/leadWrapPacket";
import { stageMoveBlock } from "@/lib/stageMoveRules";

describe("placementSteps", () => {
  it("points at approval when the full assessment is done and nothing is submitted", () => {
    const { steps, next } = placementSteps({ preDone: true, fullDone: true, approvalStatus: null, status: "decision" });
    expect(steps.find((s) => s.state === "current").key).toBe("submit");
    expect(next).toMatch(/Submit for approval/);
  });
  it("pending approval waits on an approver", () => {
    const { steps, next } = placementSteps({ preDone: true, fullDone: true, approvalStatus: "pending", status: "decision" });
    expect(steps.find((s) => s.state === "current").key).toBe("approve");
    expect(next).toMatch(/Home Director or Executive Director/);
  });
  it("approved leaves only Move to Placed", () => {
    const { steps } = placementSteps({ preDone: true, fullDone: true, approvalStatus: "approved", status: "decision" });
    expect(steps.find((s) => s.state === "current").key).toBe("placed");
  });
  it("the Placed block message says where to go", () => {
    expect(stageMoveBlock({ fromStage: "decision", toStage: "placed", preDone: true, fullDone: true, approved: false })).toMatch(/Placement review card/);
  });
});

describe("wrapApprovalChecklist", () => {
  it("lists every blocker in order and marks the SBA done once uploaded", () => {
    const rows = wrapApprovalChecklist({ stage: "wrap_packet", wrap_submitted_at: "x" }, []);
    expect(rows.map((r) => [r.key, r.done])).toEqual([["submitted", true], ["navigator", false], ["approved", false], ["stage", false], ["sba", false]]);
    const done = wrapApprovalChecklist({ stage: "approved", wrap_submitted_at: "x", navigator_known_at: "x", wrap_approved_at: "x" }, [{ document_type: "approved_sba", file_url: "u", created_at: "1" }]);
    expect(done.every((r) => r.done)).toBe(true);
  });
});
