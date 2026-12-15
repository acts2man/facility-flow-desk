// Overseer 7-day grace on a home she was moved off (owner decision 2026-12-15). Pins the migration's safety properties.
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";

const root = path.resolve(__dirname, "../../..");
const mig = fs.readFileSync(path.join(root, "supabase/migrations/20261215070000_overseer_home_grace.sql"), "utf8");
const rb = fs.readFileSync(path.join(root, "supabase/rollbacks/20261215070000_rollback_overseer_home_grace.sql"), "utf8");
const code = mig.split("\n").filter((l) => !l.trim().startsWith("--")).join("\n");

describe("overseer home grace migration", () => {
  it("is later than the live ledger max read 2026-12-15 and unique", () => {
    expect("20261215070000" > "20261215064000").toBe(true);
    const same = fs.readdirSync(path.join(root, "supabase/migrations")).filter((f) => f.startsWith("20261215070000"));
    expect(same).toHaveLength(1);
  });
  it("grants the removal log to no signed-in role and turns row security on", () => {
    expect(code).toMatch(/alter table public\.user_facility_access_removal enable row level security;/);
    expect(code).toMatch(/revoke all on table public\.user_facility_access_removal from public, anon, authenticated;/);
    expect(code).not.toMatch(/grant [^;]*on table public\.user_facility_access_removal/);
  });
  it("records a removal on every delete of a home-access row", () => {
    expect(code).toMatch(/after delete on public\.user_facility_access\s+for each row execute function public\.user_facility_access_log_removal\(\)/);
  });
  it("my_homes = current homes plus removals in the last 7 days, active main homes only", () => {
    const body = code.slice(code.indexOf("create or replace function public.overseer__my_homes()"));
    expect(body).toMatch(/from public\.overseer__current_homes\(\)/);
    expect(body).toMatch(/r\.removed_at > now\(\) - interval '7 days'/);
    expect(body).toMatch(/f\.facility_type = 'main' and f\.status = 'active'/);
  });
  it("the functions that hand out duties use current homes only, and the rollback puts them back", () => {
    for (const fn of ["overseer__duty_homes(uuid)", "appointment_task_overseer(uuid)", "birthday_heads_up_homes(uuid)", "overseer_tuesday_ranking()",
      "generate_past_due_timesheet_tasks(boolean,date,timestamp with time zone)"]) {
      expect(code).toContain(`'public.${fn}'`);
      expect(rb).toContain(`'public.${fn}'`);
    }
    expect(code).toContain("execute replace(def, 'overseer__my_homes()', 'overseer__current_homes()');");
    expect(rb).toContain("execute replace(def, 'overseer__current_homes()', 'overseer__my_homes()');");
  });
  it("no signed-in login can run the helpers", () => {
    expect(code).toMatch(/revoke all on function public\.overseer__current_homes\(\) from public, anon, authenticated;/);
    expect(code).toMatch(/revoke all on function public\.overseer__my_homes\(\) from public, anon, authenticated;/);
    expect(code).toMatch(/revoke all on function public\.user_facility_access_log_removal\(\) from public, anon, authenticated;/);
  });
});
