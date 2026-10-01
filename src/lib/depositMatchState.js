// Pure (import-free) half of depositMatchLinks.js — see that file for why a
// deposit's matched state is read from link rows, not has_matched_payments.

// Which deposit ids have a live link row (bank_payment_match, a live
// accounting_payment, or a live pni_transaction).
export function buildLinkedDepositIds({ matches = [], payments = [], pni = [] } = {}) {
  const ids = new Set();
  for (const m of matches) if (m?.bank_transaction_id) ids.add(m.bank_transaction_id);
  for (const p of payments) {
    if (p?.bank_transaction_id && !p.is_soft_deleted) ids.add(p.bank_transaction_id);
  }
  for (const r of pni) {
    if (r?.bank_transaction_id && !r.voided_at && !r.deleted_at) ids.add(r.bank_transaction_id);
  }
  return ids;
}

// AR-matched = a live link row exists, or the row is status 'reconciled'.
// status is kept as a second signal (it is a real workflow state, not the
// drifting cache); has_matched_payments is deliberately NOT consulted.
export function isDepositMatched(t, linkedIds) {
  if (!t) return false;
  if (t.status === "reconciled") return true;
  return !!linkedIds && linkedIds.has(t.id);
}
