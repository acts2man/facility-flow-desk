import { differenceInDays, parseISO, format } from "date-fns";

export function formatCurrency(amount) {
  return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(amount || 0);
}

export function getAgingBucket(dueDateStr) {
  if (!dueDateStr) return "current";
  try {
    const days = differenceInDays(new Date(), parseISO(dueDateStr));
    if (days <= 0) return "current";
    if (days <= 30) return "0-30";
    if (days <= 60) return "31-60";
    if (days <= 90) return "61-90";
    if (days <= 120) return "91-120";
    return "120+";
  } catch {
    return "current";
  }
}

export function getDaysOverdue(dueDateStr) {
  if (!dueDateStr) return 0;
  try {
    return Math.max(0, differenceInDays(new Date(), parseISO(dueDateStr)));
  } catch {
    return 0;
  }
}

export function safeFormat(dateStr, fmt = "MMM d, yyyy") {
  if (!dateStr) return "—";
  try {
    return format(parseISO(dateStr), fmt);
  } catch {
    return dateStr;
  }
}

export function exportToCSV(data, filename) {
  if (!data || data.length === 0) return;
  const headers = Object.keys(data[0]);
  const rows = data.map(row =>
    headers.map(h => {
      const val = row[h] ?? "";
      const str = String(val);
      return str.includes(",") || str.includes('"') || str.includes("\n")
        ? `"${str.replace(/"/g, '""')}"`
        : str;
    }).join(",")
  );
  const csv = [headers.join(","), ...rows].join("\n");
  const blob = new Blob([csv], { type: "text/csv" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

export function generateUID() {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
}

// Classify an expense_category into 'income' | 'expense' | 'non_expense'.
//
// The canonical signal is the persisted `account_type` column. When that is
// missing (legacy rows that predate the column), fall back to the leading digit
// of the numeric `code`: 6xx = income (revenue), 9xx = non-expense (excluded
// from all reporting), everything else = expense.
//
// This replaces the dead `category.group === "Non-Expense"` check — `group` is
// never persisted (it is derived from the code prefix for display only), so
// that comparison was always false and 9xx categories were never actually
// excluded. accountTypeOf() makes the exclusion real and adds income support.
export function accountTypeOf(category) {
  const t = category?.account_type;
  if (t === "income" || t === "expense" || t === "non_expense") return t;

  const firstChar = String(category?.code ?? "").trim().charAt(0);
  if (firstChar === "6") return "income";
  if (firstChar === "9") return "non_expense";
  return "expense";
}

// Is this bank_transaction an incoming DEPOSIT (credit / money in) vs an
// outgoing payment (debit / money out)?
//
// The authoritative signal in this codebase is the SIGNED amount: importers and
// ManualBankTransactionDialog store inflow as +Math.abs and outflow as -Math.abs
// (no code path reads a `direction` column). We still honor an explicit
// `direction` of 'credit'/'debit' when one is present, falling back to the sign
// of the amount otherwise. Used to route deposits to Deposit Matching and keep
// them OUT of the expense-coding (debit) queue.
export function isDepositTransaction(t) {
  const dir = t?.direction;
  if (dir === "credit") return true;
  if (dir === "debit") return false;
  return Number(t?.amount ?? 0) > 0;
}