import { describe, it, expect } from "vitest";
import {
  nextReviewDate, isDueForReview, isReviewOverdue, settlementSummary, totalPaid, filterCases,
  makeLegalAuthorLabel, SYSTEM_AUTHOR_LABEL, STAGES, stageLabel, MOVABLE_STAGES,
} from "@/lib/legalCases";
import { isLegalTask, withLegalTaskVisibility, inSharedLegalQueue, legalCaseHref } from "@/lib/legalTasks";

describe("nextReviewDate (mirrors public.legal_next_review_date)", () => {
  // 2026-10-12 is a Monday.
  it("weekly Monday from a Monday → the following Monday", () => {
    expect(nextReviewDate("2026-10-12", 7, 1)).toBe("2026-10-19");
  });
  it("weekly Monday from a Wednesday → the coming Monday", () => {
    expect(nextReviewDate("2026-10-08", 7, 1)).toBe("2026-10-12");
  });
  it("weekly Monday from a Sunday → tomorrow", () => {
    expect(nextReviewDate("2026-10-11", 7, 1)).toBe("2026-10-12");
  });
  it("every 14 days on Monday → the Monday about two weeks out", () => {
    expect(nextReviewDate("2026-10-12", 14, 1)).toBe("2026-10-26");
    expect(nextReviewDate("2026-10-08", 14, 1)).toBe("2026-10-19");
  });
  it("no weekday → plain day count", () => {
    expect(nextReviewDate("2026-10-08", 10, null)).toBe("2026-10-18");
  });
  it("crosses month and year boundaries", () => {
    expect(nextReviewDate("2026-12-30", 7, 1)).toBe("2027-01-04");
  });
});

describe("due / overdue", () => {
  it("due is today or earlier; overdue is strictly earlier", () => {
    expect(isDueForReview("2026-10-08", "2026-10-08")).toBe(true);
    expect(isReviewOverdue("2026-10-08", "2026-10-08")).toBe(false);
    expect(isReviewOverdue("2026-10-07", "2026-10-08")).toBe(true);
    expect(isDueForReview("2026-10-09", "2026-10-08")).toBe(false);
    expect(isDueForReview(null, "2026-10-08")).toBe(false);
  });
});

describe("settlementSummary — the brief's example", () => {
  const legalCase = { settlement_total: 90000, settlement_lump_sum: 36000, settlement_installment_amount: 3000, settlement_installment_count: 18 };
  const payments = [
    { payment_type: "settlement_lump_sum", amount: 36000 },
    ...Array.from({ length: 17 }, () => ({ payment_type: "settlement_installment", amount: 3000 })),
    { payment_type: "attorney_fee", amount: 1250 },
  ];
  it("90,000 total; 87,000 paid; 3,000 remaining; 1 installment left", () => {
    expect(settlementSummary(legalCase, payments)).toEqual({
      total: 90000, paidSoFar: 87000, remaining: 3000, installmentsPaid: 17, installmentsLeft: 1,
    });
  });
  it("total falls back to lump + amount x count when no total is entered", () => {
    expect(settlementSummary({ ...legalCase, settlement_total: null }, payments).total).toBe(90000);
  });
  it("total paid counts every payment type", () => {
    expect(totalPaid(payments)).toBe(88250);
  });
  it("no settlement fields → null (the Money tab hides the block)", () => {
    expect(settlementSummary({}, payments)).toBeNull();
  });
});

describe("filterCases", () => {
  const rows = [
    { id: 1, nickname: "a", stage: "discovery", llc_id: "LLC-0001", next_review_date: "2026-10-05" },
    { id: 2, nickname: "b", stage: "tracking", llc_id: "LLC-0002", next_review_date: "2026-10-12" },
    { id: 3, nickname: "c", stage: "resolved", llc_id: "LLC-0001", next_review_date: null },
  ];
  const today = "2026-10-08";
  it("hides resolved cases unless the Resolution stage is chosen", () => {
    expect(filterCases(rows, { today }).map((r) => r.id)).toEqual([1, 2]);
    expect(filterCases(rows, { stage: "resolved", today }).map((r) => r.id)).toEqual([3]);
  });
  it("filters by LLC and by due-for-review", () => {
    expect(filterCases(rows, { llcId: "LLC-0002", today }).map((r) => r.id)).toEqual([2]);
    expect(filterCases(rows, { dueOnly: true, today }).map((r) => r.id)).toEqual([1]);
  });
});

describe("makeLegalAuthorLabel", () => {
  const users = {
    u1: { id: "u1", email: "Builder@Example.com", first_name: "Bea", last_name: "Builder" },
    u2: { id: "u2", email: "exec@example.com", first_name: "Ed", last_name: "Exec" },
    u3: { id: "u3", email: "it@example.com", display_name: "IT Desk" },
  };
  const roles = [
    { user_email: "builder@example.com", assigned_role: "app_manager" },
    { user_email: "it@example.com", assigned_role: "it_department" },
  ];
  const label = makeLegalAuthorLabel(users, roles);
  it("a system-role author (any email case) renders as CRM Admin", () => {
    expect(label("u1")).toBe(SYSTEM_AUTHOR_LABEL);
    expect(SYSTEM_AUTHOR_LABEL).toBe("CRM Admin");
    expect(label("u3")).toBe("CRM Admin");
  });
  it("everyone else keeps their normal name", () => {
    expect(label("u2")).toBe("Ed Exec");
  });
  it("an id it cannot resolve never guesses a name", () => {
    expect(label("missing")).toBe("Unknown");
    expect(label(null)).toBe("—");
  });
});

describe("stages", () => {
  it("five steps in order; Resolution is not a Move-stage target", () => {
    expect(STAGES.map((s) => s.value)).toEqual(["tracking", "served", "discovery", "mediation", "resolved"]);
    expect(MOVABLE_STAGES.map((s) => s.value)).not.toContain("resolved");
    expect(stageLabel("served")).toBe("Formally served");
  });
});

describe("lawsuit review task in the Tasks module", () => {
  const legal = { id: "t1", task_type: "legal_case", status: "pending", source_entity_id: "c1", assigned_to: null };
  const other = { id: "t2", task_type: "task", status: "pending", assigned_to: "x" };
  it("is hidden from a viewer who may not see lawsuits", () => {
    expect(withLegalTaskVisibility([legal, other], false)).toEqual([other]);
    expect(withLegalTaskVisibility([legal, other], true)).toEqual([legal, other]);
  });
  it("is in the shared queue of every lawsuit seat while open, and of no one else", () => {
    expect(inSharedLegalQueue(legal, true)).toBe(true);
    expect(inSharedLegalQueue(legal, false)).toBe(false);
    expect(inSharedLegalQueue({ ...legal, status: "approved" }, true)).toBe(false);
    expect(inSharedLegalQueue(other, true)).toBe(false);
  });
  it("links to its case", () => {
    expect(isLegalTask(legal)).toBe(true);
    expect(legalCaseHref(legal, { log: true })).toBe("/lawsuits/c1?log=1");
  });
});
