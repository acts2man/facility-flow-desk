import { describe, it, expect } from "vitest";
import fs from "node:fs";
import { isPlacementApprovalTask, placementQuestionBody, PLACEMENT_DECISION_TASK_TYPE } from "../placementApprovalTask";
import { canCloseFromAssigneeSeat } from "../taskApprovals";

describe("placement approval task", () => {
  it("recognises the task", () => {
    expect(isPlacementApprovalTask({ task_type: "placement_approval", source_entity_type: "lead", source_entity_id: "x" })).toBe(true);
    expect(isPlacementApprovalTask({ task_type: "task" })).toBe(false);
  });
  it("labels a question", () => {
    expect(placementQuestionBody("  why?  ")).toBe("Question about this placement: why?");
  });
  it("cannot be closed by Mark done", () => {
    expect(canCloseFromAssigneeSeat({ task_type: "placement_approval", status: "pending" })).toBe(false);
  });
  it("the migration sends it to every Home Director and Executive Director and tells the agent", () => {
    const sql = fs.readFileSync("supabase/migrations/20261229003000_placement_approval_task_panel_and_notice.sql", "utf8");
    expect(sql).toMatch(/'home_director'/);
    expect(sql).toMatch(/'executive_director'/);
    expect(sql).toContain(PLACEMENT_DECISION_TASK_TYPE);
    expect(sql).not.toMatch(/Troy/i);
  });
});
