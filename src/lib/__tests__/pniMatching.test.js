import { describe, it, expect } from "vitest";
import {
  isResidentReimbursableCategory,
  isResidentReimbursableCategoryId,
  allocationIsPniEligible,
  pniTransactionIsUnlinked,
  findPniMatchesForAllocation,
  findBankTransactionMatchesForPni,
} from "@/lib/pniMatching";

const REIMBURSABLE_CAT = { id: "cat-960", code: "960", name: "Reimbursable - Resident" };
const OTHER_CAT = { id: "cat-100", code: "100", name: "Food & Groceries" };
const CATEGORIES = [REIMBURSABLE_CAT, OTHER_CAT];

describe("isResidentReimbursableCategory", () => {
  it("matches on numeric code 960", () => {
    expect(isResidentReimbursableCategory({ code: 960 })).toBe(true);
    expect(isResidentReimbursableCategory({ code: "960" })).toBe(true);
  });
  it("matches on name fallback", () => {
    expect(isResidentReimbursableCategory({ code: null, name: "Reimbursable - Resident" })).toBe(true);
  });
  it("rejects other categories", () => {
    expect(isResidentReimbursableCategory(OTHER_CAT)).toBe(false);
    expect(isResidentReimbursableCategory(null)).toBe(false);
  });
});

describe("isResidentReimbursableCategoryId / allocationIsPniEligible", () => {
  it("resolves by id against a category list", () => {
    expect(isResidentReimbursableCategoryId(CATEGORIES, "cat-960")).toBe(true);
    expect(isResidentReimbursableCategoryId(CATEGORIES, "cat-100")).toBe(false);
    expect(isResidentReimbursableCategoryId(CATEGORIES, null)).toBe(false);
  });
  it("requires BOTH a resident_id and the reimbursable category", () => {
    expect(allocationIsPniEligible(CATEGORIES, { resident_id: "r1", expense_category_id: "cat-960" })).toBe(true);
    expect(allocationIsPniEligible(CATEGORIES, { resident_id: null, expense_category_id: "cat-960" })).toBe(false);
    expect(allocationIsPniEligible(CATEGORIES, { resident_id: "r1", expense_category_id: "cat-100" })).toBe(false);
  });
});

describe("pniTransactionIsUnlinked", () => {
  it("excludes linked, voided, and deleted rows", () => {
    expect(pniTransactionIsUnlinked({ bank_transaction_id: null })).toBe(true);
    expect(pniTransactionIsUnlinked({ bank_transaction_id: "bt-1" })).toBe(false);
    expect(pniTransactionIsUnlinked({ bank_transaction_id: null, voided_at: "2026-01-01" })).toBe(false);
    expect(pniTransactionIsUnlinked({ bank_transaction_id: null, deleted_at: "2026-01-01" })).toBe(false);
  });
});

describe("findPniMatchesForAllocation", () => {
  const pool = [
    { id: "p1", resident_id: "r1", amount: 100, transaction_date: "2026-09-05", bank_transaction_id: null },
    { id: "p2", resident_id: "r1", amount: 100, transaction_date: "2026-09-20", bank_transaction_id: null }, // too far
    { id: "p3", resident_id: "r2", amount: 100, transaction_date: "2026-09-05", bank_transaction_id: null }, // wrong resident
    { id: "p4", resident_id: "r1", amount: 50, transaction_date: "2026-09-05", bank_transaction_id: null }, // wrong amount
    { id: "p5", resident_id: "r1", amount: 100, transaction_date: "2026-09-06", bank_transaction_id: "bt-x" }, // already linked
  ];

  it("finds exact resident + amount + within-7-days matches only", () => {
    const matches = findPniMatchesForAllocation(pool, { residentId: "r1", amount: 100, transactionDate: "2026-09-08" });
    expect(matches.map(m => m.id)).toEqual(["p1"]);
  });

  it("returns nothing when resident or date is missing", () => {
    expect(findPniMatchesForAllocation(pool, { residentId: null, amount: 100, transactionDate: "2026-09-08" })).toEqual([]);
    expect(findPniMatchesForAllocation(pool, { residentId: "r1", amount: 100, transactionDate: null })).toEqual([]);
  });

  it("boundary: exactly 7 days apart still matches, 8 does not", () => {
    const sevenDayPool = [{ id: "p7", resident_id: "r1", amount: 100, transaction_date: "2026-09-01" }];
    expect(findPniMatchesForAllocation(sevenDayPool, { residentId: "r1", amount: 100, transactionDate: "2026-09-08" }).length).toBe(1);
    expect(findPniMatchesForAllocation(sevenDayPool, { residentId: "r1", amount: 100, transactionDate: "2026-09-09" }).length).toBe(0);
  });

  it("returns multiple candidates when more than one row matches", () => {
    const dup = [
      { id: "d1", resident_id: "r1", amount: 100, transaction_date: "2026-09-05" },
      { id: "d2", resident_id: "r1", amount: 100, transaction_date: "2026-09-06" },
    ];
    const matches = findPniMatchesForAllocation(dup, { residentId: "r1", amount: 100, transactionDate: "2026-09-06" });
    expect(matches.length).toBe(2);
  });
});

describe("findBankTransactionMatchesForPni", () => {
  const codedRows = [
    { allocation: { resident_id: "r1", amount: 100 }, bankTransaction: { id: "bt1", transaction_date: "2026-09-05" } },
    { allocation: { resident_id: "r1", amount: 100 }, bankTransaction: { id: "bt2", transaction_date: "2026-09-25" } }, // too far
    { allocation: { resident_id: "r2", amount: 100 }, bankTransaction: { id: "bt3", transaction_date: "2026-09-05" } }, // wrong resident
  ];
  const pni = { resident_id: "r1", amount: 100, transaction_date: "2026-09-08", bank_transaction_id: null };

  it("reuses the same amount/date/resident rule in reverse", () => {
    const matches = findBankTransactionMatchesForPni(codedRows, pni);
    expect(matches.map(m => m.bankTransaction.id)).toEqual(["bt1"]);
  });

  it("never suggests a bank transaction this pni row is already linked to", () => {
    const linked = { ...pni, bank_transaction_id: "bt1" };
    const matches = findBankTransactionMatchesForPni(codedRows, linked);
    expect(matches.map(m => m.bankTransaction.id)).not.toContain("bt1");
  });
});
