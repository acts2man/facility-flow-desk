// Overseer approval requests (owner request 2026-12-29): a named executive can be picked, and a pay rate change asks only for the increase.
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import { formatApprovalAsk, RATE_UNITS, isRateIncrease, NAMED_APPROVER_ROLES } from "@/lib/taskApprovals";
import { mergeApproverOptions } from "@/lib/approverOptionsApi";

const SQL = fs.readFileSync("supabase/migrations/20261230053500_overseer_approval_picker_rate_increase.sql", "utf8");
const TASKS = fs.readFileSync("src/pages/Tasks.jsx", "utf8");

describe("rate increase wording", () => {
  it("shows a pay rate change as an increase, per unit", () => {
    expect(formatApprovalAsk({ approval_category: "contractor_rate", approval_amount: 2, approval_rate_unit: "day" })).toBe("+$2.00 per day increase");
    expect(formatApprovalAsk({ approval_category: "contractor_rate", approval_amount: 1.5, approval_rate_unit: "hour" })).toBe("+$1.50 per hour increase");
    expect(formatApprovalAsk({ approval_category: "contractor_rate", approval_amount: 2 })).toBe("+$2.00 increase");
    expect(formatApprovalAsk({ approval_category: "contractor_rate", approval_amount: null })).toBe("—");
  });
  it("leaves every other category as it was", () => {
    expect(formatApprovalAsk({ approval_category: "subscription", approval_amount: 98, approval_recurrence: "annual" })).toMatch(/^\$98\.00/);
    expect(isRateIncrease("bonus")).toBe(false);
  });
  it("uses the same four units as the database CHECK", () => {
    expect(SQL).toContain("array['hour','day','week','month']");
    expect(RATE_UNITS.map((u) => u.value)).toEqual(["hour", "day", "week", "month"]);
  });
  it("never asks for or shows a current rate on the form", () => {
    expect(TASKS).toContain('rateIncrease ? "Increase by" : "Amount"');
    expect(TASKS).toContain("not the current rate");
    expect(TASKS).not.toMatch(/current rate"|Current rate/);
  });
  it("the executive alert reads as an increase", () => {
    expect(SQL).toContain("' increase'");
    expect(SQL).toContain("v_task.approval_category = 'contractor_rate'");
  });
});

describe("approver picker", () => {
  const users = [{ id: "a", display_name: "Exec" }, { id: "b", display_name: "HD" }, { id: "c", display_name: "Overseer" }];
  it("uses the server list when it answers, with each person's role", () => {
    const out = mergeApproverOptions(users, [{ user_id: "a", role: "executive_director" }, { user_id: "b", role: "home_director" }], []);
    expect(out.map((u) => [u.id, u.approver_role])).toEqual([["a", "executive_director"], ["b", "home_director"]]);
  });
  it("falls back to the page's own list when the function is missing or empty", () => {
    expect(mergeApproverOptions(users, null, ["x"])).toEqual(["x"]);
    expect(mergeApproverOptions(users, [], ["x"])).toEqual(["x"]);
  });
  it("the function lists the same tier as the client and is locked to signed-in active logins", () => {
    for (const r of NAMED_APPROVER_ROLES) expect(SQL).toContain(`'${r}'`);
    expect(SQL).toMatch(/revoke all on function public\.task_approver_options\(\) from public, anon;/);
    expect(SQL).toContain("me.id = auth.uid() and me.is_active is true");
    expect(SQL).not.toMatch(/'app_manager'|'it_department'/);
  });
});
