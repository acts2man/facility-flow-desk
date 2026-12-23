import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { canMarkLicensingTaskDone, isLicensingDatedTask } from "@/lib/licensingTasks";

const mig = fs.readFileSync(
  path.resolve(__dirname, "../../../supabase/migrations/20261217020500_licensing_deadline_task_mark_done.sql"), "utf8");

const base = { task_type: "licensing_item", status: "pending", assigned_to: "u1" };

describe("licensing deadline tasks can be ticked done", () => {
  it("only deadline / target-date tasks qualify, never the review task", () => {
    expect(isLicensingDatedTask({ ...base, title: "Home 4 - deadline" })).toBe(true);
    expect(isLicensingDatedTask({ ...base, title: "Home 4 - target date" })).toBe(true);
    expect(isLicensingDatedTask({ ...base, title: "Home 4 - review" })).toBe(false);
    expect(isLicensingDatedTask({ task_type: "task", title: "x - deadline" })).toBe(false);
  });
  it("Mark done shows only to the assignee on an open dated task", () => {
    const t = { ...base, title: "A - deadline" };
    expect(canMarkLicensingTaskDone(t, "u1")).toBe(true);
    expect(canMarkLicensingTaskDone(t, "u2")).toBe(false);
    expect(canMarkLicensingTaskDone({ ...t, status: "approved" }, "u1")).toBe(false);
    expect(canMarkLicensingTaskDone({ ...t, title: "A" }, "u1")).toBe(false);
  });
  it("the migration refuses the review task, non-assignees and closed tasks, and stays done", () => {
    expect(mig).toMatch(/deadline_task_id = p_task_id or target_task_id = p_task_id/);
    expect(mig).toMatch(/is distinct from auth\.uid\(\) and not public\.is_licensing_admin\(\)/);
    expect(mig).toMatch(/v_task\.status not in \('pending', 'rework'\)/);
    expect(mig).toMatch(/elsif v_status = 'approved' and v_old_due is not distinct from r\.d/);
    expect(mig).toMatch(/revoke all on function public\.licensing_task_mark_done\(uuid\) from public, anon/);
  });
});
