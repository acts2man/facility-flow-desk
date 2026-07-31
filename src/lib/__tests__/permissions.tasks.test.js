import { describe, it, expect } from "vitest";
import { canEditTask, canCancelTask, canDeleteTask } from "@/lib/permissions";

// Who may edit / cancel / delete an assigned task (Tasks module).
//
// Edit + cancel: the task's creator (assigned_by), its reviewer (reviewer_id), or
// the executive_director / app_manager tier. Deliberately NOT the assignee — a
// person cannot rewrite the definition of the work handed to them or push out
// their own due date.
//
// Delete is strictly narrower: executive_director / app_manager only, because it
// cascades away the task's whole comment + event history.

const CREATOR = "u_creator";
const REVIEWER = "u_reviewer";
const ASSIGNEE = "u_assignee";
const BYSTANDER = "u_bystander";

const task = {
  id: "t1",
  assigned_by: CREATOR,
  reviewer_id: REVIEWER,
  assigned_to: ASSIGNEE,
  status: "pending",
};

const asUser = (id) => ({ id });

describe("canEditTask — edit an assigned task", () => {
  it("INCLUDES the creator (assigned_by)", () => {
    expect(canEditTask(task, asUser(CREATOR), "home_admin")).toBe(true);
  });

  it("INCLUDES the reviewer (reviewer_id)", () => {
    expect(canEditTask(task, asUser(REVIEWER), "caregiver")).toBe(true);
  });

  it("INCLUDES executive_director with no relationship to the task", () => {
    expect(canEditTask(task, asUser(BYSTANDER), "executive_director")).toBe(true);
  });

  it("INCLUDES app_manager (the Owner, always granted)", () => {
    expect(canEditTask(task, asUser(BYSTANDER), "app_manager")).toBe(true);
  });

  it("EXCLUDES the assignee — they cannot rewrite their own task", () => {
    expect(canEditTask(task, asUser(ASSIGNEE), "home_admin")).toBe(false);
  });

  it("EXCLUDES an unrelated user, whatever their ordinary role", () => {
    expect(canEditTask(task, asUser(BYSTANDER), "home_director")).toBe(false);
    expect(canEditTask(task, asUser(BYSTANDER), "accounting_manager")).toBe(false);
    expect(canEditTask(task, asUser(BYSTANDER), null)).toBe(false);
  });

  it("is case/whitespace tolerant on the role string", () => {
    expect(canEditTask(task, asUser(BYSTANDER), " Executive_Director ")).toBe(true);
  });

  it("returns false with no task or no signed-in user", () => {
    expect(canEditTask(null, asUser(CREATOR), "executive_director")).toBe(false);
    expect(canEditTask(task, null, "executive_director")).toBe(false);
    expect(canEditTask(task, {}, "executive_director")).toBe(false);
  });

  it("does not grant standing on a task with no creator/reviewer recorded", () => {
    const orphan = { id: "t2", assigned_to: ASSIGNEE };
    expect(canEditTask(orphan, asUser(BYSTANDER), "home_admin")).toBe(false);
    expect(canEditTask(orphan, asUser(BYSTANDER), "executive_director")).toBe(true);
  });
});

describe("canCancelTask — soft close", () => {
  it("carries exactly the same standing as edit", () => {
    for (const [user, role] of [
      [asUser(CREATOR), "home_admin"],
      [asUser(REVIEWER), "caregiver"],
      [asUser(BYSTANDER), "executive_director"],
      [asUser(ASSIGNEE), "home_admin"],
      [asUser(BYSTANDER), "home_director"],
    ]) {
      expect(canCancelTask(task, user, role)).toBe(canEditTask(task, user, role));
    }
  });
});

describe("canDeleteTask — hard delete (cascades the whole thread)", () => {
  it("INCLUDES executive_director and app_manager only", () => {
    expect(canDeleteTask("executive_director")).toBe(true);
    expect(canDeleteTask("app_manager")).toBe(true);
  });

  it("EXCLUDES every other role, including the creator's and reviewer's tiers", () => {
    for (const role of [
      "office_manager",
      "compliance_manager",
      "home_director",
      "home_admin",
      "accounting_manager",
      "resident_services_coordinator",
      "placement_agent",
      "caregiver",
      "it_department",
      null,
      undefined,
      "",
    ]) {
      expect(canDeleteTask(role)).toBe(false);
    }
  });
});
