// Recurring tasks Part 1 (Tasks page): optional reviewer, the card hint, no
// Delete on recurring copies, and Reassign moving a recurring copy BEFORE the
// request is marked "reassigned". See docs/RECURRING_TASKS.md.
import { describe, it, expect, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { isRecurringTask, RECURRING_TASK_TYPE, RECURRING_DELETE_REFUSED } from "@/lib/recurringTasks";
import {
  taskCloseHint,
  reviewerLine,
  HINT_NO_REVIEWER,
  HINT_SELF_REVIEWER,
  HINT_NEEDS_REVIEW,
  HINT_APPROVAL,
  HINT_ERROR_FOUND,
  HINT_VERIFICATION,
} from "@/lib/taskCloseHint";
import { reassignRecurringCopy } from "@/lib/taskReassignment";
import { selfClosesOnSubmit } from "@/lib/taskApprovals";

const src = fs.readFileSync(path.resolve(__dirname, "../../pages/Tasks.jsx"), "utf8");

describe("isRecurringTask", () => {
  it("is true only for task_type 'recurring_task'", () => {
    expect(RECURRING_TASK_TYPE).toBe("recurring_task");
    expect(isRecurringTask({ task_type: "recurring_task" })).toBe(true);
    for (const t of ["task", "approval_request", "error_found", "legal_case", "permit_item", "birthday_report", undefined]) {
      expect(isRecurringTask({ task_type: t })).toBe(false);
    }
    expect(isRecurringTask(null)).toBe(false);
  });
});

describe("card hint", () => {
  const a = { assigned_to: "u1" };
  it("no reviewer: Mark done closes it", () => {
    expect(taskCloseHint({ ...a, reviewer_id: null })).toBe(HINT_NO_REVIEWER);
    expect(HINT_NO_REVIEWER).toBe(" · no reviewer — Mark done closes it");
  });
  it("reviewer is the assignee: unchanged text", () => {
    const t = { ...a, reviewer_id: "u1" };
    expect(taskCloseHint(t, { selfCloses: selfClosesOnSubmit(t) })).toBe(HINT_SELF_REVIEWER);
    expect(HINT_SELF_REVIEWER).toBe(" · you are the reviewer — Mark done closes it");
  });
  it("someone else reviews: unchanged text", () => {
    const t = { ...a, reviewer_id: "u2" };
    expect(taskCloseHint(t, { selfCloses: selfClosesOnSubmit(t) })).toBe(HINT_NEEDS_REVIEW);
    expect(HINT_NEEDS_REVIEW).toBe(" · needs review to close");
  });
  it("approval / Error Found / verification hints win, unchanged", () => {
    expect(taskCloseHint({ reviewer_id: null }, { approval: true })).toBe(" · awaiting an executive decision");
    expect(taskCloseHint({ reviewer_id: null }, { errorReport: true })).toBe(" · awaiting Operations");
    expect(taskCloseHint({ reviewer_id: "u2" }, { verification: true })).toBe(" · closes when you record the outcome (open the task)");
    expect([HINT_APPROVAL, HINT_ERROR_FOUND, HINT_VERIFICATION].every(Boolean)).toBe(true);
  });
  it("the card uses taskCloseHint (no hard-coded 'needs review to close' left)", () => {
    expect(src).toMatch(/taskCloseHint\(task, \{ approval, errorReport, verification, selfCloses \}\)/);
    expect(src).not.toMatch(/" · needs review to close"/);
  });
});

describe("detail window reviewer line", () => {
  const nameFor = (id) => ({ u1: "Ann", u2: "Bob" })[id];
  it("none, self, other", () => {
    expect(reviewerLine({ reviewer_id: null }, { nameFor })).toBe("none — Mark done closes it");
    expect(reviewerLine({ reviewer_id: "u1" }, { nameFor, selfCloses: true })).toBe("Ann (self — closes on Mark done)");
    expect(reviewerLine({ reviewer_id: "u2" }, { nameFor })).toBe("Bob");
  });
});

describe("New / Edit task form: reviewer is optional", () => {
  it("an ordinary task needs an assignee, not a reviewer", () => {
    expect(src).toMatch(/if \(form\.task_type === TASK_TYPE_ERROR_FOUND\) return true;\n  return !!form\.assigned_to;\n\};/);
    expect(src).not.toMatch(/return !!\(form\.assigned_to && form\.reviewer_id\);/);
  });
  it("approval and Error Found rules are unchanged", () => {
    expect(src).toMatch(/if \(form\.task_type === TASK_TYPE_APPROVAL\) \{\n\s+return approvalFormValid\(form\) && !dayPayFormError\(/);
    expect(src).toMatch(/reviewer_id: isApproval \|\| isError \? null : form\.reviewer_id \|\| null,/);
  });
  it("the field is labelled optional, offers 'No reviewer', and the red 'Required' line is gone", () => {
    expect(src).toMatch(/<Label>Reviewer \(optional\)<\/Label>/);
    expect(src).toMatch(/<SelectItem value=\{NO_REVIEWER\}>No reviewer: Mark done closes it<\/SelectItem>/);
    expect(src).toMatch(/onValueChange=\{\(v\) => set\("reviewer_id", v === NO_REVIEWER \? "" : v\)\}/);
    expect(src).not.toMatch(/a task can't close on the assignee's word alone/);
  });
  it("Mark done with no reviewer still closes the task as approved", () => {
    expect(src).toMatch(/\/\/ No reviewer → assignee self-closes \(submit \+ approve in one step\)\.\n\s+await base44\.entities\.Task\.update\(task\.id, \{\n\s+status: "approved",/);
  });
});

describe("Delete is never offered on a recurring copy", () => {
  it("the detail window gate excludes recurring copies (and still excludes lawsuits)", () => {
    // The overseer rule (overseerTaskDelete.test.js) is OR-ed in after the executive check; both sit behind the legal / recurring exclusions.
    expect(src).toMatch(/const mayDelete =\s*!legal &&\s*!isRecurringTask\(task\) &&\s*\(canDeleteTask\(functionalRole\) \|\|\s*canOverseerDeleteTask\(/);
  });
  it("the delete action refuses a recurring copy before touching its alerts", () => {
    expect(src).toMatch(/mutationFn: async \(task\) => \{\n(?:\s*\/\/.*\n)*\s*if \(isRecurringTask\(task\)\) throw new Error\(RECURRING_DELETE_REFUSED\);\n\s*await resolveTaskAlerts\(base44, task\.id, \{ resolvedBy: user\?\.email \}\);\n\s*await base44\.entities\.Task\.delete\(task\.id\);/);
    expect(RECURRING_DELETE_REFUSED).toBe("A recurring task can't be deleted; cancel it instead.");
  });
});

describe("reassignRecurringCopy: move the task first", () => {
  const steps = () => {
    const log = [];
    return {
      log,
      moveTask: vi.fn(async () => { log.push("move"); }),
      claim: vi.fn(async () => { log.push("claim"); return { claimed: true }; }),
      revertTask: vi.fn(async () => { log.push("revert"); }),
    };
  };

  it("(a) move ok, claim ok → moved, then request reassigned", async () => {
    const s = steps();
    const r = await reassignRecurringCopy({ hasRequest: true, ...s });
    expect(r).toEqual({ claimed: true });
    expect(s.log).toEqual(["move", "claim"]);
    expect(s.revertTask).not.toHaveBeenCalled();
  });

  it("(b) move refused → claim never runs, request stays pending", async () => {
    const s = steps();
    s.moveTask.mockImplementation(async () => { s.log.push("move"); throw new Error("duplicate key value violates unique constraint \"task_recurring_task_unique\""); });
    await expect(reassignRecurringCopy({ hasRequest: true, ...s })).rejects.toThrow(/task_recurring_task_unique/);
    expect(s.log).toEqual(["move"]);
    expect(s.claim).not.toHaveBeenCalled();
    expect(s.revertTask).not.toHaveBeenCalled();
  });

  it("(c) move ok, claim lost → task put back, not claimed", async () => {
    const s = steps();
    s.claim.mockImplementation(async () => { s.log.push("claim"); return { claimed: false }; });
    const r = await reassignRecurringCopy({ hasRequest: true, ...s });
    expect(r).toEqual({ claimed: false });
    expect(s.log).toEqual(["move", "claim", "revert"]);
  });

  it("no pending request → only the move runs", async () => {
    const s = steps();
    const r = await reassignRecurringCopy({ hasRequest: false, ...s });
    expect(r).toEqual({ claimed: true });
    expect(s.log).toEqual(["move"]);
  });

  it("(d) Reassign uses it ONLY for recurring copies; every other task keeps claim-then-move", () => {
    const i = src.indexOf("const reassignMutation = useMutation({");
    const body = src.slice(i, src.indexOf("onSuccess:", i));
    const rec = body.indexOf("if (isRecurringTask(task)) {");
    const other = body.indexOf("} else {", rec);
    expect(rec).toBeGreaterThan(0);
    expect(body.slice(rec, other)).toMatch(/reassignRecurringCopy\(\{/);
    const elseBranch = body.slice(other, body.indexOf("await writeTaskEvent", other));
    expect(elseBranch.indexOf("await claimPending()")).toBeGreaterThan(0);
    expect(elseBranch.indexOf("await claimPending()")).toBeLessThan(elseBranch.indexOf("await moveTask()"));
  });
});
