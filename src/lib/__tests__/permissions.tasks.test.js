import { describe, it, expect } from "vitest";
import {
  canEditTask, canCancelTask, canDeleteTask, canEscalateTask, canReopenTask,
} from "@/lib/permissions";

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
    expect(canEditTask(task, asUser(BYSTANDER), "home_admin")).toBe(false);
    expect(canEditTask(task, asUser(BYSTANDER), "home_overseer")).toBe(false);
    expect(canEditTask(task, asUser(BYSTANDER), "caregiver")).toBe(false);
    expect(canEditTask(task, asUser(BYSTANDER), "accounting_manager")).toBe(false);
    expect(canEditTask(task, asUser(BYSTANDER), null)).toBe(false);
  });

  it("INCLUDES home_director on any ordinary task (owner decision 2026-12-30), but never delete / reassign", () => {
    expect(canEditTask(task, asUser(BYSTANDER), "home_director")).toBe(true);
    expect(canCancelTask(task, asUser(BYSTANDER), "home_director")).toBe(true);
    expect(canDeleteTask("home_director")).toBe(false);
  });

  it("home_director may reopen an ordinary task but not a money approval; delete stays executive-only", () => {
    expect(canReopenTask(task, "home_director")).toBe(true);
    expect(canReopenTask({ ...task, task_type: "approval_request" }, "home_director")).toBe(false);
    expect(canReopenTask(task, "executive_director")).toBe(true);
    expect(canReopenTask(task, "home_admin")).toBe(false);
  });

  it("EXCLUDES home_director on a money approval request", () => {
    const approval = { ...task, task_type: "approval_request" };
    expect(canEditTask(approval, asUser(BYSTANDER), "home_director")).toBe(false);
    expect(canEditTask(approval, asUser(BYSTANDER), "executive_director")).toBe(true);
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

// Manual escalation carries the SAME standing as edit/cancel: escalating only
// raises visibility (it sets escalated_at/escalated_to and mails the target),
// so it needs no tier of its own — but it must stay off the assignee, who
// otherwise escalates their own late work to their own reviewer.
describe("canEscalateTask — manually escalate a task", () => {
  it("INCLUDES the creator (assigned_by)", () => {
    expect(canEscalateTask(task, asUser(CREATOR), "home_admin")).toBe(true);
  });

  it("INCLUDES the reviewer (reviewer_id)", () => {
    expect(canEscalateTask(task, asUser(REVIEWER), "caregiver")).toBe(true);
  });

  it("INCLUDES the executive_director / app_manager tier", () => {
    expect(canEscalateTask(task, asUser(BYSTANDER), "executive_director")).toBe(true);
    expect(canEscalateTask(task, asUser(BYSTANDER), "app_manager")).toBe(true);
  });

  it("EXCLUDES the assignee", () => {
    expect(canEscalateTask(task, asUser(ASSIGNEE), "home_admin")).toBe(false);
  });

  it("EXCLUDES an unrelated user on an ordinary role", () => {
    expect(canEscalateTask(task, asUser(BYSTANDER), "home_director")).toBe(false);
  });

  it("EXCLUDES a missing task or a missing user", () => {
    expect(canEscalateTask(null, asUser(CREATOR), "home_admin")).toBe(false);
    expect(canEscalateTask(task, null, "home_admin")).toBe(false);
  });

  it("tracks canEditTask exactly — the two must never drift apart", () => {
    for (const id of [CREATOR, REVIEWER, ASSIGNEE, BYSTANDER]) {
      for (const role of ["home_admin", "executive_director", "app_manager", "caregiver", null]) {
        expect(canEscalateTask(task, asUser(id), role)).toBe(
          canEditTask(task, asUser(id), role),
        );
      }
    }
  });
});
