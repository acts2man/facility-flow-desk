// Shared matching logic for linking hand-entered pni_transaction rows (the
// resident PNI/personal-needs ledger) to the bank_transaction rows that
// actually moved the money.
//
// WHY THIS EXISTS. pni_transaction.bank_transaction_id exists but was never
// populated by any code path — 209 hand-entered rows, all NULL. Expense
// Coding (transaction_allocation) is where an accountant codes a bank
// transaction to a resident + category, and that is the natural moment to
// either link it to an existing PNI purchase or create one. The same
// candidate-finding logic is also used by the standalone "unlinked PNI
// purchases" reconciliation view, so it lives here ONCE rather than being
// duplicated between the two call sites.
//
// Pure functions only — no React, no Supabase — so both call sites and unit
// tests can share them.

// The expense_category row that means "this expense is a resident PNI /
// personal-needs charge, reimbursable from the resident's PNI balance".
export const RESIDENT_REIMBURSABLE_CODE = 960;
export const RESIDENT_REIMBURSABLE_NAME = "Reimbursable - Resident";

// A bank transaction and a pni_transaction are considered a possible match
// when they are for the same resident, the same amount, and within this many
// days of each other (hand-entered PNI purchases are rarely logged the same
// day money actually clears).
export const PNI_MATCH_WINDOW_DAYS = 7;

const MS_PER_DAY = 24 * 60 * 60 * 1000;

/** Is this expense_category row the resident-reimbursable (PNI) category? */
export function isResidentReimbursableCategory(category) {
  if (!category) return false;
  if (Number(category.code) === RESIDENT_REIMBURSABLE_CODE) return true;
  return String(category.name || "").trim().toLowerCase() === RESIDENT_REIMBURSABLE_NAME.toLowerCase();
}

/** Does this expense_category_id (looked up in `categories`) refer to it? */
export function isResidentReimbursableCategoryId(categories, categoryId) {
  if (!categoryId) return false;
  return isResidentReimbursableCategory((categories || []).find((c) => c.id === categoryId));
}

/** True when an allocation row is a candidate for PNI matching: it names a
 * resident AND is coded to the resident-reimbursable category. */
export function allocationIsPniEligible(categories, alloc) {
  return !!alloc?.resident_id && isResidentReimbursableCategoryId(categories, alloc?.expense_category_id);
}

function amountsMatch(a, b) {
  const na = Math.round(Math.abs(Number(a) || 0) * 100);
  const nb = Math.round(Math.abs(Number(b) || 0) * 100);
  return na === nb && na > 0;
}

// Parse a Postgres `date` (YYYY-MM-DD) as a UTC day index — dates are
// calendar dates with no timezone, so comparing them as UTC midnight avoids
// any local-timezone drift shifting which day a row falls on.
function daysApart(dateA, dateB) {
  if (!dateA || !dateB) return Infinity;
  const a = new Date(`${String(dateA).slice(0, 10)}T00:00:00Z`).getTime();
  const b = new Date(`${String(dateB).slice(0, 10)}T00:00:00Z`).getTime();
  if (Number.isNaN(a) || Number.isNaN(b)) return Infinity;
  return Math.abs(a - b) / MS_PER_DAY;
}

/** Is this pni_transaction row eligible to be matched at all (not already
 * linked, not voided, not soft-deleted)? */
export function pniTransactionIsUnlinked(pni) {
  return !!pni && !pni.bank_transaction_id && !pni.voided_at && !pni.deleted_at;
}

/**
 * Find existing unlinked pni_transaction rows that could correspond to a
 * bank transaction being coded to a resident: same resident, exact amount,
 * transaction_date within PNI_MATCH_WINDOW_DAYS days.
 *
 * @param {Array} pniTransactions  candidate pool (any pni_transaction rows;
 *   linked/voided/deleted rows are filtered out here)
 * @param {{residentId: string, amount: number, transactionDate: string}} target
 * @returns {Array} matching pni_transaction rows, closest date first
 */
export function findPniMatchesForAllocation(pniTransactions, { residentId, amount, transactionDate }) {
  if (!residentId || !transactionDate) return [];
  return (pniTransactions || [])
    .filter(
      (p) =>
        pniTransactionIsUnlinked(p) &&
        p.resident_id === residentId &&
        amountsMatch(p.amount, amount) &&
        daysApart(p.transaction_date, transactionDate) <= PNI_MATCH_WINDOW_DAYS
    )
    .sort((a, b) => daysApart(a.transaction_date, transactionDate) - daysApart(b.transaction_date, transactionDate));
}

/**
 * Reverse direction, for the "unlinked PNI purchases" view: given ONE
 * unlinked pni_transaction row and a pre-joined list of resident-coded,
 * reimbursable bank_transaction allocations ({ bankTransaction, allocation }),
 * return the bank transactions that could correspond to it. Reuses the exact
 * same amount/date rule as findPniMatchesForAllocation so the two views never
 * disagree about what counts as a match.
 *
 * @param {Array<{bankTransaction: object, allocation: object}>} codedRows
 * @param {object} pniTransaction
 * @returns {Array<{bankTransaction: object, allocation: object}>}
 */
export function findBankTransactionMatchesForPni(codedRows, pniTransaction) {
  if (!pniTransaction) return [];
  return (codedRows || [])
    .filter(
      ({ bankTransaction, allocation }) =>
        allocation?.resident_id === pniTransaction.resident_id &&
        amountsMatch(allocation?.amount, pniTransaction.amount) &&
        daysApart(bankTransaction?.transaction_date, pniTransaction.transaction_date) <= PNI_MATCH_WINDOW_DAYS &&
        // Never suggest a bank transaction whose allocation is already the
        // one this pni row is linked to (defensive — callers should already
        // only pass unlinked pni rows).
        pniTransaction.bank_transaction_id !== bankTransaction?.id
    )
    .sort(
      (a, b) =>
        daysApart(a.bankTransaction?.transaction_date, pniTransaction.transaction_date) -
        daysApart(b.bankTransaction?.transaction_date, pniTransaction.transaction_date)
    );
}

/** One-line description for a PNI candidate, used in the match modal / table. */
export function describePniCandidate(p) {
  const amt = "$" + Math.abs(Number(p?.amount) || 0).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const date = p?.transaction_date || "unknown date";
  const desc = (p?.description || "").trim() || "(no description)";
  return `${date} ${desc} ${amt}`;
}
