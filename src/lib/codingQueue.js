/**
 * Single source of truth for "does this bank_transaction still need coding?"
 *
 * bank_transaction.status is the ONLY flag that answers that question — there
 * is no separate "coded" boolean anywhere in the schema. Both queues that
 * list uncoded transactions must filter on this exact value so that coding a
 * transaction on one screen (which flips status -> 'coded', see
 * validateAndCodeTransaction / ExpenseCoding.jsx saveMutation) makes it
 * disappear from the other screen's query too, with nothing to drift out of
 * sync:
 *
 *   - Expense Coding (src/pages/ExpenseCoding.jsx, the uncoded-queue fetch)
 *     filters `{ status: PENDING_CODING_STATUS }` via base44.entities.
 *   - Payee Matching (src/pages/PayeeMatching.jsx) doesn't filter client-side
 *     at all — it reads whatever run_payee_auto_match's scan returns, and
 *     that RPC's own WHERE clause uses the identical literal
 *     (`bt.status = 'pending_coding'`, see
 *     supabase/migrations/20260911064408_run_payee_auto_match.sql and
 *     .../20260911073933_shared_payee_matching_engine.sql). Keep that SQL
 *     literal and this constant in lockstep if either ever changes.
 */
export const PENDING_CODING_STATUS = "pending_coding";

/** True when a bank_transaction row still needs coding (belongs in either queue). */
export function isPendingCoding(txn) {
  return txn?.status === PENDING_CODING_STATUS;
}
