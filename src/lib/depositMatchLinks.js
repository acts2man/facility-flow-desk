import { filterAll } from "@/lib/paginatedFetch";
import { buildLinkedDepositIds } from "@/lib/depositMatchState";

export { buildLinkedDepositIds, isDepositMatched } from "@/lib/depositMatchState";

// Whether a bank deposit is AR-matched, read from the LINK ROWS themselves —
// never from the cached bank_transaction.has_matched_payments boolean.
//
// That flag is hand-set by whichever reconcile path ran, and nothing kept it in
// step with the link rows, so it drifted in both directions (deposits shown as
// open that were fully matched, and vice versa). No displayed number may be
// driven by it any more. A deposit is matched when ANY of its three link kinds
// exists — the same three the reconcile/match RPCs write:
//
//   * bank_payment_match.bank_transaction_id   — match_deposit_to_payments /
//                                                 auto_match_deposits
//   * accounting_payment.bank_transaction_id   — reconcile_deposit_to_payment(s),
//                                                 Post-payment split, payer lump
//     (live rows only: a soft-voided payment no longer funds the deposit)
//   * pni_transaction.bank_transaction_id      — PNI deposits reconciled to it
//     (live rows only: not voided, not deleted)
//
// bank_payment_match alone is NOT sufficient: the main Reconcile flow links
// through accounting_payment / pni_transaction and never writes a
// bank_payment_match row. Counting bank_payment_match alone would call ~230
// genuinely reconciled deposits unmatched.
//
// The DB trigger in 20260930115508_sync_has_matched_payments.sql recomputes the
// flag from this SAME predicate, so the RPC guards that still read the flag
// stay in step going forward.

// One read of every link row, reduced to the set of linked deposit ids. Each
// of the three tables is small (hundreds of linked rows) and read to
// completion through the shared paginator.
export async function fetchLinkedDepositIds() {
  const [matches, payments, pni] = await Promise.all([
    filterAll("BankPaymentMatch", { bank_transaction_id: { $exists: true } }),
    filterAll("AccountingPayment", { bank_transaction_id: { $exists: true } }),
    filterAll("PniTransaction", { bank_transaction_id: { $exists: true } }),
  ]);
  return buildLinkedDepositIds({ matches, payments, pni });
}
