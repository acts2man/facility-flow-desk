import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";

const SQL = fs.readFileSync(
  path.resolve(__dirname, "../../../supabase/migrations/20261218101500_backup_roles_on_automatic_tasks.sql"),
  "utf8",
);

describe("backup roles on automatic tasks", () => {
  it("the four single-person accountant picks go through role_holder_ids, primary holders first", () => {
    expect((SQL.match(/role_holder_ids\('accounting_manager'/g) || []).length).toBe(4);
    expect(SQL).toMatch(/where h\.is_primary or not exists \(select 1 from holders x where x\.is_primary\)/);
  });
  it("the MasterCare follow-up fan-out adds backup placement agents, one row per person, primary role first", () => {
    expect(SQL).toMatch(/distinct on \(c\.id\) c\.id, c\.role/);
    expect(SQL).toMatch(/order by c\.id, c\.pri/);
  });
  it("the helper is not callable by signed-in users", () => {
    expect(SQL).toMatch(/revoke all on function public\.role_holder_ids\(text, boolean\) from public, anon, authenticated/);
  });
});
