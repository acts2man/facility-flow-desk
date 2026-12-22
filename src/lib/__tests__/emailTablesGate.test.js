import { describe, it, expect } from "vitest";
import fs from "node:fs";
const sql = fs.readFileSync("supabase/migrations/20261222152500_email_tables_role_gate.sql", "utf8").replace(/--.*$/gm, "");
describe("email tables gate migration", () => {
  it("alters the four open policies to the active-role gate and drops nothing", () => {
    expect((sql.match(/alter policy authenticated_all/g) || []).length).toBe(4);
    expect((sql.match(/can_file_incident_report/g) || []).length).toBe(8);
    expect(sql).not.toMatch(/\bdrop\b/i);
  });
});
