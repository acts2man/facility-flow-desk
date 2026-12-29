// Monthly filter check (owner request 2026-12-29): the monthly task covers filters only and closes with one of two answers;
// smoke alarms and exit chimes stay on the weekly walkthrough and the GFCI test is added to it.
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import { isFilterTask, filterOutcomeArg, filterOutcomeLabel, FILTER_OUTCOMES, FILTER_TASK_TYPE } from "@/lib/filterTask";

const SQL = fs.readFileSync("supabase/migrations/20261230051300_monthly_filter_check.sql", "utf8");
const TASKS = fs.readFileSync("src/pages/Tasks.jsx", "utf8");

describe("filter task helpers", () => {
  it("knows the task type and the two answers", () => {
    expect(isFilterTask({ task_type: FILTER_TASK_TYPE })).toBe(true);
    expect(isFilterTask({ task_type: "task" })).toBe(false);
    expect(isFilterTask(null)).toBe(false);
    expect(filterOutcomeLabel("replaced")).toBe("Filters replaced");
    expect(filterOutcomeLabel("not_needed")).toBe("Not needed this month");
    expect(filterOutcomeLabel("toString")).toBe(null);
    expect(Object.keys(FILTER_OUTCOMES)).toEqual(["replaced", "not_needed"]);
  });
  it("ignores a click event or anything that is not a known answer", () => {
    expect(filterOutcomeArg({ type: "click" })).toBe(null);
    expect(filterOutcomeArg(undefined)).toBe(null);
    expect(filterOutcomeArg("other")).toBe(null);
    expect(filterOutcomeArg("not_needed")).toBe("not_needed");
  });
});

describe("migration", () => {
  it("keeps the task's type, key, first-business-day rule and lock", () => {
    expect(SQL).toContain("md5('overseer_filter_change:' || v_month || ':' || h.facility_id::text)::uuid");
    expect(SQL).toContain("'monthly_first_work_day'");
    expect(SQL).toContain("'Monthly filter check - Home #'");
    expect(SQL).toMatch(/revoke all on function public\.generate_overseer_filter_tasks\(boolean, date\) from public, anon, authenticated;/);
  });
  it("no longer asks for smoke alarms, GFCIs or chimes in the monthly task", () => {
    const fn = SQL.slice(SQL.indexOf("create or replace function public.generate_overseer_filter_tasks"), SQL.indexOf("revoke all on function public.generate_overseer_filter_tasks"));
    expect(fn).not.toMatch(/press TEST on every smoke alarm|Exit chimes: open/);
    expect(fn).toContain("checked on the weekly walkthrough, not here");
  });
  it("adds the GFCI test to the walkthrough without touching answers", () => {
    for (const c of ["'BA08'", "'RX12'"]) expect(SQL).toContain(`(${c},`);
    expect(SQL).toMatch(/where code = 'KD05'/);
    expect(SQL).toContain("on conflict (code) do nothing");
    expect(SQL).not.toMatch(/walkthrough_answer/);
  });
  it("touches no billing, payroll or resident table and names nobody", () => {
    for (const t of ["accounting_invoice", "accounting_payment", "billing_profile", "contractor_payment", "timecard", "public.resident "]) expect(SQL).not.toContain(t);
    for (const n of ["Troy", "Pio", "Javier", "Nina"]) expect(SQL).not.toContain(n);
  });
});

describe("Tasks page", () => {
  it("offers the two answers instead of Mark done and refuses a close without one", () => {
    expect(TASKS).toContain('onSubmit("replaced")');
    expect(TASKS).toContain('onSubmit("not_needed")');
    expect(TASKS).toContain('submit("replaced")');
    expect(TASKS).toMatch(/isFilterTask\(task\) && !filterNote/);
    expect(TASKS).toContain("review_note: filterNote");
  });
});
