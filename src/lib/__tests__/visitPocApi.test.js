import { describe, it, expect } from "vitest";
import fs from "node:fs";

describe("visit POC training", () => {
  const sql = fs.readFileSync("supabase/migrations/20261230143500_visit_poc_training.sql", "utf8");
  const api = fs.readFileSync("src/lib/visitPocApi.js", "utf8");
  it("the client names only functions the migration defines", () => {
    for (const m of api.matchAll(/"(facility_visit_poc_\w+)"/g)) expect(sql).toContain(`function public.${m[1]}(`);
  });
  it("tables are closed and every function is gated and closed to anon", () => {
    expect(sql).toMatch(/revoke all on table public\.facility_visit_poc from public, anon, authenticated/);
    expect(sql).toMatch(/revoke all on table public\.facility_visit_poc_training from public, anon, authenticated/);
    expect((sql.match(/can_use_facility_visits\(v_fac\)/g) || []).length).toBe(3);
    expect(sql).toContain("Only people who were on site at this visit owe POC training.");
  });
});
