import { describe, it, expect } from "vitest";
import fs from "node:fs";

const mig = fs.readFileSync("supabase/migrations/20261230201300_home_director_recurring_copies.sql", "utf8");
const orig = fs.readFileSync("supabase/migrations/20261117180100_recurring_tasks.sql", "utf8");
const fnOf = (s) => {
  const i = s.lastIndexOf("create or replace function public.task_recurring_task_guard()");
  return s.slice(i, s.indexOf("$$;", s.indexOf("as $$", i)) + 3);
};

describe("Home Director on recurring task copies", () => {
  it("changes only the manager bypass line of the guard", () => {
    const a = fnOf(orig).split("\n");
    const b = fnOf(mig).split("\n").filter((l) => !l.trim().startsWith("--"));
    const aNoComments = a.filter((l) => !l.trim().startsWith("--"));
    const diff = b.filter((l) => !aNoComments.includes(l));
    expect(diff).toEqual(["  if public.can_manage_recurring_tasks() or public.is_home_director_for_recurring_copies() then"]);
  });
  it("the helper matches the home_director primary role only, active, and is closed to anon", () => {
    expect(mig).toMatch(/fa\.assigned_role = 'home_director'/);
    expect(mig).not.toMatch(/additional_roles/);
    expect(mig).toMatch(/revoke all on function public\.is_home_director_for_recurring_copies\(\) from public, anon/);
    expect(mig).toMatch(/set local lock_timeout = '3s'/);
  });
  it("does not widen templates, holidays, insert or delete (can_manage_recurring_tasks is untouched)", () => {
    expect(mig).not.toMatch(/create or replace function public\.can_manage_recurring_tasks/);
    const code = mig.split("\n").filter((l) => !l.trim().startsWith("--")).join("\n");
    expect(code).not.toMatch(/recurring_task_template|holidays|create policy/);
    expect(fnOf(mig)).toContain("A recurring task cannot be deleted; cancel it instead.");
    expect(fnOf(mig)).toContain("Recurring tasks are created by the recurring task schedule, not by hand.");
  });
});
