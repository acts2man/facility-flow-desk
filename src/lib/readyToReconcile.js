/**
 * readyToReconcile — pure helpers behind the "Ready to reconcile" batch on the
 * Deposit Matching page.
 *
 * The batch exists for ONE reason: a large share of the open deposit queue has
 * an answer that is not in doubt — exactly one posted card at the deposit's
 * amount within two days, with nothing else at that amount anywhere near it
 * (unambiguousReconcileCard in reconcileGrouping.js). Clicking through 117 of
 * those one dialog at a time is operator time spent confirming what the data
 * already says. This module:
 *
 *   1. PLANS the batch: for every open deposit in view, builds the same
 *      LLC-scoped card pool the Reconcile dialog would show, ranks it with the
 *      same primitives, and keeps the deposit only when the rule finds ONE
 *      answer. Nothing scores differently here than in the dialog.
 *   2. RUNS the batch: sequentially, one reconcile_deposit_to_payments call per
 *      deposit, re-evaluating the rule against a FRESH pool and against the
 *      cards already consumed earlier in the same run. Two deposits can each
 *      look unambiguous against the SAME card; the second must be dropped and
 *      reported, never force-linked.
 *
 * Framework-free (no React, no Supabase) so both halves are unit-testable: the
 * runner takes the pool loader and the RPC call as functions.
 */

import {
  buildReconcileCards,
  rankReconcileCards,
  unambiguousReconcileCard,
  isLivePniDeposit,
  pniMatchesLlcScope,
  reconcileCardDate,
} from "@/lib/reconcileGrouping";

function round2(n) {
  return Math.round(((Number(n) || 0) + Number.EPSILON) * 100) / 100;
}

/**
 * The candidate pool for ONE LLC, filtered exactly as ReconcileDepositDialog
 * filters its default (scoped) view: unlinked, not soft-deleted, not
 * cash-not-deposited payments in that LLC, plus live PNI deposit rows in that
 * LLC (pniMatchesLlcScope — a NULL llc_id is never a wildcard). `excluded` is a
 * Set of `${kind}:${id}` member keys to drop (rows consumed earlier in a run).
 */
export function scopedReconcileCards({ payments = [], pniTransactions = [] }, llcId, excluded) {
  const skip = excluded instanceof Set ? excluded : new Set(excluded || []);
  const scope = llcId || undefined;
  const visiblePayments = (payments || []).filter(p =>
    !p.is_soft_deleted &&
    !p.cash_not_deposited &&
    !p.bank_transaction_id &&
    (!scope || p.llc_id === scope) &&
    !skip.has(`payment:${p.id}`),
  );
  const livePni = (pniTransactions || []).filter(t =>
    isLivePniDeposit(t) &&
    pniMatchesLlcScope(t, scope) &&
    !skip.has(`pni:${t.id}`),
  );
  return buildReconcileCards({ payments: visiblePayments, pniTransactions: livePni });
}

/** Member keys (`kind:id`) of a card — the unit of consumption inside a run. */
export function cardMemberKeys(card) {
  return (card?.members || []).map(m => `${m.kind}:${m.id}`);
}

/**
 * Evaluate ONE deposit against a pool: the unambiguous card, or null. Returns
 * the ranked entry (card + score + flags) so the UI can show the day gap and
 * the batch can collect ids without re-deriving anything.
 *
 * A deposit with no LLC is never planned: the dialog scopes candidates to the
 * deposit's LLC, and without one there is no scope to be unambiguous inside.
 */
export function evaluateDepositMatch(deposit, pool, excluded) {
  if (!deposit?.llc_id) return null;
  const cards = scopedReconcileCards(pool, deposit.llc_id, excluded);
  if (cards.length === 0) return null;
  return unambiguousReconcileCard(rankReconcileCards(cards, deposit));
}

/**
 * Order the batch reads naturally: LLC, then deposit date ascending, then
 * amount, then id as a stable tiebreak.
 */
export function compareReadyItems(a, b) {
  const la = a.deposit?.llc_id || "";
  const lb = b.deposit?.llc_id || "";
  if (la !== lb) return la < lb ? -1 : 1;
  const da = a.deposit?.transaction_date || "";
  const db = b.deposit?.transaction_date || "";
  if (da !== db) return da < db ? -1 : 1;
  const aa = Math.abs(Number(a.deposit?.amount) || 0);
  const ab = Math.abs(Number(b.deposit?.amount) || 0);
  if (aa !== ab) return aa - ab;
  return String(a.deposit?.id || "").localeCompare(String(b.deposit?.id || ""));
}

/**
 * PLAN the batch: every deposit in `deposits` (already narrowed to OPEN rows in
 * the current LLC filter by the caller) that has an unambiguous match in its
 * own LLC. One item per deposit:
 *
 *   { deposit, match, card, amount, dayGap, date, memberKeys }
 *
 * `match` is the ranked entry; `card` the card it names; `date` the card's
 * competing date (newest member); `dayGap` signed deposit-minus-card days
 * (positive = deposited after the card's date).
 *
 * @param {object} args
 * @param {Array} args.deposits         Open bank_transaction credit rows.
 * @param {Array} [args.payments]       Unlinked accounting_payment rows (all LLCs).
 * @param {Array} [args.pniTransactions] Live pni_transaction rows (all LLCs).
 */
export function planReadyToReconcile({ deposits = [], payments = [], pniTransactions = [] } = {}) {
  const pool = { payments, pniTransactions };
  const items = [];
  for (const deposit of deposits || []) {
    const match = evaluateDepositMatch(deposit, pool);
    if (!match) continue;
    items.push({
      deposit,
      match,
      card: match.card,
      amount: Math.abs(Number(deposit.amount) || 0),
      dayGap: match.dayGap,
      date: reconcileCardDate(match.card) || null,
      memberKeys: cardMemberKeys(match.card),
    });
  }
  return items.sort(compareReadyItems);
}

/** Header numbers: how many of the plan are selected, and their deposit total. */
export function summarizeSelection(items, selectedIds) {
  const set = selectedIds instanceof Set ? selectedIds : new Set(selectedIds || []);
  let count = 0;
  let total = 0;
  for (const it of items || []) {
    if (!set.has(it.deposit.id)) continue;
    count += 1;
    total += it.amount;
  }
  return { count, total: round2(total) };
}

// ── Failure reasons the runner reports (stable strings for the UI + tests) ──
export const BATCH_REASONS = Object.freeze({
  CARD_CONSUMED:
    "Its matching rows were linked to an earlier deposit in this run — this deposit no longer has a match.",
  NO_LONGER_UNAMBIGUOUS:
    "Re-checked at run time: this deposit no longer has exactly one unambiguous match.",
  MATCH_CHANGED:
    "Re-checked at run time: the best match is now a different card than the one shown. Review it in the Reconcile dialog.",
  NOT_OPEN: "This deposit is no longer open.",
});

/**
 * RUN the batch, sequentially, never aborting on an individual failure.
 *
 * @param {object} args
 * @param {Array}  args.items        Plan items (planReadyToReconcile output).
 * @param {Set|Array} args.selectedIds  Deposit ids the operator left ticked.
 * @param {Function} args.loadPool   async () => ({ payments, pniTransactions }) —
 *                                   FRESH rows from the server, fetched once at
 *                                   run start. The client's list may be stale.
 * @param {Function} [args.loadDeposits] async (ids) => bank_transaction rows,
 *                                   used to drop deposits resolved since the
 *                                   list was built. Optional: the RPC's own
 *                                   guard rejects a resolved deposit anyway.
 * @param {Function} args.reconcile  async (deposit, { paymentIds, pniIds }) =>
 *                                   the RPC's jsonb. Must THROW on transport
 *                                   error; a business rejection is `{ ok:false,
 *                                   error }`. Every guard in the RPC runs per
 *                                   deposit — nothing is bypassed.
 * @param {Function} [args.onProgress] ({ done, total, current }) after each step.
 * @returns {Promise<{ succeeded: Array, failed: Array, total: number }>}
 *   succeeded: [{ item, result }]; failed: [{ item, reason, transport }]
 */
export async function runReadyToReconcileBatch({
  items = [],
  selectedIds,
  loadPool,
  loadDeposits,
  reconcile,
  onProgress,
} = {}) {
  const set = selectedIds instanceof Set ? selectedIds : new Set(selectedIds || []);
  const queue = (items || []).filter(it => set.has(it.deposit.id));
  const total = queue.length;
  const succeeded = [];
  const failed = [];
  if (total === 0) return { succeeded, failed, total };

  // One fresh read of the pool at run start. Everything after that is tracked
  // locally through `consumed`, and the RPC's row locks + guards are the final
  // authority on anything that changed underneath us mid-run.
  const pool = await loadPool();

  let openIds = null;
  if (typeof loadDeposits === "function") {
    const fresh = await loadDeposits(queue.map(it => it.deposit.id));
    openIds = new Set(
      (fresh || [])
        .filter(d => !d.has_matched_payments && d.status !== "reconciled" && d.status !== "coded")
        .map(d => d.id),
    );
  }

  const consumed = new Set();
  let done = 0;
  const report = (current) => {
    if (typeof onProgress === "function") onProgress({ done, total, current });
  };

  for (const item of queue) {
    report(item);
    const deposit = item.deposit;

    if (openIds && !openIds.has(deposit.id)) {
      failed.push({ item, reason: BATCH_REASONS.NOT_OPEN, transport: false });
      done += 1;
      continue;
    }

    // Re-evaluate against the fresh pool MINUS whatever this run already linked.
    const match = evaluateDepositMatch(deposit, pool, consumed);
    if (!match) {
      const wasConsumed = (item.memberKeys || cardMemberKeys(item.card)).some(k => consumed.has(k));
      failed.push({
        item,
        reason: wasConsumed ? BATCH_REASONS.CARD_CONSUMED : BATCH_REASONS.NO_LONGER_UNAMBIGUOUS,
        transport: false,
      });
      done += 1;
      continue;
    }
    if (match.card.key !== item.card.key) {
      // The rule found an answer, but not the one the operator ticked. Never
      // link something the operator did not see.
      failed.push({ item, reason: BATCH_REASONS.MATCH_CHANGED, transport: false });
      done += 1;
      continue;
    }

    try {
      const result = await reconcile(deposit, {
        paymentIds: [...match.card.paymentIds],
        pniIds: [...match.card.pniIds],
      });
      if (!result?.ok) {
        failed.push({
          item,
          reason: result?.error || "Reconcile was rejected — no changes saved.",
          transport: false,
        });
      } else {
        for (const k of cardMemberKeys(match.card)) consumed.add(k);
        succeeded.push({ item, result });
      }
    } catch (err) {
      failed.push({
        item,
        reason: err?.message || "The reconcile request failed to reach the server. No changes saved.",
        transport: true,
      });
    }
    done += 1;
  }
  report(null);
  return { succeeded, failed, total };
}
