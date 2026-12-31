import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { REIMBURSEMENT_CATEGORY, APPROVAL_CATEGORIES } from "@/lib/taskApprovals";

const MIG = (n) => readFileSync(join(process.cwd(), "supabase", "migrations", n), "utf8");

describe("reimbursement request", () => {
  it("is a category and the CHECK carries it", () => {
    expect(APPROVAL_CATEGORIES.map((c) => c.value)).toContain(REIMBURSEMENT_CATEGORY);
    expect(MIG("20270103140000_approval_category_reimbursement.sql")).toMatch(/'reimbursement'\]\)\)/);
    expect(MIG("20270103140000_approval_category_reimbursement.sql")).toMatch(/set local lock_timeout/);
  });
  it("the form asks for an earlier approval or the urgent box", () => {
    const t = readFileSync(join(process.cwd(), "src", "pages", "Tasks.jsx"), "utf8");
    expect(t).toMatch(/REIMBURSEMENT_CATEGORY && !form\.prior_approval_id && !form\.reimb_urgent\) return false/);
  });
  it("sends no payment", () => {
    expect(MIG("20270103140000_approval_category_reimbursement.sql")).not.toMatch(/contractor_payment|check_register|accounting_payment/);
  });
});

describe("large-item repair due date", () => {
  it("moves the task due date to the 30-day date", () => {
    const m = MIG("20270103140100_large_item_repair_due_date.sql");
    expect(m).toMatch(/update public\.task set due_date = v_due/);
    expect(m).toMatch(/v_today \+ 30/);
  });
});
