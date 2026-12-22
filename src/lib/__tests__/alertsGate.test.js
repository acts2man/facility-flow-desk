import { describe, it, expect } from "vitest";
import fs from "node:fs";
const sql = fs.readFileSync("supabase/migrations/20261222131500_alerts_activity_reassign_role_gate.sql", "utf8").replace(/--.*$/gm, "");
describe("alerts / activity log / reassignment gate migration", () => {
  it("alters the three open policies to the active-role gate and drops nothing", () => {
    expect(sql).toMatch(/alter policy authenticated_all on public\.system_alert/);
    expect(sql).toMatch(/alter policy activity_log_all on public\.activity_log/);
    expect(sql).toMatch(/alter policy task_reassignment_request_authenticated_all on public\.task_reassignment_request/);
    expect((sql.match(/can_file_incident_report/g) || []).length).toBe(6);
    expect(sql).not.toMatch(/\bdrop\b/i);
  });
});
