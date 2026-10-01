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
 * A SECOND qualifying route — balancedClusterMatch — lives beside the first
 * (see the section below). It is additive: unambiguousReconcileCard, its
 * thresholds, the scoring and the write path are untouched.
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

/** The id a plan item is ticked by: the deposit id, or the cluster key. */
export function readyItemId(item) {
  return item?.kind === "cluster" ? item.key : item?.deposit?.id;
}

/** Every deposit a plan item stands for (one, or a whole cluster). */
export function readyItemDeposits(item) {
  if (item?.kind === "cluster") return item.deposits || [];
  return item?.deposit ? [item.deposit] : [];
}

/** How many DEPOSITS a plan covers — the number the tab and header report. */
export function countReadyDeposits(items) {
  return (items || []).reduce((n, it) => n + readyItemDeposits(it).length, 0);
}

/** The deposit an item is ordered by: its own, or a cluster's first (by id). */
function representativeDeposit(item) {
  return item?.kind === "cluster" ? (item.deposits?.[0] || null) : (item?.deposit || null);
}

/**
 * Order the batch reads naturally: LLC, then deposit date ascending, then
 * amount, then id as a stable tiebreak. A cluster sorts by its first deposit.
 */
export function compareReadyItems(a, b) {
  const ra = representativeDeposit(a);
  const rb = representativeDeposit(b);
  const la = ra?.llc_id || "";
  const lb = rb?.llc_id || "";
  if (la !== lb) return la < lb ? -1 : 1;
  const da = ra?.transaction_date || "";
  const db = rb?.transaction_date || "";
  if (da !== db) return da < db ? -1 : 1;
  const aa = Math.abs(Number(ra?.amount) || 0);
  const ab = Math.abs(Number(rb?.amount) || 0);
  if (aa !== ab) return aa - ab;
  return String(ra?.id || "").localeCompare(String(rb?.id || ""));
}

// ── balancedClusterMatch ────────────────────────────────────────────────────
//
// THE CASE. Abundant Peace, 2026-01-12: MasterCare sent one batch as many
// separate ACH transfers — three deposits at $4,356.46, three at $4,307.02,
// three at $4,288.00, all the same day — and the CRM holds exactly three
// matching payments for each amount. unambiguousReconcileCard refuses every
// one of them, correctly: three identical same-day candidates is a tie by its
// rule. So the operator opened nine dialogs to pick one of three identical
// rows each time.
//
// A CLUSTER is (llc_id, transaction_date, amount):
//   D = open deposits at exactly that llc + date + amount (within $0.005)
//   P = candidate CARDS at that llc + date + amount — cards, not rows, so a
//       check group counts once and is judged on its group total
// It qualifies only when D >= 2 AND D === P, and every card passes the same
// per-card guards the dialog applies (scopedReconcileCards) plus the
// periodMismatch flag. D !== P is left entirely to the dialog — a cluster is
// never partially cleared.
//
// HOW THE SIDES ARE PAIRED — reference first, arbitrary only when nothing
// distinguishes them:
//   1. REFERENCE. Tokens are read off each deposit's bank description —
//      alphanumeric runs of >= 8 characters, which is what a Bill.com id looks
//      like (026MVBRZZ1TS8H9). A token equal to a card's reference (trimmed,
//      case-insensitive) pairs the two. Live: two $4,288.00 Richard Peltier
//      deposits on 2026-02-25 carry ids 026MVBRZZ1TS8H9 / 026LCGLGL1TS8HA and
//      the two payments carry the same two ids; an earlier reconcile crossed
//      them. Pairing by id order would do that again.
//   2. Every deposit resolved to a distinct card → qualifies, paired that way.
//   3. Some resolved, not all → does NOT qualify. A partially-referenced
//      cluster is exactly where a silent mistake hides.
//   4. None resolved, AND every deposit description is identical, AND every
//      card reference is identical (or all blank) → genuinely arbitrary: the
//      three $4,356.46 MasterCare transfers ("Acct 1364" on every payment).
//      Qualifies, paired deterministically by id on both sides.
//   4b. None resolved, AND every card belongs to ONE resident (non-null), AND
//      no card carries a usable reference (blank, or a literal from
//      NON_DISTINGUISHING_REFERENCES such as "ACH") → same-resident arbitrary.
//      The deposit descriptions MAY differ here — that is the point: the bank
//      distinguishes the transfers (Bill.com ids) and the CRM does not, so
//      there is no correct pairing to discover and, with one resident, any
//      pairing is accounting-neutral. Live: six Golden Heritage / Abounding
//      Peace clusters whose payments all read "ACH" or nothing. Paired by id.
//      Two or more resident ids NEVER qualify as arbitrary, whatever the
//      references look like (Lopez / Swindell, 2026-07-03 $1,216.20).
//   Anything else (distinct descriptions or references with no token linking
//   them, and no single resident to make the order irrelevant) does not
//   qualify.
//
// A cluster deposit can never ALSO be an unambiguous match: D >= 2 means at
// least two same-day same-amount cards, which is a tie for that rule. The two
// routes are disjoint by construction.

/** A cluster needs at least this many deposits. */
export const BALANCED_CLUSTER_MIN = 2;

/** A description token must be at least this long to count as a reference. */
export const REFERENCE_TOKEN_MIN = 8;

export const CLUSTER_PAIRING = Object.freeze({
  REFERENCE: "reference",
  ARBITRARY: "arbitrary",           // identical descriptions AND identical references
  SAME_RESIDENT: "same_resident",   // one resident, no usable reference on any card
});

/**
 * Card references that distinguish nothing: the payment method written where
 * a reference should be. An EXPLICIT list, compared case-insensitively after
 * trimming — never "any short string" — so a real reference can never be
 * waved through as non-distinguishing.
 */
export const NON_DISTINGUISHING_REFERENCES = Object.freeze(["ACH", "CHECK", "WIRE", "EFT"]);

/** Does this reference distinguish the row: non-blank and not a method literal? */
export function isUsableReference(ref) {
  const r = String(ref ?? "").trim();
  if (!r) return false;
  return !NON_DISTINGUISHING_REFERENCES.includes(r.toUpperCase());
}

/** The resident ids on a card's members (null/blank kept as null). */
export function cardResidentIds(card) {
  const out = new Set();
  for (const m of card?.members || []) {
    const rid = m?.row?.resident_id;
    out.add(rid == null || String(rid).trim() === "" ? null : String(rid));
  }
  return out;
}

function centsOf(n) {
  return Math.round(Math.abs(Number(n) || 0) * 100);
}

/** The cluster key: llc, date and amount in cents. */
export function clusterKey(llcId, date, amount) {
  return `cluster:${llcId}|${date}|${centsOf(amount)}`;
}

/**
 * Candidate reference tokens in a bank description: alphanumeric runs of at
 * least REFERENCE_TOKEN_MIN characters, upper-cased. "MASTER?CARE, INC
 * BILL_PAY 010826 …" yields only "ABUNDANT"; "Bill.com 026MVBRZZ1TS8H9" yields
 * the id. Shorter runs (a 6-digit date, "Acct") are never references.
 */
export function referenceTokens(description) {
  const out = new Set();
  const re = /[A-Za-z0-9]+/g;
  let m;
  while ((m = re.exec(String(description || ""))) !== null) {
    if (m[0].length >= REFERENCE_TOKEN_MIN) out.add(m[0].toUpperCase());
  }
  return out;
}

/** A card's references, normalised for comparison (every member's, distinct). */
export function cardReferenceSet(card) {
  const out = new Set();
  for (const m of card?.members || []) {
    const r = String(m?.ref || "").trim().toUpperCase();
    if (r) out.add(r);
  }
  return out;
}

/** The one guard a card carries that scopedReconcileCards cannot see. */
function cardPassesGuards(card) {
  if (!card) return false;
  if (card.flags?.periodMismatch) return false;
  return !(card.members || []).some(m => m?.flags?.periodMismatch || m?.row?.flags?.periodMismatch);
}

/**
 * The candidate CARDS at exactly (llc, date, amount) in the pool — the same
 * LLC-scoped, guard-filtered cards the dialog shows, kept only when the card's
 * competing date equals the deposit date and its total equals the amount.
 * Sorted by card key so the order is deterministic.
 */
export function clusterCards(pool, llcId, date, amount, excluded) {
  if (!llcId || !date) return [];
  const cents = centsOf(amount);
  return scopedReconcileCards(pool, llcId, excluded)
    .filter(card => reconcileCardDate(card) === date && centsOf(card.total) === cents)
    .sort((a, b) => String(a.key).localeCompare(String(b.key)));
}

/**
 * Group open deposits into candidate clusters by (llc, date, amount). Deposits
 * with no LLC or no date are never clustered. Returns Map<key, deposits[]>,
 * each list sorted by id.
 */
export function groupDepositClusters(deposits) {
  const map = new Map();
  for (const d of deposits || []) {
    if (!d?.llc_id || !d?.transaction_date) continue;
    const k = clusterKey(d.llc_id, d.transaction_date, d.amount);
    if (!map.has(k)) map.set(k, []);
    map.get(k).push(d);
  }
  for (const list of map.values()) list.sort((a, b) => String(a.id).localeCompare(String(b.id)));
  return map;
}

/**
 * Pair deposits to cards by the rule above. Returns
 *   { pairing: 'reference'|'arbitrary', pairs: [{ deposit, card, ref }] }
 * or null when the cluster must be left to the dialog.
 *
 * `deposits` and `cards` are already sorted by id / key and equal in length.
 */
export function pairClusterSides(deposits, cards) {
  const refsByCard = cards.map(cardReferenceSet);

  // 1. Reference pairing. A deposit resolves only when its tokens name exactly
  //    one card and no other deposit names that same card.
  const claims = new Map(); // card index -> deposit indexes claiming it
  const resolvedCard = new Array(deposits.length).fill(null);
  let anyTokenHit = false;
  deposits.forEach((d, di) => {
    const tokens = referenceTokens(d.description);
    if (tokens.size === 0) return;
    const hits = [];
    refsByCard.forEach((refs, ci) => {
      for (const t of tokens) if (refs.has(t)) { hits.push(ci); break; }
    });
    if (hits.length === 0) return;
    anyTokenHit = true;
    if (hits.length === 1) {
      resolvedCard[di] = hits[0];
      if (!claims.has(hits[0])) claims.set(hits[0], []);
      claims.get(hits[0]).push(di);
    }
  });
  const resolvedCount = resolvedCard.filter(ci => ci !== null && claims.get(ci).length === 1).length;

  // 2. Every deposit resolved to a distinct card.
  if (resolvedCount === deposits.length) {
    return {
      pairing: CLUSTER_PAIRING.REFERENCE,
      pairs: deposits.map((deposit, di) => {
        const card = cards[resolvedCard[di]];
        const tokens = referenceTokens(deposit.description);
        const ref = [...cardReferenceSet(card)].find(r => tokens.has(r)) || null;
        return { deposit, card, ref };
      }),
    };
  }
  // 3. Some resolved (or a token hit that did not resolve cleanly) — not all.
  if (anyTokenHit) return null;

  // 4. Nothing links them. Arbitrary only when NOTHING distinguishes them.
  const byId = (pairing) => ({
    pairing,
    pairs: deposits.map((deposit, i) => ({ deposit, card: cards[i], ref: null })),
  });
  const descriptions = new Set(deposits.map(d => String(d.description || "").trim()));
  const refs = new Set(refsByCard.map(set => [...set].sort().join("|")));
  if (descriptions.size <= 1 && refs.size <= 1) return byId(CLUSTER_PAIRING.ARBITRARY);

  // 4b. One resident on every card and no usable reference on any of them:
  //     the bank tells the transfers apart, the CRM cannot, and the money all
  //     lands on the same resident whichever way it is paired.
  const residents = new Set(cards.flatMap(c => [...cardResidentIds(c)]));
  if (residents.size !== 1 || residents.has(null)) return null;
  const anyUsableRef = cards.some(c => (c.members || []).some(m => isUsableReference(m?.ref)));
  if (anyUsableRef) return null;
  return byId(CLUSTER_PAIRING.SAME_RESIDENT);
}

/**
 * Evaluate ONE candidate cluster — the open deposits sharing (llc, date,
 * amount) — against a pool: the cluster item, or null when it does not
 * qualify. `excluded` drops cards consumed earlier in a run, exactly as
 * evaluateDepositMatch does.
 *
 * The cluster item:
 *   { kind:'cluster', key, llcId, date, amount, count, total, pairing,
 *     deposits, cards, pairs:[{deposit, card, ref}], memberKeys, dayGap:0 }
 */
export function evaluateBalancedCluster(deposits, pool, excluded) {
  const list = (deposits || []).filter(d => d?.llc_id && d?.transaction_date);
  if (list.length < BALANCED_CLUSTER_MIN) return null;
  const first = list[0];
  const key = clusterKey(first.llc_id, first.transaction_date, first.amount);
  if (list.some(d => clusterKey(d.llc_id, d.transaction_date, d.amount) !== key)) return null;

  const cards = clusterCards(pool, first.llc_id, first.transaction_date, first.amount, excluded);
  // D === P, over CARDS — a check group counts once. Anything else is the
  // dialog's, whole.
  if (cards.length !== list.length) return null;
  if (!cards.every(cardPassesGuards)) return null;

  const sorted = [...list].sort((a, b) => String(a.id).localeCompare(String(b.id)));
  const paired = pairClusterSides(sorted, cards);
  if (!paired) return null;

  const amount = Math.abs(Number(first.amount) || 0);
  return {
    kind: "cluster",
    key,
    llcId: first.llc_id,
    date: first.transaction_date,
    amount,
    count: sorted.length,
    total: round2(sorted.reduce((s, d) => s + Math.abs(Number(d.amount) || 0), 0)),
    pairing: paired.pairing,
    deposits: sorted,
    cards,
    pairs: paired.pairs,
    memberKeys: cards.flatMap(cardMemberKeys),
    dayGap: 0,
  };
}

/**
 * PLAN the balanced clusters: every (llc, date, amount) with at least two open
 * deposits whose candidate cards balance them one-to-one and pair cleanly.
 * `deposits` must be EVERY open deposit in scope — D is counted from it.
 */
export function planBalancedClusters({ deposits = [], payments = [], pniTransactions = [] } = {}) {
  const pool = { payments, pniTransactions };
  const out = [];
  for (const group of groupDepositClusters(deposits).values()) {
    const cluster = evaluateBalancedCluster(group, pool);
    if (cluster) out.push(cluster);
  }
  return out.sort(compareReadyItems);
}

/**
 * PLAN the batch: every deposit in `deposits` (already narrowed to OPEN rows in
 * the current LLC filter by the caller) that has an unambiguous match in its
 * own LLC, plus every balanced identical cluster (planBalancedClusters). One
 * item per deposit:
 *
 *   { kind:'single', deposit, match, card, amount, dayGap, date, memberKeys }
 *
 * and one item per cluster (see evaluateBalancedCluster). Pass
 * `clusters: false` to plan the unambiguous route alone.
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
export function planReadyToReconcile({
  deposits = [], payments = [], pniTransactions = [], clusters = true,
} = {}) {
  const pool = { payments, pniTransactions };
  const items = [];
  for (const deposit of deposits || []) {
    const match = evaluateDepositMatch(deposit, pool);
    if (!match) continue;
    items.push({
      kind: "single",
      deposit,
      match,
      card: match.card,
      amount: Math.abs(Number(deposit.amount) || 0),
      dayGap: match.dayGap,
      date: reconcileCardDate(match.card) || null,
      memberKeys: cardMemberKeys(match.card),
    });
  }
  if (clusters) items.push(...planBalancedClusters({ deposits, payments, pniTransactions }));
  return items.sort(compareReadyItems);
}

/** Header numbers: how many of the plan are selected, and their deposit total. */
export function summarizeSelection(items, selectedIds) {
  const set = selectedIds instanceof Set ? selectedIds : new Set(selectedIds || []);
  let count = 0;
  let total = 0;
  for (const it of items || []) {
    if (!set.has(readyItemId(it))) continue;
    if (it.kind === "cluster") {
      count += it.count;
      total += it.total;
    } else {
      count += 1;
      total += it.amount;
    }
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
  CLUSTER_NOT_BALANCED:
    "Re-checked at run time: this identical cluster is no longer balanced — a deposit or a matching "
    + "payment was consumed since the list was built. The whole cluster was skipped; nothing in it was linked.",
  CLUSTER_CHANGED:
    "Re-checked at run time: the matching payments for this identical cluster are not the ones shown. "
    + "The whole cluster was skipped; review it in the Reconcile dialog.",
});

/**
 * RUN the batch, sequentially, never aborting on an individual failure.
 *
 * A CLUSTER item is one unit: it is re-derived from the fresh pool minus what
 * this run consumed, and if it no longer balances one-to-one against the SAME
 * cards the operator saw, the whole cluster is skipped and every deposit in it
 * reported — never partially reconciled. When it does still balance, each
 * pair goes to the RPC exactly as a single would, and an individual rejection
 * does not stop the other pairs.
 *
 * @param {object} args
 * @param {Array}  args.items        Plan items (planReadyToReconcile output).
 * @param {Set|Array} args.selectedIds  Deposit ids (and cluster keys) the
 *                                   operator left ticked.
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
  const queue = (items || []).filter(it => set.has(readyItemId(it)));
  const total = countReadyDeposits(queue);
  const succeeded = [];
  const failed = [];
  if (total === 0) return { succeeded, failed, total };

  // One fresh read of the pool at run start. Everything after that is tracked
  // locally through `consumed`, and the RPC's row locks + guards are the final
  // authority on anything that changed underneath us mid-run.
  const pool = await loadPool();

  let openIds = null;
  if (typeof loadDeposits === "function") {
    const fresh = await loadDeposits(queue.flatMap(it => readyItemDeposits(it).map(d => d.id)));
    openIds = new Set(
      (fresh || [])
        // is_linked (a live link row, see depositMatchLinks.js) is the real
        // signal; the cached flag is kept only because the reconcile RPC still
        // refuses on it, so skipping it here saves a guaranteed failure.
        .filter(d => !d.is_linked && !d.has_matched_payments && d.status !== "reconciled" && d.status !== "coded")
        .map(d => d.id),
    );
  }

  const consumed = new Set();
  let done = 0;
  const report = (current) => {
    if (typeof onProgress === "function") onProgress({ done, total, current });
  };

  // One reconcile call, shared by singles and cluster pairs. Consumes the
  // card's members on success; never throws.
  const reconcileOne = async (item, card) => {
    try {
      const result = await reconcile(item.deposit, {
        paymentIds: [...card.paymentIds],
        pniIds: [...card.pniIds],
      });
      if (!result?.ok) {
        failed.push({
          item,
          reason: result?.error || "Reconcile was rejected — no changes saved.",
          transport: false,
        });
      } else {
        for (const k of cardMemberKeys(card)) consumed.add(k);
        succeeded.push({ item, result });
      }
    } catch (err) {
      failed.push({
        item,
        reason: err?.message || "The reconcile request failed to reach the server. No changes saved.",
        transport: true,
      });
    }
  };

  for (const item of queue) {
    if (item.kind === "cluster") {
      // Per-deposit items for reporting, so the summary and "Open Reconcile"
      // work on each deposit exactly as they do for a single.
      const pairItems = item.pairs.map(({ deposit, card, ref }) => ({
        kind: "single", deposit, card, ref, amount: item.amount, dayGap: 0, date: item.date,
        memberKeys: cardMemberKeys(card), cluster: item,
      }));
      const skipCluster = (reason) => {
        for (const p of pairItems) {
          report(p);
          failed.push({ item: p, reason, transport: false });
          done += 1;
        }
      };
      // A deposit resolved since planning means D dropped: no longer balanced.
      if (openIds && item.deposits.some(d => !openIds.has(d.id))) {
        skipCluster(BATCH_REASONS.CLUSTER_NOT_BALANCED);
        continue;
      }
      const fresh = evaluateBalancedCluster(item.deposits, pool, consumed);
      if (!fresh) {
        skipCluster(BATCH_REASONS.CLUSTER_NOT_BALANCED);
        continue;
      }
      const plannedKeys = item.cards.map(c => c.key).sort().join("\n");
      const freshKeys = fresh.cards.map(c => c.key).sort().join("\n");
      if (plannedKeys !== freshKeys || fresh.pairing !== item.pairing) {
        // Balanced, but not against the cards the operator saw.
        skipCluster(BATCH_REASONS.CLUSTER_CHANGED);
        continue;
      }
      for (const pair of fresh.pairs) {
        const p = pairItems.find(x => x.deposit.id === pair.deposit.id);
        report(p);
        await reconcileOne(p, pair.card);
        done += 1;
      }
      continue;
    }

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

    await reconcileOne(item, match.card);
    done += 1;
  }
  report(null);
  return { succeeded, failed, total };
}
