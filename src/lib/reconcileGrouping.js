/**
 * reconcileGrouping — pure helpers for the check-group-aware deposit reconcile
 * flow. One physical check can now produce several linked rows that share a
 * check_group_id: invoice payment rows (accounting_payment) across one or MORE
 * residents PLUS a carved-out PNI deposit row (pni_transaction). A single bank
 * deposit ($1,050 = $1,000 payments + $50 PNI) must be reconciled against the
 * WHOLE group, so the reconcile picker treats a group as ONE selectable card
 * whose total is the sum of every member.
 *
 * Kept framework-free (no React, no base44) so the grouping + running-total math
 * is unit-testable in isolation, mirroring checkGroupPosting.js. The dialog owns
 * the queries and the RPC call; this module only normalizes rows into cards and
 * sums/splits the operator's selection.
 */

const CENTS = 0.005; // half-cent tolerance, matching checkGroupPosting.js

function round2(n) {
  return Math.round(((Number(n) || 0) + Number.EPSILON) * 100) / 100;
}

/**
 * Normalize a raw payment or PNI row into a candidate. `amount` is stored as an
 * absolute value (both deposits and payments are positive money-in here); the
 * reference is a check number for a payment, or the reference/source for a PNI.
 *
 * @param {object} row  Raw accounting_payment or pni_transaction row.
 * @param {'payment'|'pni'} kind
 */
export function normalizeCandidate(row, kind) {
  const ref = kind === "payment"
    ? (row.reference_number || null)
    : (row.reference_number || row.source_name || null);
  return {
    kind,
    id: row.id,
    amount: Math.abs(Number(row.amount) || 0),
    checkGroupId: row.check_group_id || null,
    ref,
    row,
  };
}

/**
 * Assemble normalized candidates into selectable CARDS. Rows that share a
 * non-null check_group_id collapse into ONE group card (selected/deselected as a
 * unit); rows with a null check_group_id each render as their own single card.
 * Group order follows first appearance in the input; members keep input order.
 *
 * Each card exposes a stable `key`, its `total`, and the `paymentIds`/`pniIds`
 * it contributes so the caller can sum a selection and split it into the RPC's
 * two id arrays without re-deriving anything.
 *
 * @param {Array} candidates  Output of normalizeCandidate.
 * @returns {Array} cards
 */
export function groupReconcileCandidates(candidates) {
  const groupCards = new Map();
  const cards = [];

  for (const c of candidates || []) {
    if (c.checkGroupId) {
      let card = groupCards.get(c.checkGroupId);
      if (!card) {
        card = {
          type: "group",
          key: `group:${c.checkGroupId}`,
          groupId: c.checkGroupId,
          ref: null,
          total: 0,
          members: [],
          paymentIds: [],
          pniIds: [],
          paymentCount: 0,
          pniCount: 0,
        };
        groupCards.set(c.checkGroupId, card);
        cards.push(card);
      }
      card.members.push(c);
      card.total = round2(card.total + c.amount);
      if (c.kind === "payment") {
        card.paymentIds.push(c.id);
        card.paymentCount += 1;
      } else {
        card.pniIds.push(c.id);
        card.pniCount += 1;
      }
      if (!card.ref && c.ref) card.ref = c.ref;
    } else {
      cards.push({
        type: "single",
        key: `${c.kind}:${c.id}`,
        kind: c.kind,
        ref: c.ref,
        total: c.amount,
        member: c,
        members: [c],
        paymentIds: c.kind === "payment" ? [c.id] : [],
        pniIds: c.kind === "pni" ? [c.id] : [],
        paymentCount: c.kind === "payment" ? 1 : 0,
        pniCount: c.kind === "pni" ? 1 : 0,
      });
    }
  }
  return cards;
}

/**
 * Build selectable cards straight from the two raw candidate lists.
 *
 * @param {object} args
 * @param {Array} [args.payments]         Raw unlinked accounting_payment rows.
 * @param {Array} [args.pniTransactions]  Raw live pni_transaction rows.
 */
export function buildReconcileCards({ payments = [], pniTransactions = [] } = {}) {
  const candidates = [
    ...payments.map((p) => normalizeCandidate(p, "payment")),
    ...pniTransactions.map((t) => normalizeCandidate(t, "pni")),
  ];
  return groupReconcileCandidates(candidates);
}

/**
 * Sum the totals of the selected cards. Selection is a Set (or array) of card
 * keys; unknown keys contribute nothing.
 *
 * @param {Array} cards
 * @param {Set<string>|Array<string>} selectedKeys
 */
export function sumSelectedCards(cards, selectedKeys) {
  const set = selectedKeys instanceof Set ? selectedKeys : new Set(selectedKeys || []);
  let sum = 0;
  for (const card of cards || []) {
    if (set.has(card.key)) sum += card.total;
  }
  return round2(sum);
}

/**
 * Collect the payment ids and PNI ids from the selected cards, ready to pass to
 * reconcile_deposit_to_payments(p_deposit_id, p_payment_ids, p_pni_transaction_ids).
 *
 * @param {Array} cards
 * @param {Set<string>|Array<string>} selectedKeys
 * @returns {{ paymentIds: string[], pniIds: string[] }}
 */
export function collectSelectedIds(cards, selectedKeys) {
  const set = selectedKeys instanceof Set ? selectedKeys : new Set(selectedKeys || []);
  const paymentIds = [];
  const pniIds = [];
  for (const card of cards || []) {
    if (!set.has(card.key)) continue;
    for (const id of card.paymentIds) paymentIds.push(id);
    for (const id of card.pniIds) pniIds.push(id);
  }
  return { paymentIds, pniIds };
}

/**
 * Does the selected total equal the deposit within tolerance? Mirrors the RPC's
 * exact-sum guard so the Reconcile button only enables on an exact match.
 *
 * @param {number} depositAmount
 * @param {number} selectedTotal
 * @param {number} [tolerance]  Defaults to a penny (the dialog's existing epsilon).
 */
export function isExactSum(depositAmount, selectedTotal, tolerance = 0.01) {
  return Math.abs((Number(depositAmount) || 0) - (Number(selectedTotal) || 0)) < tolerance;
}
