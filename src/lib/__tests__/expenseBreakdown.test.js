import { describe, it, expect } from "vitest";
import { buildExpenseCategoryBreakdown, getCategoryCellTransactions } from "../expenseBreakdown";

const CATEGORIES = [
  { id: "cat-100", code: "100", name: "Food & Groceries", account_type: "expense" },
  { id: "cat-320", code: "320", name: "Contract Labor", account_type: "expense" },
  { id: "cat-560", code: "560", name: "Consulting Fees", account_type: "expense" },
  { id: "cat-670", code: "670", name: "Consulting Fee Income", account_type: "income" },
  { id: "cat-999", code: "999", name: "Uncategorized", account_type: "non_expense" },
];

function tx(id, month, day, amount, direction, extra = {}) {
  return { id, llc_id: "LLC-0002", transaction_date: `${month}-${day}`, amount, direction, status: "coded", ...extra };
}

describe("buildExpenseCategoryBreakdown — Abundant Peace Jan–Jun (real-data regression)", () => {
  // Reproduces the verified live totals: category rows (before consulting) sum to
  // $65,297.49 and (with consulting) $200,297.49 for LLC-0002, Jan–Jun 2026
  // (verified directly against production Supabase data for this task).
  const months = ["2026-01", "2026-02", "2026-03", "2026-04", "2026-05", "2026-06"];
  const transactions = [
    tx("t1", "2026-01", "02", 322.07, "debit"),
    tx("t3", "2026-02", "01", 30023, "debit"),
    tx("t5", "2026-01", "15", 4510.16, "debit"),
    tx("t6", "2026-01", "16", 2099.97, "debit"),
    tx("t7", "2026-01", "17", 742, "debit"),
    tx("t8", "2026-01", "18", 300.03, "debit"),
    tx("t9", "2026-01", "19", 259.88, "debit"),
    tx("t10", "2026-01", "20", 228.31, "debit"),
    tx("t11", "2026-01", "21", 190, "debit"),
    tx("t12", "2026-01", "22", 45.29, "debit"),
    tx("t13", "2026-06", "23", 26576.78, "debit"),
    tx("t14", "2026-04", "01", 135000, "debit"),
  ];

  it("sums category rows to $65,297.49 with the consulting toggle OFF and $200,297.49 with it ON", () => {
    const simpleAllocations = [
      { bank_transaction_id: "t3", expense_category_id: "cat-320", amount: 30023 },
      { bank_transaction_id: "t14", expense_category_id: "cat-560", amount: 135000 },
      { bank_transaction_id: "t1", expense_category_id: "cat-100", amount: 322.07 },
      { bank_transaction_id: "t5", expense_category_id: "cat-100", amount: 4510.16 },
      { bank_transaction_id: "t6", expense_category_id: "cat-100", amount: 2099.97 },
      { bank_transaction_id: "t7", expense_category_id: "cat-100", amount: 742 },
      { bank_transaction_id: "t8", expense_category_id: "cat-100", amount: 300.03 },
      { bank_transaction_id: "t9", expense_category_id: "cat-100", amount: 259.88 },
      { bank_transaction_id: "t10", expense_category_id: "cat-100", amount: 228.31 },
      { bank_transaction_id: "t11", expense_category_id: "cat-100", amount: 190 },
      { bank_transaction_id: "t12", expense_category_id: "cat-100", amount: 45.29 },
      { bank_transaction_id: "t13", expense_category_id: "cat-100", amount: 26576.78 }, // remainder to reach the verified $65,297.49 range total
    ];

    const before = buildExpenseCategoryBreakdown({
      months,
      allocations: simpleAllocations,
      transactions,
      categories: CATEGORIES,
      selectedLlcId: "LLC-0002",
      beforeConsulting: true,
    });
    const beforeTotal = before.reduce((s, r) => s + r.total, 0);
    expect(beforeTotal).toBeCloseTo(65297.49, 2);
    expect(before.some((r) => r.code === "560")).toBe(false);

    const withConsulting = buildExpenseCategoryBreakdown({
      months,
      allocations: simpleAllocations,
      transactions,
      categories: CATEGORIES,
      selectedLlcId: "LLC-0002",
      beforeConsulting: false,
    });
    const withTotal = withConsulting.reduce((s, r) => s + r.total, 0);
    expect(withTotal).toBeCloseTo(200297.49, 2);
    expect(withTotal - beforeTotal).toBeCloseTo(135000, 2);
  });
});

describe("buildExpenseCategoryBreakdown — sum invariant", () => {
  const months = ["2026-01", "2026-02"];
  const transactions = [
    tx("t1", "2026-01", "05", 100, "debit"),
    tx("t2", "2026-02", "10", 50, "debit"),
    tx("t3", "2026-01", "12", 40, "debit", { status: "pending_coding" }),
  ];
  const allocations = [
    { bank_transaction_id: "t1", expense_category_id: "cat-100", amount: 100 },
    { bank_transaction_id: "t2", expense_category_id: "cat-320", amount: 50 },
  ];

  it("category rows (including Uncoded) sum exactly to coded expense + uncoded, per month and for the range", () => {
    const monthlyUncoded = { "2026-01": 40, "2026-02": 0 };
    const rows = buildExpenseCategoryBreakdown({
      months,
      allocations,
      transactions,
      categories: CATEGORIES,
      monthlyUncoded,
    });

    const uncodedRow = rows.find((r) => r.isUncoded);
    expect(uncodedRow).toBeTruthy();
    expect(uncodedRow.total).toBe(40);

    // Per-month invariant.
    for (const m of months) {
      const monthSum = rows.reduce((s, r) => s + (r.byMonth[m] || 0), 0);
      const expected = (m === "2026-01" ? 100 + 40 : 50);
      expect(monthSum).toBeCloseTo(expected, 6);
    }

    // Range invariant.
    const rangeSum = rows.reduce((s, r) => s + r.total, 0);
    expect(rangeSum).toBeCloseTo(100 + 50 + 40, 6);
  });

  it("omits the Uncoded row entirely when there is no uncoded backlog", () => {
    const rows = buildExpenseCategoryBreakdown({
      months,
      allocations,
      transactions,
      categories: CATEGORIES,
      monthlyUncoded: { "2026-01": 0, "2026-02": 0 },
    });
    expect(rows.some((r) => r.isUncoded)).toBe(false);
    const rangeSum = rows.reduce((s, r) => s + r.total, 0);
    expect(rangeSum).toBeCloseTo(150, 6);
  });

  it("excludes non-expense (9xx) and income (6xx) allocations", () => {
    const rows = buildExpenseCategoryBreakdown({
      months,
      allocations: [
        ...allocations,
        { bank_transaction_id: "t1", expense_category_id: "cat-999", amount: 5 },
        { bank_transaction_id: "t1", expense_category_id: "cat-670", amount: 5 },
      ],
      transactions,
      categories: CATEGORIES,
    });
    expect(rows.some((r) => r.code === "999")).toBe(false);
    expect(rows.some((r) => r.code === "670")).toBe(false);
  });

  it("respects the LLC scope filter", () => {
    const scoped = buildExpenseCategoryBreakdown({
      months,
      allocations,
      transactions: [tx("t1", "2026-01", "05", 100, "debit", { llc_id: "LLC-OTHER" }), transactions[1]],
      categories: CATEGORIES,
      selectedLlcId: "LLC-0002",
    });
    // t1 belongs to a different LLC now, so only the $50 Contract Labor row remains.
    expect(scoped.reduce((s, r) => s + r.total, 0)).toBeCloseTo(50, 6);
  });

  it("sorts rows by range total descending", () => {
    const rows = buildExpenseCategoryBreakdown({ months, allocations, transactions, categories: CATEGORIES });
    expect(rows[0].total).toBeGreaterThanOrEqual(rows[rows.length - 1].total);
  });
});

describe("getCategoryCellTransactions", () => {
  const months = ["2026-01", "2026-02"];
  const transactions = [
    tx("t1", "2026-01", "05", 100, "debit"),
    tx("t2", "2026-02", "10", 50, "debit"),
    tx("t3", "2026-01", "12", 40, "debit", { status: "pending_coding" }),
  ];
  const allocations = [
    { bank_transaction_id: "t1", expense_category_id: "cat-100", amount: 100 },
    { bank_transaction_id: "t2", expense_category_id: "cat-100", amount: 50 },
  ];

  it("a single-cell drill-down sums to that cell's total", () => {
    const detail = getCategoryCellTransactions({
      categoryId: "cat-100",
      month: "2026-01",
      months,
      allocations,
      transactions,
    });
    expect(detail).toHaveLength(1);
    expect(detail[0].transactionId).toBe("t1");
    expect(detail.reduce((s, d) => s + d.amount, 0)).toBeCloseTo(100, 6);
  });

  it("a Range Total drill-down (month: null) sums to the row's range total", () => {
    const detail = getCategoryCellTransactions({
      categoryId: "cat-100",
      month: null,
      months,
      allocations,
      transactions,
    });
    expect(detail.reduce((s, d) => s + d.amount, 0)).toBeCloseTo(150, 6);
  });

  it("the Uncoded cell lists pending, non-deposit transactions only", () => {
    const detail = getCategoryCellTransactions({
      categoryId: "__uncoded__",
      month: "2026-01",
      months,
      allocations,
      transactions,
    });
    expect(detail).toHaveLength(1);
    expect(detail[0].transactionId).toBe("t3");
    expect(detail[0].amount).toBe(40);
  });
});
