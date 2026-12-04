import { describe, it, expect } from "vitest";
import { isCreatedByMe, isOwnTask, canSeeTask } from "../taskVisibility";

const me = "u-me";
describe("isCreatedByMe", () => {
  it("includes a task I created and assigned to someone else", () => {
    const t = { assigned_by: me, assigned_to: "u-other", task_type: "general" };
    expect(isCreatedByMe(t, me)).toBe(true);
    expect(isOwnTask(t, me)).toBe(false); // existing own-work lists unchanged
    expect(canSeeTask(t, me)).toBe(true);
  });
  it("excludes a task assigned to me but created by someone else", () => {
    expect(isCreatedByMe({ assigned_by: "u-x", assigned_to: me }, me)).toBe(false);
  });
  it("excludes an unrelated task", () => {
    expect(isCreatedByMe({ assigned_by: "u-x", assigned_to: "u-y" }, me)).toBe(false);
  });
  it("does not count tasks created by someone I cover", () => {
    expect(isCreatedByMe({ assigned_by: "u-covered", assigned_to: "u-y" }, me)).toBe(false);
  });
  it("never lists shared/system task types", () => {
    for (const task_type of ["legal_case", "permit_item", "licensing_item", "recurring_task"]) {
      expect(isCreatedByMe({ assigned_by: me, task_type }, me)).toBe(false);
    }
  });
  it("handles missing input", () => {
    expect(isCreatedByMe(null, me)).toBe(false);
    expect(isCreatedByMe({ assigned_by: me }, null)).toBe(false);
  });
});
