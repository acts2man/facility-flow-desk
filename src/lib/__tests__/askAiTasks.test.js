import { describe, it, expect, vi } from "vitest";
import { isPlainOwnTask, pickTask, buildTaskAddProposal, buildTaskNoteProposal, buildTaskDoneProposal, buildTaskExtensionProposal } from "../../../supabase/functions/_shared/askAiTasks.ts";

const ME = "u1";
const t = (o = {}) => ({ id: "t1", title: "Call the vendor", due_date: "2027-01-05", status: "pending", task_type: null, source: "manual", assigned_to: ME, reviewer_id: null, approval_category: null, approval_amount: null, source_entity_type: null, source_entity_id: null, ...o });

describe("askAiTasks eligibility", () => {
  it("only plain own open tasks", () => {
    expect(isPlainOwnTask(t(), ME)).toBe(true);
    for (const o of [{ task_type: "approval_request" }, { task_type: "recurring_task" }, { task_type: "civil_penalty_payment" }, { approval_category: "payment" }, { approval_amount: 5 }, { source_entity_id: "x" }, { source: "auto" }, { status: "approved" }, { assigned_to: "other" }]) {
      expect(isPlainOwnTask(t(o), ME)).toBe(false);
    }
  });
  it("several matches never guess", () => {
    expect(pickTask([t(), t({ id: "t2" })], ME).status).toBe("many");
    expect(pickTask([t({ task_type: "approval_request" })], ME).status).toBe("none");
  });
});

describe("askAiTasks cards", () => {
  it("add needs title and a future date", () => {
    expect(buildTaskAddProposal({ title: "Call Mark", due_date: "2027-01-05" }, "2026-12-30").proposal.args).toMatchObject({ title: "Call Mark", due_date: "2027-01-05" });
    expect(buildTaskAddProposal({ title: "", due_date: "2027-01-05" }, "2026-12-30").error).toMatch(/what the task/);
    expect(buildTaskAddProposal({ title: "x", due_date: "2026-01-05" }, "2026-12-30").error).toMatch(/past/);
  });
  it("note needs text", () => {
    expect(buildTaskNoteProposal(t(), " ").error).toMatch(/note text/);
    expect(buildTaskNoteProposal(t(), "Left a voicemail").proposal.action).toBe("task_add_note");
  });
  it("done is refused when another person reviews it", () => {
    expect(buildTaskDoneProposal(t({ reviewer_id: "boss" }), ME).error).toMatch(/reviewer/);
    expect(buildTaskDoneProposal(t(), ME).proposal.action).toBe("task_mark_done");
    expect(buildTaskDoneProposal(t({ reviewer_id: ME }), ME).proposal).toBeTruthy();
  });
  it("extension: overseers only, later date, reason 20+", () => {
    const ok = { new_due_date: "2027-01-08", reason: "The home needs three more days to finish this." };
    expect(buildTaskExtensionProposal(t(), ok, false).error).toMatch(/Overseers/);
    expect(buildTaskExtensionProposal(t(), { ...ok, new_due_date: "2027-01-01" }, true).error).toMatch(/later/);
    expect(buildTaskExtensionProposal(t(), { ...ok, reason: "short" }, true).error).toMatch(/20/);
    expect(buildTaskExtensionProposal(t(), ok, true).proposal.args).toMatchObject({ task_id: "t1", new_due_date: "2027-01-08" });
  });
});

const calls = { upd: [], ev: [], created: [], comments: [], ext: [] };
let row = null;
vi.mock("@/api/base44Client", () => ({ base44: { entities: { Task: {
  filter: async () => (row ? [row] : []), update: async (id, p) => { calls.upd.push([id, p]); },
  create: async (p) => { calls.created.push(p); return { id: "new", ...p }; },
} } } }));
vi.mock("@/lib/supabaseClient", () => ({ supabase: { auth: { getUser: async () => ({ data: { user: { id: "u1", email: "a@b.c" } } }) } } }));
vi.mock("@/lib/taskAlerts", () => ({
  createTaskAlert: async () => null, resolveTaskAlerts: async () => null, TASK_ALERT_TYPES: { ASSIGNED: "task_assigned" },
  writeTaskEvent: async (_b, e) => { calls.ev.push(e.event); },
}));
vi.mock("@/lib/taskComments", () => ({ postTaskComment: async (_b, a) => { calls.comments.push(a.body); return { id: "c1" }; } }));
vi.mock("@/lib/taskSnooze", () => ({ CLEAR_SNOOZE: { snoozed_until: null } }));
vi.mock("@/lib/taskExtensionsApi", () => ({ submitExtensionRequest: async (a) => { calls.ext.push(a); return { ok: true }; } }));

describe("askAiTaskRun", () => {
  it("adds a task for me with no reviewer", async () => {
    const { runTaskAdd } = await import("@/lib/askAiTaskRun");
    await runTaskAdd({ title: "Call Mark", due_date: "2027-01-05", acceptance_criteria: "" });
    expect(calls.created[0]).toMatchObject({ assigned_to: "u1", assigned_by: "u1", reviewer_id: null, status: "pending", source: "manual" });
  });
  it("marks done like the page does, refuses what is not plain", async () => {
    const { runTaskDone } = await import("@/lib/askAiTaskRun");
    row = t();
    await runTaskDone({ task_id: "t1" });
    expect(calls.upd[0][1]).toMatchObject({ status: "approved" });
    expect(calls.ev.slice(-2)).toEqual(["submitted", "approved"]);
    row = t({ task_type: "approval_request" });
    await expect(runTaskDone({ task_id: "t1" })).rejects.toThrow(/no longer/);
    row = t({ reviewer_id: "boss" });
    await expect(runTaskDone({ task_id: "t1" })).rejects.toThrow(/no longer|reviewer/);
  });
  it("notes and extensions go through the existing functions", async () => {
    const { runTaskNote, runTaskExtension } = await import("@/lib/askAiTaskRun");
    row = t();
    await runTaskNote({ task_id: "t1", body: "hello" });
    expect(calls.comments).toEqual(["hello"]);
    await runTaskExtension({ task_id: "t1", new_due_date: "2027-01-08", reason: "x".repeat(25) });
    expect(calls.ext[0]).toMatchObject({ taskId: "t1", newDueDate: "2027-01-08" });
  });
});
