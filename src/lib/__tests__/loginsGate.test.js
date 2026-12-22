import { describe, it, expect } from "vitest";
import fs from "node:fs";
const sql = fs.readFileSync("supabase/migrations/20261222134700_logins_roles_read_gate.sql", "utf8").replace(/--.*$/gm, "");
describe("logins / roles gate migration", () => {
  it("alters both policies, keeps the caller's own row reachable and drops nothing", () => {
    expect(sql).toMatch(/alter policy authenticated_all on public\.user_profile/);
    expect(sql).toMatch(/alter policy authenticated_all on public\.functional_assignment/);
    expect((sql.match(/can_file_incident_report/g) || []).length).toBe(4);
    expect(sql).toMatch(/id = \(select auth\.uid\(\)\)/);
    expect(sql).toMatch(/auth\.jwt\(\) ->> 'email'/);
    expect(sql).not.toMatch(/\bdrop\b/i);
  });
});
