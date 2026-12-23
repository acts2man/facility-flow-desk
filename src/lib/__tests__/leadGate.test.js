import { describe, it, expect } from "vitest";
import fs from "node:fs";
const sql = fs.readFileSync("supabase/migrations/20261222140500_lead_role_gate.sql", "utf8").replace(/--.*$/gm, "");
describe("lead gate migration", () => {
  it("alters the open policy to the active-role gate and drops nothing", () => {
    expect(sql).toMatch(/alter policy authenticated_all on public\.lead\b/);
    expect((sql.match(/can_file_incident_report/g) || []).length).toBe(2);
    expect(sql).not.toMatch(/\bdrop\b/i);
  });
});
