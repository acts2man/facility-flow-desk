import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";

const sql = readFileSync("supabase/migrations/20270103231700_placement_task_assigned_alerts.sql", "utf8");
describe("placement tasks get a task_assigned alert (so they are emailed)", () => {
  it("covers both placement task types, only for active assignees, and never blocks the task", () => {
    expect(sql).toMatch(/placement_approval/);
    expect(sql).toMatch(/placement_decision_notice/);
    expect(sql).toMatch(/up\.is_active/);
    expect(sql).toMatch(/exception when others/);
    expect(sql.startsWith("set local lock_timeout = '3s';")).toBe(true);
  });
});
