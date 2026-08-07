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
 * Is this pni_transaction row something reconcile_deposit_to_payments will
 * actually accept? Mirrors the RPC's per-row guards exactly, so the picker never
 * offers a row that would come back as a server-side rejection:
 *
 *   bank_transaction_id is null   — not already linked to another deposit
 *   written_off_at      is null
 *   voided_at           is null
 *   deleted_at          is null
 *   txn_type = 'deposit'          — a PURCHASE is money OUT; it can never be the
 *                                   thing a bank credit is made of
 */
export function isLivePniDeposit(row) {
  if (!row) return false;
  return (
    row.txn_type === "deposit" &&
    !row.bank_transaction_id &&
    !row.written_off_at &&
    !row.voided_at &&
    !row.deleted_at
  );
}

/**
 * LLC scope for a PNI candidate, matching the scope the payment candidates
 * already use (deposit.llc_id, cleared by the "All LLCs" toggle).
 *
 * pni_transaction.llc_id is the same `LLC-NNNN` text code as
 * bank_transaction.llc_id — but it is NULLABLE and, on the live data, mostly
 * null: rows written by the Add PNI Deposit dialog and by the deposit-match
 * posting path store no LLC at all. A strict equality filter would therefore
 * hide the overwhelming majority of real candidates and leave the picker empty.
 *
 * So the rule is: a row belonging to a DIFFERENT LLC is excluded; a row with no
 * LLC is unattributed, not foreign, and stays visible (badged "no LLC" in the
 * picker) because there is no evidence on which to exclude it. Turning on
 * "All LLCs" drops the scope entirely, exactly as it does for payments.
 *
 * @param {object} row          Raw pni_transaction row.
 * @param {string|undefined} scopedLlcId  undefined => no scoping (All LLCs).
 */
export function pniMatchesLlcScope(row, scopedLlcId) {
  if (!scopedLlcId) return true;
  const rowLlc = row?.llc_id || null;
  return rowLlc === null || rowLlc === scopedLlcId;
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
 * Split the selected total into its invoice-payment and PNI halves.
 *
 * The two are NOT the same kind of money: an invoice payment is revenue against
 * an AR invoice, while a PNI deposit is a resident reimbursing personal-needs
 * purchases — it creates no allocation and never reaches the P&L. A reconcile
 * that is entirely PNI must therefore not look like an ordinary invoice
 * reconcile, so the running-total strip breaks both out.
 *
 * @param {Array} cards
 * @param {Set<string>|Array<string>} selectedKeys
 * @returns {{ payments: number, pni: number, total: number,
 *             paymentRows: number, pniRows: number }}
 */
export function sumSelectedByKind(cards, selectedKeys) {
  const set = selectedKeys instanceof Set ? selectedKeys : new Set(selectedKeys || []);
  let payments = 0;
  let pni = 0;
  let paymentRows = 0;
  let pniRows = 0;
  for (const card of cards || []) {
    if (!set.has(card.key)) continue;
    for (const m of card.members || []) {
      if (m.kind === "payment") { payments += m.amount; paymentRows += 1; }
      else { pni += m.amount; pniRows += 1; }
    }
  }
  payments = round2(payments);
  pni = round2(pni);
  return { payments, pni, total: round2(payments + pni), paymentRows, pniRows };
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
