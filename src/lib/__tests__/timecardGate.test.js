import { describe, it, expect } from "vitest";
import fs from "node:fs";
const sql = fs.readFileSync("supabase/migrations/20261222090000_timecard_role_gate.sql", "utf8").replace(/--.*$/gm, "");
describe("timecard gate migration", () => {
  it("alters the write policy, adds a read policy, locks the helper and drops nothing", () => {
    expect(sql).toMatch(/alter policy authenticated_all on public\.timecard/);
    expect(sql).toMatch(/create policy timecard_select_readers on public\.timecard/);
    expect(sql).toMatch(/revoke all on function public\.can_read_timecards\(\) from public, anon/);
    expect(sql).not.toMatch(/\bdrop\b/i);
  });
  it("reuses the scheduling gates instead of a new role list", () => {
    for (const f of ["can_write_schedule_rows", "can_read_all_schedule_rows", "my_scoped_home_ids"]) expect(sql).toContain(f);
  });
});
