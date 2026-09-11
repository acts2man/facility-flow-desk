import { accountTypeOf, isDepositTransaction } from "./financeUtils";
import { isConsultingFeeCategory } from "./consultingFeeCategories";

// Signed contribution of one allocation to an EXPENSE total: positive when it adds
// to expense (a debit coded to an expense category), negative when it nets expense
// down (a refund/credit coded to an expense category). Mirrors the sign convention
// already used for `expenses` throughout ProfitabilityReport.jsx (isDepositTransaction
// honors an explicit `direction` first, falling back to the amount's sign).
function expenseSignedAmount(tx, allocation) {
  return isDepositTransaction(tx) ? -(allocation.amount || 0) : (allocation.amount || 0);
}

function inLlcScope(tx, selectedLlcId) {
  return selectedLlcId === "all" || tx.llc_id === selectedLlcId;
}

// Category x month expense breakdown for the currently-selected scope. Pure
// function — takes only the data already loaded by ProfitabilityReport (no new
// fetches). `months` is the range in order; `monthlyUncoded` maps "yyyy-MM" ->
// that month's uncoded-debit total (from the page's existing trust computation),
// so an "Uncoded" row can be appended and the returned rows sum EXACTLY to the
// Expenses figure for the same scope/toggle state, per month and for the range.
export function buildExpenseCategoryBreakdown({
  months,
  allocations,
  transactions,
  categories,
  selectedLlcId = "all",
  beforeConsulting = false,
  monthlyUncoded = {},
}) {
  const txMap = Object.fromEntries(transactions.map((t) => [t.id, t]));
  const catById = Object.fromEntries(categories.map((c) => [c.id, c]));
  const monthSet = new Set(months);
  const byCategory = new Map();

  for (const a of allocations) {
    const tx = txMap[a.bank_transaction_id];
    if (!tx) continue;
    const m = tx.transaction_date ? String(tx.transaction_date).slice(0, 7) : null;
    if (!m || !monthSet.has(m)) continue;
    if (!inLlcScope(tx, selectedLlcId)) continue;

    const cat = catById[a.expense_category_id];
    if (accountTypeOf(cat) !== "expense") continue;
    if (beforeConsulting && isConsultingFeeCategory(cat?.code)) continue;

    const key = a.expense_category_id || "__no_category__";
    if (!byCategory.has(key)) {
      byCategory.set(key, {
        id: key,
        code: cat?.code ?? "—",
        name: cat?.name || "Uncategorized",
        byMonth: {},
        total: 0,
      });
    }
    const row = byCategory.get(key);
    const amt = expenseSignedAmount(tx, a);
    row.byMonth[m] = (row.byMonth[m] || 0) + amt;
    row.total += amt;
  }

  const rows = Array.from(byCategory.values());

  // Uncoded row — appended only when the scope has any uncoded debit in range.
  // Without it, a scope with backlog would show category rows short of the
  // Expenses (Floor) figure; with it, category rows + Uncoded always tie out.
  const uncodedByMonth = {};
  let uncodedTotal = 0;
  for (const m of months) {
    const v = monthlyUncoded[m] || 0;
    if (v) uncodedByMonth[m] = v;
    uncodedTotal += v;
  }
  if (uncodedTotal > 0) {
    rows.push({
      id: "__uncoded__",
      code: "—",
      name: "Uncoded",
      byMonth: uncodedByMonth,
      total: uncodedTotal,
      isUncoded: true,
    });
  }

  rows.sort((a, b) => b.total - a.total);
  const grandTotal = rows.reduce((s, r) => s + r.total, 0);
  return rows.map((r) => ({ ...r, pctOfTotal: grandTotal ? (r.total / grandTotal) * 100 : 0 }));
}

// Transaction-level detail behind one breakdown cell — a single month
// (categoryId, month) or a whole-range Range Total cell (month === null). The sum
// of the returned amounts must equal the cell that was clicked.
export function getCategoryCellTransactions({
  categoryId,
  month,
  months,
  allocations,
  transactions,
  selectedLlcId = "all",
}) {
  const monthSet = new Set(month ? [month] : months);
  const out = [];

  if (categoryId === "__uncoded__") {
    for (const t of transactions) {
      const m = t.transaction_date ? String(t.transaction_date).slice(0, 7) : null;
      if (!m || !monthSet.has(m)) continue;
      if (!inLlcScope(t, selectedLlcId)) continue;
      if (t.status !== "pending_coding" || isDepositTransaction(t)) continue;
      out.push({
        transactionId: t.id,
        date: t.transaction_date,
        description: t.vendor_name || t.description || "—",
        amount: Math.abs(Number(t.amount) || 0),
        bankAccountId: t.bank_account_id || null,
      });
    }
    return out;
  }

  const txMap = Object.fromEntries(transactions.map((t) => [t.id, t]));
  for (const a of allocations) {
    if (a.expense_category_id !== categoryId) continue;
    const tx = txMap[a.bank_transaction_id];
    if (!tx) continue;
    const m = tx.transaction_date ? String(tx.transaction_date).slice(0, 7) : null;
    if (!m || !monthSet.has(m)) continue;
    if (!inLlcScope(tx, selectedLlcId)) continue;
    out.push({
      transactionId: tx.id,
      date: tx.transaction_date,
      description: tx.vendor_name || tx.description || "—",
      amount: expenseSignedAmount(tx, a),
      bankAccountId: tx.bank_account_id || null,
    });
  }
  return out;
}
