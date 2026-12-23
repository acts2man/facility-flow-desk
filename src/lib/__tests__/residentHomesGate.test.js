import { describe, it, expect } from "vitest";
import fs from "node:fs";
const sql = fs.readFileSync("supabase/migrations/20261222150500_resident_homes_role_gate.sql", "utf8").replace(/--.*$/gm, "");
describe("resident / homes gate migration", () => {
  it("alters thirteen open policies to the active-role gate and drops nothing", () => {
    expect((sql.match(/alter policy/g) || []).length).toBe(13);
    for (const t of ["resident","resident_document","assignment","bed","room","facility","care_home","insurance_policy"]) expect(sql).toMatch(new RegExp("on public\\."+t+" using"));
    expect((sql.match(/can_file_incident_report/g) || []).length).toBe(26);
    expect(sql).not.toMatch(/\bdrop\b/i);
  });
});
