/**
 * depositNextStep — pure, framework-free classification of what an OPEN deposit
 * on the Deposit Matching queue most likely needs next. Display + filtering
 * only; it never drives a write, never opens a dialog, and never changes what
 * the Reconcile / Match / Code / Ready-to-reconcile paths do. It is a HINT that
 * lets the operator see which of a long queue are actionable and filter to them.
 *
 * The four values, in priority order (the FIRST that holds wins):
 *
 *   RECONCILE  — an unlinked accounting_payment OR a live PNI deposit row exists
 *                at the same amount, in the same llc_id, within 14 days. The
 *                money is already posted; the deposit just needs linking. This
 *                is computed off the SAME candidate pool the Ready-to-reconcile
 *                planner uses (unlinked payments + live PNI deposits, all LLCs),
 *                so it never issues a per-row query.
 *   MATCH      — no such payment, but an open/overdue AR invoice in the same LLC
 *                has a balance equal to the deposit amount. The payment has NOT
 *                been entered; Match to Invoice would create it.
 *   CODE       — the bank description matches a refund / micro-deposit pattern
 *                (PURCHASE RETURN, REFUND, or ACCTVERIFY). Not a resident
 *                payment — book it as income or a refund.
 *   RESEARCH   — none of the above. Nothing is recorded anywhere that this
 *                deposit lines up with; it needs source documents.
 *
 * This is a weaker signal than the Reconcile dialog's own ranking (which scores
 * check groups, references and ambiguity): here a single same-amount, same-LLC,
 * near-date row is enough to say "there is something to link". The dialog stays
 * the authority on WHAT to link; this only says the door is worth opening.
 *
 * Kept dependency-light (only date-fns + the one shared PNI guard) so the
 * matching math is unit-testable in isolation.
 */

import { differenceInCalendarDays, parseISO } from "date-fns";
import { isLivePniDeposit } from "@/lib/reconcileGrouping";

// Half-cent tolerance, matching reconcileGrouping.js / checkGroupPosting.js.
const CENTS = 0.005;

/** Same-amount candidate must sit within this many days of the deposit date. */
export const RECONCILE_WINDOW_DAYS = 14;

export const NEXT_STEP = Object.freeze({
  RECONCILE: "reconcile",
  MATCH: "match",
  CODE: "code",
  RESEARCH: "research",
});

export const NEXT_STEP_LABELS = Object.freeze({
  [NEXT_STEP.RECONCILE]: "Reconcile",
  [NEXT_STEP.MATCH]: "Match to invoice",
  [NEXT_STEP.CODE]: "Code",
  [NEXT_STEP.RESEARCH]: "Needs research",
});

/** Priority / display order for the filter dropdown and the count labels. */
export const NEXT_STEP_ORDER = Object.freeze([
  NEXT_STEP.RECONCILE,
  NEXT_STEP.MATCH,
  NEXT_STEP.CODE,
  NEXT_STEP.RESEARCH,
]);

/**
 * Descriptions a human should CODE rather than match: vendor refunds
 * ("PURCHASE RETURN", "REFUND") and MasterCare account-verification
 * micro-deposits ("ACCTVERIFY"). Case-insensitive; PURCHASE and RETURN may be
 * separated by any run of whitespace.
 */
export const CODE_DESCRIPTION_RE = /PURCHASE\s*RETURN|REFUND|ACCTVERIFY/i;

function centsOf(n) {
  return Math.round(Math.abs(Number(n) || 0) * 100);
}

// Index key: an LLC scope AND an amount, both required. A blank LLC yields null
// so a deposit with no company is never matched against anything — the Reconcile
// dialog scopes to the deposit's LLC, and Match derives LLC from the invoice, so
// there is no correct match without one.
function llcAmountKey(llc, amount) {
  const l = typeof llc === "string" ? llc.trim() : "";
  if (!l) return null;
  return `${l}|${centsOf(amount)}`;
}

function toDate(value) {
  if (!value) return null;
  try {
    const d = parseISO(String(value));
    return Number.isNaN(d.getTime()) ? null : d;
  } catch {
    return null;
  }
}

/**
 * Index the reconcile candidate pool by (llc_id, amount) -> [candidate dates].
 * Applies the SAME per-row guards the Reconcile dialog applies to its default
 * (scoped) view: an unlinked, not-soft-deleted, not-cash-not-deposited payment,
 * or a live PNI deposit (isLivePniDeposit). Rows with no date are dropped — a
 * "within 14 days" test cannot pass without one.
 *
 * @param {object} pool { payments: [...], pniTransactions: [...] }
 * @returns {Map<string, string[]>}
 */
export function buildReconcileIndex({ payments = [], pniTransactions = [] } = {}) {
  const index = new Map();
  const add = (llc, amount, date) => {
    const key = llcAmountKey(llc, amount);
    if (!key || !date) return;
    if (!index.has(key)) index.set(key, []);
    index.get(key).push(date);
  };
  for (const p of payments || []) {
    if (!p || p.is_soft_deleted || p.cash_not_deposited || p.bank_transaction_id) continue;
    add(p.llc_id, p.amount, p.payment_date);
  }
  for (const t of pniTransactions || []) {
    if (!isLivePniDeposit(t)) continue;
    add(t.llc_id, t.amount, t.transaction_date);
  }
  return index;
}

/**
 * Does the pool hold a same-amount, same-LLC candidate within RECONCILE_WINDOW_DAYS
 * of the deposit? A deposit with no LLC or no date can never qualify.
 */
export function depositHasReconcileCandidate(deposit, reconcileIndex) {
  if (!reconcileIndex) return false;
  const key = llcAmountKey(deposit?.llc_id, deposit?.amount);
  if (!key) return false;
  const dates = reconcileIndex.get(key);
  if (!dates || dates.length === 0) return false;
  const depDate = toDate(deposit?.transaction_date);
  if (!depDate) return false;
  return dates.some((d) => {
    const rowDate = toDate(d);
    if (!rowDate) return false;
    return Math.abs(differenceInCalendarDays(depDate, rowDate)) <= RECONCILE_WINDOW_DAYS;
  });
}

/**
 * Index the open/overdue invoice pool as a Set of (llc_id, balance) keys. Only
 * open/overdue invoices with a non-zero balance are kept — a paid invoice can
 * never be the thing a deposit pays.
 *
 * @param {Array} invoices  accounting_invoice rows.
 * @returns {Set<string>}
 */
export function buildInvoiceBalanceIndex(invoices = []) {
  const index = new Set();
  for (const inv of invoices || []) {
    if (!inv) continue;
    if (inv.status !== "open" && inv.status !== "overdue") continue;
    const balance = Math.abs(Number(inv.balance) || 0);
    if (balance <= CENTS) continue;
    const key = llcAmountKey(inv.llc_id, balance);
    if (key) index.add(key);
  }
  return index;
}

/** Is there an open/overdue invoice in this LLC whose balance equals the deposit? */
export function depositHasInvoiceMatch(deposit, invoiceIndex) {
  if (!invoiceIndex) return false;
  const key = llcAmountKey(deposit?.llc_id, deposit?.amount);
  return !!key && invoiceIndex.has(key);
}

/** Does the bank description read like a refund / micro-deposit to be coded? */
export function isCodeDeposit(deposit) {
  return CODE_DESCRIPTION_RE.test(String(deposit?.description || ""));
}

/**
 * The single next-step value for a deposit, applying the priority order. The
 * caller supplies the two prebuilt indices so this stays O(1) per deposit — no
 * per-row query, no per-row scan of the pool.
 *
 * @param {object} deposit
 * @param {object} indices { reconcileIndex: Map, invoiceIndex: Set }
 * @returns {string} one of NEXT_STEP.*
 */
export function computeNextStep(deposit, { reconcileIndex, invoiceIndex } = {}) {
  if (depositHasReconcileCandidate(deposit, reconcileIndex)) return NEXT_STEP.RECONCILE;
  if (depositHasInvoiceMatch(deposit, invoiceIndex)) return NEXT_STEP.MATCH;
  if (isCodeDeposit(deposit)) return NEXT_STEP.CODE;
  return NEXT_STEP.RESEARCH;
}

/** An empty count bucket, one entry per next-step value. */
export function emptyNextStepCounts() {
  return NEXT_STEP_ORDER.reduce((acc, k) => { acc[k] = 0; return acc; }, {});
}
