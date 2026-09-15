/**
 * Single source of truth for "which home(s) does this bank transaction belong
 * to, and how much of it is theirs?"
 *
 * THE RULE
 * --------
 * `bank_transaction.facility_id` is NOT the answer and never can be. It is NULL
 * on every row in production, and that is correct by design: one bank
 * transaction can legitimately belong to SEVERAL homes (a census split writes
 * one `transaction_allocation` row per home off a single check), and a single
 * column cannot represent that. The home lives on
 * `transaction_allocation.facility_id`, which the census-split RPC and every
 * bulk/manual coding path write.
 *
 * So:
 *   - MEMBERSHIP  — a transaction is "in" a home when ANY of its allocations
 *     points at that home. In SQL this is
 *         exists (select 1 from transaction_allocation ta
 *                 where ta.bank_transaction_id = bank_transaction.id
 *                   and ta.facility_id = :facilityId)
 *   - MONEY — the figure shown for that home is the sum of the MATCHING
 *     allocations' `amount`, never `bank_transaction.amount`. A $300,000 check
 *     split across four homes must read as each home's own slice, not
 *     $300,000 four times over.
 *
 * UNCODED ROWS HAVE NO HOME. A `status = 'pending_coding'` transaction has no
 * allocations at all (verified: zero pending rows carry one), so it can never
 * match any home. Screens that list uncoded work — Expense Coding, the
 * "Uncoded Transactions" card — must stay scoped by LLC
 * (`bank_transaction.llc_id`, populated on 100% of rows), never by home.
 * Filtering those by home can only ever empty them.
 *
 * Do NOT "fix" this by backfilling `bank_transaction.facility_id`: it would
 * quietly collapse every census split already committed down to one home.
 */

/** Group allocation rows by their parent bank_transaction id. */
export function indexAllocationsByTransaction(allocations) {
  const map = new Map();
  (allocations || []).forEach((a) => {
    if (!a?.bank_transaction_id) return;
    const list = map.get(a.bank_transaction_id);
    if (list) list.push(a);
    else map.set(a.bank_transaction_id, [a]);
  });
  return map;
}

/**
 * The home an allocation is attributed to. `allocation.facility_id` is the
 * authority; the parent transaction's own column is only a fallback for legacy
 * rows that still carry one (it is NULL on all live rows today).
 */
export function allocationHomeId(allocation, transaction) {
  return allocation?.facility_id || transaction?.facility_id || null;
}

/** Every home this transaction touches, as a Set of facility ids. */
export function homesForTransaction(transaction, allocations) {
  const out = new Set();
  (allocations || []).forEach((a) => {
    const fid = allocationHomeId(a, transaction);
    if (fid) out.add(fid);
  });
  return out;
}

/**
 * This home's slice of one transaction — the JS equivalent of the `exists`
 * subquery plus a `sum(ta.amount)` over the matching allocations.
 *
 * @returns {{matched: boolean, amount: number, isSplit: boolean}}
 *   matched — true when at least one allocation points at `facilityId`
 *             (i.e. the transaction passes a filter on this home)
 *   amount  — the MAGNITUDE of this home's portion (sum of matching
 *             `allocation.amount`), never the whole transaction
 *   isSplit — true when the transaction also has allocations against some
 *             OTHER home, so a UI can say "$X of $Y"
 */
export function homePortionOfTransaction(transaction, allocations, facilityId) {
  let matched = false;
  let amount = 0;
  let isSplit = false;
  (allocations || []).forEach((a) => {
    if (allocationHomeId(a, transaction) === facilityId) {
      matched = true;
      amount += Math.abs(Number(a.amount) || 0);
    } else {
      isSplit = true;
    }
  });
  return { matched, amount, isSplit };
}

/** Membership test on its own — the `exists (...)` clause. */
export function transactionBelongsToHome(transaction, allocations, facilityId) {
  return homePortionOfTransaction(transaction, allocations, facilityId).matched;
}

/**
 * Build `transactionId -> { amount, isSplit }` for every transaction that
 * belongs to `facilityId`. Transactions with no matching allocation are absent
 * from the map, so `map.has(t.id)` IS the filter and `map.get(t.id).amount` IS
 * the figure to display and total.
 *
 * Pass `facilityId = null`/"all" to signal "no home filter" — returns null so
 * callers can fall back to whole-transaction amounts.
 */
export function buildHomePortionIndex(transactions, allocationsByTx, facilityId) {
  if (!facilityId || facilityId === "all") return null;
  const map = new Map();
  (transactions || []).forEach((t) => {
    const portion = homePortionOfTransaction(t, allocationsByTx.get(t.id) || [], facilityId);
    if (portion.matched) map.set(t.id, { amount: portion.amount, isSplit: portion.isSplit });
  });
  return map;
}
