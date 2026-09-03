/**
 * Bank state of a PNI ledger deposit — the single place that decides what the
 * "Bank" column says about a pni_transaction row.
 *
 * ── WHY THIS EXISTS ──────────────────────────────────────────────────────────
 * The PNI tab used to derive that column from ONE fact: whether the row carried
 * a bank_transaction_id. Anything without one rendered "Not yet deposited". That
 * conflates three different situations and is wrong for two of them:
 *
 *   - An ONLINE payment (Stripe) settles into the LLC's account electronically.
 *     Nobody ever holds that money, so there is nothing to carry to a bank. It
 *     has no bank_transaction_id until (and unless) the bank feed is reconciled,
 *     so the ledger accused a settled card payment of being undeposited cash and
 *     sent the bookkeeper chasing money that was already in the account.
 *
 *   - A row flagged cash_not_deposited was cashed and KEPT on purpose. It is
 *     excluded from deposit matching and tracked on the Cash Not Deposited
 *     report for owner-draw / 1099 disposition. It is not "not yet" deposited —
 *     it is never going to be, and saying "yet" invites someone to go looking.
 *
 *   - Cash or a check recorded on the ledger but not yet matched to a bank
 *     credit genuinely IS awaiting a deposit. That is the one case the original
 *     badge described correctly, and it keeps its badge unchanged.
 *
 * Display only. Nothing here reads or writes a balance, and no caller may use it
 * to decide reconciliation eligibility — that lives in the database guards
 * (reconcile_deposit_to_payments) and in DepositMatching's own filters.
 */

/**
 * True when the deposit was settled electronically by the Stripe webhook rather
 * than tendered as cash or a check.
 *
 * Both fingerprints are stamped by the PNI settlement lane in
 * supabase/functions/stripe-webhook (created_by_email 'system' and the
 * PaymentIntent id as reference_number). Either alone is sufficient: matching on
 * both means a row still resolves correctly if one is ever backfilled or edited.
 * payment_method ('card'/'ach') is deliberately NOT part of the test — an
 * operator can hand-enter a bank ACH credit, and that one really is awaiting
 * reconciliation.
 */
export function isOnlinePniSettlement(t) {
  if (!t) return false;
  if (t.created_by_email === "system") return true;
  return typeof t.reference_number === "string" && t.reference_number.startsWith("pi_");
}

/**
 * Bank state for one PNI transaction row. Returns exactly one of:
 *
 *   "none"        — not a deposit, or voided. Purchases are money OUT of the PNI
 *                   account and never reconcile to a bank credit.
 *   "cash_kept"   — cash_not_deposited: cashed and kept, never reaching the bank.
 *   "reconciled"  — matched to a bank_transaction. The most specific answer, so
 *                   it outranks "electronic" once an online payment is matched.
 *   "electronic"  — settled online; in the account without anyone handling it.
 *   "pending"     — cash/check recorded but not yet matched to a bank deposit.
 */
export function pniDepositBankState(t) {
  if (!t || t.txn_type !== "deposit" || t.voided_at) return "none";
  if (t.cash_not_deposited) return "cash_kept";
  if (t.bank_transaction_id) return "reconciled";
  if (isOnlinePniSettlement(t)) return "electronic";
  return "pending";
}
