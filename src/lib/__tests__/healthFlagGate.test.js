import { describe, it, expect } from "vitest";
import fs from "node:fs";
const sql = fs.readFileSync("supabase/migrations/20261222070000_health_flag_active_role_gate.sql", "utf8");
describe("health flag gate migration", () => {
  it("alters both policies to the active-role gate and drops nothing", () => {
    expect(sql).toMatch(/alter policy authenticated_all on public\.health_flag/);
    expect(sql).toMatch(/alter policy authenticated_all on public\.resident_health_flag/);
    expect((sql.replace(/--.*$/gm, "").match(/can_file_incident_report/g) || []).length).toBe(4);
    expect(sql.replace(/--.*$/gm, "")).not.toMatch(/\bdrop\b/i);
  });
});
