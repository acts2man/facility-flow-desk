/**
 * reconcileGrouping — pure helpers for the check-group-aware deposit reconcile
 * flow. One physical check can now produce several linked rows that share a
 * check_group_id: invoice payment rows (accounting_payment) across one or MORE
 * residents PLUS a carved-out PNI deposit row (pni_transaction). A single bank
 * deposit ($1,050 = $1,000 payments + $50 PNI) must be reconciled against the
 * WHOLE group, so the reconcile picker treats a group as ONE selectable card
 * whose total is the sum of every member.
 *
 * Legacy imports never wrote a check_group_id, so one physical check that paid
 * several residents arrived as unlinked rows tied only by a shared reference
 * number and date. Those are grouped at READ time by (llc_id, reference_number,
 * payment_date) into a *derived* group card (see derivedGroupKey) — inferred,
 * never written back to the rows. Only method 'check' rows whose reference is
 * shaped like a check number qualify: for ACH and card payments the reference
 * is an account number or batch id shared by many unrelated transfers.
 *
 * Kept framework-free (no React, no base44) so the grouping + running-total math
 * is unit-testable in isolation, mirroring checkGroupPosting.js. The dialog owns
 * the queries and the RPC call; this module normalizes rows into cards, scores
 * and ranks them against the deposit, and sums/splits the operator's selection.
 */

import { differenceInCalendarDays, parseISO } from "date-fns";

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
 * A reference_number that looks like a PHYSICAL check number: digits only,
 * 3 to 10 characters after trimming. Exported so the tests and the dialog copy
 * read one definition.
 *
 * Anything else — "Acct 1364" (a bank account), "QB Payments 251539",
 * "996XRSOZI15B5NL" (a processor id), "P26080402 - 3944280" (a Bill.com batch),
 * "12" (too short to be a check), "12345678901" (too long) — is NOT a check
 * number and can never tie two rows into one physical check.
 */
export const CHECK_NUMBER_RE = /^[0-9]{3,10}$/;

/** Is this (already trimmed) reference shaped like a physical check number? */
export function looksLikeCheckNumber(ref) {
  return typeof ref === "string" && CHECK_NUMBER_RE.test(ref);
}

/**
 * Derived-group key for a payment candidate, or null when the row must NOT be
 * grouped by inference.
 *
 * Legacy imports carry no check_group_id even when one physical check paid
 * several residents' invoices: the live $2,901.53 Abundant Peace deposit
 * (2026-05-13) is two rows — Richard Peltier $1,481.46 and Linda Golsong
 * $1,420.07 — both dated 2026-05-13, both ref 1416149, both check_group_id
 * NULL. Neither matches the deposit alone; together they match it exactly. The
 * only thing that ties them is the shared (llc_id, reference_number,
 * payment_date) triple, so that triple becomes the key.
 *
 * That inference is sound ONLY for a physical check, where a shared check
 * number on one date means one piece of paper. It is WRONG for every other
 * method: an ACH row's reference_number holds a bank account number or a
 * Bill.com batch id that many separate transfers share. Live failure: three
 * MasterCare ACH payments to Mary McCracken, all 2026-01-12, all $4,356.46,
 * all ref "Acct 1364", LLC-0002 — three separate $4,356.46 deposits on that
 * date — were merged into one $13,069.38 card that exceeded every deposit, so
 * the "this amount or smaller" filter hid it and the operator saw no candidate
 * at all. Across the live pool 60 of 118 inferred groups were of that kind,
 * hiding 252 rows (~$1.06M) from the picker.
 *
 * Every one of these must hold, or the row stays a single card exactly as today:
 *   - it is an invoice PAYMENT row (a PNI row has its own identity and joins a
 *     group only through a real check_group_id — never by inference)
 *   - check_group_id IS NULL (a recorded group always wins)
 *   - method === 'check'. No other method — ach, credit_card, other, or a NULL
 *     method — may ever form a derived group.
 *   - reference_number, after trimming, looks like a check number: digits only,
 *     3 to 10 characters (CHECK_NUMBER_RE). This is ANDed with the method rule,
 *     so a check-method row carrying "QB Payments 251539" stays single too.
 *   - llc_id and payment_date are both present: the key is scoped to ONE LLC and
 *     ONE date, because a repeated check number in a later month is a different
 *     physical check — reference numbers demonstrably repeat in this data — and
 *     money must never be merged across companies. An unknown LLC or date is not
 *     "the same" as another unknown, so those rows are never inferred together.
 *
 * A real check_group_id is unaffected by the method and reference rules: that
 * grouping was recorded by a person, not inferred, and still wins regardless of
 * method or reference format.
 *
 * Exported for the tests; the dialog never calls it directly.
 */
export function derivedGroupKey(candidate) {
  if (!candidate || candidate.kind !== "payment" || candidate.checkGroupId) return null;
  const row = candidate.row || {};
  if (row.method !== "check") return null;
  const ref = typeof row.reference_number === "string" ? row.reference_number.trim() : "";
  if (!looksLikeCheckNumber(ref)) return null;
  const llc = typeof row.llc_id === "string" ? row.llc_id.trim() : "";
  const date = typeof row.payment_date === "string" ? row.payment_date.trim() : "";
  if (!llc || !date) return null;
  return `${llc}|${ref}|${date}`;
}

/**
 * Assemble normalized candidates into selectable CARDS. Rows that share a
 * non-null check_group_id collapse into ONE group card (selected/deselected as a
 * unit). Physical-check payment rows (method 'check', check-number-shaped
 * reference) with a null check_group_id that share a derivable
 * (llc_id, reference_number, payment_date) triple with at least one OTHER such
 * row in the pool collapse into ONE *derived* group card — see derivedGroupKey.
 * Everything else renders as its own single card. Group order follows first
 * appearance in the input; members keep input order.
 *
 * A derived group is marked `derived: true` (real groups carry `derived: false`
 * and a `groupId`) so the UI can label it as inferred rather than recorded.
 * Nothing is written back: the underlying rows stay as imported, and a
 * reconcile of a derived group passes its member payment ids to the RPC exactly
 * as a real group does.
 *
 * Each card exposes a stable `key`, its `total`, and the `paymentIds`/`pniIds`
 * it contributes so the caller can sum a selection and split it into the RPC's
 * two id arrays without re-deriving anything.
 *
 * @param {Array} candidates  Output of normalizeCandidate.
 * @returns {Array} cards
 */
export function groupReconcileCandidates(candidates) {
  const list = candidates || [];

  // First pass: how many unlinked, ungrouped payment rows share each derivable
  // triple. A triple seen only once never becomes a group.
  const tripleCounts = new Map();
  for (const c of list) {
    const k = derivedGroupKey(c);
    if (k) tripleCounts.set(k, (tripleCounts.get(k) || 0) + 1);
  }

  const groupCards = new Map();
  const cards = [];

  const newGroupCard = ({ key, groupId, derived, ref }) => ({
    type: "group",
    key,
    groupId,
    derived,
    ref,
    total: 0,
    members: [],
    paymentIds: [],
    pniIds: [],
    paymentCount: 0,
    pniCount: 0,
  });

  const addMember = (card, c) => {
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
  };

  for (const c of list) {
    if (c.checkGroupId) {
      const mapKey = `group:${c.checkGroupId}`;
      let card = groupCards.get(mapKey);
      if (!card) {
        card = newGroupCard({ key: mapKey, groupId: c.checkGroupId, derived: false, ref: null });
        groupCards.set(mapKey, card);
        cards.push(card);
      }
      addMember(card, c);
      continue;
    }

    const triple = derivedGroupKey(c);
    if (triple && tripleCounts.get(triple) >= 2) {
      const mapKey = `derived:${triple}`;
      let card = groupCards.get(mapKey);
      if (!card) {
        card = newGroupCard({
          key: mapKey,
          groupId: null,
          derived: true,
          ref: (c.row?.reference_number || "").trim() || c.ref,
        });
        groupCards.set(mapKey, card);
        cards.push(card);
      }
      addMember(card, c);
      continue;
    }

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
 *   cash_not_deposited = false    — the PNI check was cashed and the cash kept;
 *                                   it posts to the resident's PNI ledger but
 *                                   will NEVER appear as a bank deposit, so it
 *                                   must never be offered as a match candidate
 *                                   (same exclusion cash-not-deposited payments
 *                                   already get). Also catches legacy NULLs.
 */
export function isLivePniDeposit(row) {
  if (!row) return false;
  return (
    row.txn_type === "deposit" &&
    !row.bank_transaction_id &&
    !row.written_off_at &&
    !row.voided_at &&
    !row.deleted_at &&
    !row.cash_not_deposited
  );
}

/**
 * LLC scope for a PNI candidate, matching the scope the payment candidates
 * already use (deposit.llc_id, cleared by the "All LLCs" toggle).
 *
 * pni_transaction.llc_id is the same `LLC-NNNN` text code as
 * bank_transaction.llc_id. When a scope is set, a row is offered ONLY if its
 * LLC equals the scope. A row with no LLC is NOT a wildcard: it cannot be
 * attributed to a company, so it must not be selectable for reconciliation at
 * all — reconciling it would link money of unknown (possibly another company's)
 * ownership to this company's bank deposit. That is exactly what happened on
 * the live data: a Legacy Lane (LLC-0006) resident's PNI reimbursement written
 * with a NULL llc_id was offered on an Abundant Peace (LLC-0002) deposit,
 * wearing a "no LLC" badge that read as a harmless annotation.
 *
 * (The earlier rule kept NULL rows visible because most live rows were NULL at
 * the time. Every live row now carries an llc_id — backfilled from
 * resident.llc_id and stamped on every insert path since — and the database
 * refuses a live NULL, so there is no longer anything to keep.)
 *
 * Turning on "All LLCs" drops the scope entirely, exactly as it does for
 * payments; only then can an unattributed row appear, and it still shows the
 * "no LLC" badge.
 *
 * @param {object} row          Raw pni_transaction row.
 * @param {string|undefined} scopedLlcId  undefined => no scoping (All LLCs).
 */
export function pniMatchesLlcScope(row, scopedLlcId) {
  if (!scopedLlcId) return true;
  const rowLlc = typeof row?.llc_id === "string" ? row.llc_id.trim() : "";
  return rowLlc !== "" && rowLlc === scopedLlcId;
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

// ── Relevance scoring ───────────────────────────────────────────────────────
//
// The reconcile picker used to compute a score and then throw it away: the card
// list sorted newest-first, so opening Reconcile on a $270.43 deposit dated
// 2026-03-16 (Golden Heritage) presented 156 candidate rows led by 2026-07
// payments, with the one correct row — a $270.43 PNI reimbursement for William
// Echols dated 2026-03-16, the only row in that LLC at that amount — far down
// the list. That is the same defect that was fixed for invoice candidates in
// #625; here the number finally drives the order.
//
// The terms below keep the ORIGINAL three (exact amount, check#/ref match, and
// the 0–14 day deposited-after window) untouched — the dialog still renders its
// badges off exactly those booleans — and add two that separate a 156-row pool:
//
//   −1/day  proximity  uncapped penalty on |deposit date − row date|, so a
//                      four-month-old row falls below a same-week row even when
//                      neither amount is exact
//   +15     subAmount  the row is SMALLER than the deposit, so it could be one
//                      part of a multi-row sum (no subset-sum here — separate build)

/** Weight table, exported so the dialog and the tests read one source. */
export const RECONCILE_WEIGHTS = Object.freeze({
  exactAmount: 100,
  checkMatch: 50,
  datedWindow: 20,   // minus one per day of gap inside the window
  nearWindow: 8,     // partial credit just outside it, minus one per day
  subAmount: 15,
  perDay: 1,         // uncapped proximity penalty
});

/** Score at (and above) which a card may be offered as the single best match. */
export const BEST_MATCH_MIN_SCORE = 100;

/** A best match must beat every other card by MORE than this many points. */
export const BEST_MATCH_MARGIN = 40;

/** Default "near this date" narrowing window, in days either side of the deposit. */
export const NEAR_DATE_DAYS = 45;

// ── unambiguousMatch ────────────────────────────────────────────────────────
//
// A second, independent way for a card to be THE answer, shared by the dialog's
// best-match callout and the "Ready to reconcile" batch. It is defined in terms
// of amount and date only — never the score — so it cannot drift when weights
// are tuned:
//
//   exactly ONE card matches the deposit amount (within $0.005) with an
//   absolute date gap of <= UNAMBIGUOUS_NEAR_DAYS, AND every OTHER card at that
//   amount sits >= UNAMBIGUOUS_CLEAR_DAYS away.
//
// A competing same-amount card anywhere in between (3–13 days) is a real tie
// and a human must look. This is what the score-margin route missed on the
// live $571.50 deposit (2026-07-27, Golden Heritage): the same-day card scored
// ~120 and a 17-day-early card ~83 — a 37-point gap, three under the margin —
// so no callout rendered even though the answer was never in doubt.

/** Absolute day gap at or under which a same-amount card counts as "right there". */
export const UNAMBIGUOUS_NEAR_DAYS = 2;

/** Every OTHER same-amount card must be at least this many days away. */
export const UNAMBIGUOUS_CLEAR_DAYS = 14;

function dayGapBetween(depositDate, rowDate) {
  if (!depositDate || !rowDate) return null;
  try {
    const a = parseISO(String(depositDate));
    const b = parseISO(String(rowDate));
    if (Number.isNaN(a.getTime()) || Number.isNaN(b.getTime())) return null;
    return differenceInCalendarDays(a, b);
  } catch {
    return null;
  }
}

/**
 * Score ONE candidate — a lone payment/PNI row OR a whole check group — against
 * the deposit. Callers pass the row's money-facing fields so a group can be
 * scored off its TOTAL rather than off an arbitrary member, letting a grouped
 * card compete with a single row on the same footing.
 *
 * dayGap is positive when the bank deposit lands AFTER the row's date, which is
 * the expected check workflow (post on arrival, deposit a few days later).
 *
 * @param {{amount: number, ref: (string|null), date: (string|null)}} row
 * @param {object} deposit  bank_transaction row (amount, check_number, transaction_date).
 */
export function scoreReconcileRow({ amount, ref, date } = {}, deposit) {
  const depAmt = Math.abs(Number(deposit?.amount) || 0);
  const rowAmt = Math.abs(Number(amount) || 0);
  const exactAmount = Math.abs(rowAmt - depAmt) < CENTS;

  const depRef = (deposit?.check_number || "").trim();
  const rowRef = (ref || "").trim();
  const checkMatch = !!depRef && !!rowRef && depRef.toLowerCase() === rowRef.toLowerCase();

  const dayGap = dayGapBetween(deposit?.transaction_date, date);
  const datedWindow = dayGap !== null && dayGap >= 0 && dayGap <= 14;

  // Smaller than the deposit => it could be one part of an exact sum. A row
  // LARGER than the deposit can never be, on its own or with anything added.
  const subAmount = !exactAmount && depAmt > 0 && rowAmt < depAmt - CENTS;

  let score = 0;
  if (exactAmount) score += RECONCILE_WEIGHTS.exactAmount;
  if (checkMatch) score += RECONCILE_WEIGHTS.checkMatch;
  if (datedWindow) {
    score += RECONCILE_WEIGHTS.datedWindow - Math.min(RECONCILE_WEIGHTS.datedWindow, Math.abs(dayGap));
  } else if (dayGap !== null) {
    score += Math.max(0, RECONCILE_WEIGHTS.nearWindow - Math.min(RECONCILE_WEIGHTS.nearWindow, Math.abs(dayGap)));
  }
  if (subAmount) score += RECONCILE_WEIGHTS.subAmount;
  // Uncapped, applied last: distance in time is the strongest single signal
  // across a pool this size, and nothing above it may mask a four-month gap.
  if (dayGap !== null) score -= RECONCILE_WEIGHTS.perDay * Math.abs(dayGap);

  return { score, exactAmount, checkMatch, dayGap, datedWindow, subAmount };
}

/**
 * The date a CARD competes on: its newest member date (payments carry
 * payment_date, PNI rows transaction_date). Empty string when unknown, matching
 * the dialog's original cardDate helper.
 */
export function reconcileCardDate(card) {
  return (card?.members || []).reduce((acc, m) => {
    const d = (m.kind === "payment" ? m.row?.payment_date : m.row?.transaction_date) || "";
    return d > acc ? d : acc;
  }, "");
}

/** Score a whole card off its TOTAL and its newest member date. */
export function scoreReconcileCard(card, deposit) {
  return scoreReconcileRow(
    { amount: card?.total, ref: card?.ref, date: reconcileCardDate(card) || null },
    deposit,
  );
}

/**
 * Rank cards for display: score DESC, then the smallest absolute date gap, then
 * the newest date as a final tiebreak.
 *
 * @returns {Array<{ card: object, score: number, dayGap: (number|null), exactAmount: boolean,
 *                   checkMatch: boolean, datedWindow: boolean, subAmount: boolean, date: string }>}
 */
export function rankReconcileCards(cards = [], deposit) {
  return (cards || [])
    .map(card => ({ card, date: reconcileCardDate(card), ...scoreReconcileCard(card, deposit) }))
    .sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      const ga = a.dayGap === null ? Infinity : Math.abs(a.dayGap);
      const gb = b.dayGap === null ? Infinity : Math.abs(b.dayGap);
      if (ga !== gb) return ga - gb;              // closest in time first
      if (a.date !== b.date) return a.date < b.date ? 1 : -1;  // then newest
      return b.card.total - a.card.total;
    });
}

/**
 * The ONE card confident enough to surface as "Best match", or null.
 *
 * Two independent routes qualify a card; either is enough:
 *
 *   1. SCORE MARGIN (bestReconcileCardByScore, unchanged): exactly one card at
 *      or above BEST_MATCH_MIN_SCORE, AND a clear gap of more than
 *      BEST_MATCH_MARGIN points to every other card.
 *   2. UNAMBIGUOUS MATCH (unambiguousReconcileCard): the only same-amount card
 *      within UNAMBIGUOUS_NEAR_DAYS, with every other same-amount card at least
 *      UNAMBIGUOUS_CLEAR_DAYS away.
 *
 * Neither threshold is lowered by the other. Two plausible candidates produce
 * NO callout: ambiguity is safe, a confident wrong answer is not. The callout
 * is a pre-check, never a submit.
 *
 * @param {Array} ranked  Output of rankReconcileCards.
 */
export function bestReconcileCard(ranked = []) {
  return bestReconcileCardByScore(ranked) || unambiguousReconcileCard(ranked);
}

/**
 * The ORIGINAL score-margin route, unchanged: exactly one card at or above
 * BEST_MATCH_MIN_SCORE, beating every other card by more than BEST_MATCH_MARGIN.
 * Exported so a caller can tell which route produced the callout.
 */
export function bestReconcileCardByScore(ranked = []) {
  const rows = ranked || [];
  const strong = rows.filter(r => r.score >= BEST_MATCH_MIN_SCORE);
  if (strong.length !== 1) return null;
  const best = strong[0];
  const beatsField = rows.every(r => r === best || best.score - r.score > BEST_MATCH_MARGIN);
  return beatsField ? best : null;
}

/**
 * unambiguousMatch — the ONE card that is the deposit's answer on amount and
 * date alone, or null. See the rule above UNAMBIGUOUS_NEAR_DAYS.
 *
 * Works over the output of rankReconcileCards, so a group card is judged on
 * its GROUP total and its newest member date, exactly as it is scored.
 *
 *   - A card with no usable date can never be near; and because its gap is
 *     unknown it also fails the ">= 14 days away" clearance, so it BLOCKS —
 *     unknown is not the same as far.
 *   - A card flagged `flags.periodMismatch` (an invoice-candidate flag; reconcile
 *     cards do not carry it today, but a caller may decorate one) can never be
 *     the unambiguous match. It still counts as a competitor.
 *
 * @param {Array} ranked  Output of rankReconcileCards.
 */
export function unambiguousReconcileCard(ranked = []) {
  const sameAmount = (ranked || []).filter(r => r?.exactAmount);
  if (sameAmount.length === 0) return null;
  const gapOf = (r) => (typeof r.dayGap === "number" && !Number.isNaN(r.dayGap) ? Math.abs(r.dayGap) : null);
  const near = sameAmount.filter(r => { const g = gapOf(r); return g !== null && g <= UNAMBIGUOUS_NEAR_DAYS; });
  if (near.length !== 1) return null;
  const best = near[0];
  if (best.flags?.periodMismatch || best.card?.flags?.periodMismatch) return null;
  const clear = sameAmount.every(r => {
    if (r === best) return true;
    const g = gapOf(r);
    return g !== null && g >= UNAMBIGUOUS_CLEAR_DAYS;
  });
  return clear ? best : null;
}

/**
 * Is a card within `days` of the deposit date? A card with no usable date is
 * kept — there is no evidence on which to narrow it away.
 */
export function isNearDepositDate(card, deposit, days = NEAR_DATE_DAYS) {
  const gap = dayGapBetween(deposit?.transaction_date, reconcileCardDate(card) || null);
  return gap === null || Math.abs(gap) <= days;
}

/**
 * Is a card's total no larger than the deposit? A larger card can never be part
 * of an exact sum, so it is narrowed away by default (never removed).
 *
 * The tolerance is isExactSum's PENNY, not the half-cent used for badge-grade
 * "exact amount" comparisons: a card a fraction over the deposit still satisfies
 * the reconcile gate, so narrowing it out of sight would hide a row the operator
 * could legitimately submit.
 */
export function isAtMostDeposit(card, deposit, tolerance = 0.01) {
  const depAmt = Math.abs(Number(deposit?.amount) || 0);
  return (Number(card?.total) || 0) <= depAmt + tolerance;
}
