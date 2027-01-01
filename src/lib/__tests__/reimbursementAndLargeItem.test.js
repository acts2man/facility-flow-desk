import { approvalFormValid } from "@/lib/taskApprovals";
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { REIMBURSEMENT_CATEGORY, APPROVAL_CATEGORIES } from "@/lib/taskApprovals";

const MIG = (n) => readFileSync(join(process.cwd(), "supabase", "migrations", n), "utf8");

describe("reimbursement request", () => {
  it("is a category and the CHECK carries it", () => {
    expect(APPROVAL_CATEGORIES.map((c) => c.value)).toContain(REIMBURSEMENT_CATEGORY);
    expect(MIG("20270103161000_approval_category_reimbursement.sql")).toMatch(/'reimbursement'\]\)\)/);
    expect(MIG("20270103161000_approval_category_reimbursement.sql")).toMatch(/set local lock_timeout/);
  });
  it("the form asks for an earlier approval or the urgent box", () => {
    const base = { approval_category: "reimbursement", approval_amount: "25.00" };
    expect(approvalFormValid({ ...base })).toBe(false);
    expect(approvalFormValid({ ...base, prior_approval_id: "abc" })).toBe(true);
    expect(approvalFormValid({ ...base, reimb_urgent: true })).toBe(true);
  });
  it("sends no payment", () => {
    expect(MIG("20270103161000_approval_category_reimbursement.sql")).not.toMatch(/contractor_payment|check_register|accounting_payment/);
  });
});

describe("large-item repair due date", () => {
  it("moves the task due date to the 30-day date", () => {
    const m = MIG("20270103161100_large_item_repair_due_date.sql");
    expect(m).toMatch(/update public\.task set due_date = v_due/);
    expect(m).toMatch(/v_today \+ 30/);
  });
});

import { duplicateReimbursements } from "../taskApprovals";
import { readFileSync as _rf } from "node:fs";

describe("reimbursement duplicate warning and note label", () => {
  const base = { task_type: "approval_request", approval_category: "reimbursement", source_entity_type: "approval_request", source_entity_id: "P1", status: "pending" };
  it("finds other live reimbursements on the same purchase, ignores declined and unrelated", () => {
    const a = { ...base, id: "a" };
    const all = [a, { ...base, id: "b" }, { ...base, id: "c", status: "cancelled" }, { ...base, id: "d", source_entity_id: "P2" }, { ...base, id: "e", approval_category: "repair" }];
    expect(duplicateReimbursements(a, all).map((t) => t.id)).toEqual(["b"]);
    expect(duplicateReimbursements({ ...a, source_entity_id: null }, all)).toEqual([]);
  });
  it("note body migration labels reimbursement", () => {
    const sql = _rf("supabase/migrations/20270103171500_approval_note_reimbursement_label.sql", "utf8");
    expect(sql).toMatch(/WHEN 'reimbursement'\s+THEN 'Reimbursement'/);
  });
});
