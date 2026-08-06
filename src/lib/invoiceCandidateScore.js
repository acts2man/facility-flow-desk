/**
 * invoiceCandidateScore — rank OPEN INVOICES against a bank deposit so the
 * deposit-matching operator is shown *who this money is for* instead of an
 * unguided list of every resident in the building.
 *
 * Deliberately mirrors the shape of scoreCandidate() in DepositMatching.jsx
 * (`{ score, flags }`, flags rendering as badges), with one hard difference:
 * **this score drives sort order.** scoreCandidate's return value is computed
 * and then thrown away — displayCards sorts by date instead — which is exactly
 * the failure this module exists to avoid.
 *
 * Kept framework-free (no React, no base44) so the ranking math is unit-testable
 * in isolation, like reconcileGrouping.js next door.
 *
 * Weights:
 *   +100  exact   |invoice.balance − deposit.amount| < $0.005
 *   +40   close   within 1% of the deposit amount (only when not exact)
 *   +30   payer   the invoice's PayerAlias name appears in the deposit's
 *                 description / vendor_name
 *   +20   period  the deposit lands inside the invoice's service window,
 *                 extended 45 days for payer lag
 *   +10   llc     invoice.llc_id === deposit.llc_id
 *   −150  periodMismatch  the invoice's period starts MORE than 45 days AFTER
 *                 the deposit — money cannot pay a period that had not begun
 *
 * WHY THE PENALTY EXISTS AND WHY IT IS BIGGER THAN THE EXACT-AMOUNT BONUS:
 * bank deposits run Jan–Jun 2026 while the OPEN invoices are concentrated in
 * May–Aug 2026 (earlier months are largely status='paid' already). Rents recur
 * at identical amounts, so the +100 exact-balance weight alone made a JANUARY
 * deposit rank an AUGUST invoice first — with an "exact amount" badge, and
 * pre-selected by soleStrongCandidate. Confirmed live: a $2,000 deposit dated
 * 2026-01-05 auto-highlighted invoice LLC0001-INV-2026-0066 for period
 * 2026-08-01 → 2026-08-31. Posting that credits January cash to an August
 * invoice. The penalty must therefore be able to drive the score NEGATIVE so a
 * perfect-amount future invoice can never outrank a merely plausible one.
 * Mismatched rows stay in the list and stay selectable — genuine prepayments
 * exist — they just sort below everything else and can never be auto-selected.
 */

import { addDays, differenceInCalendarDays, parseISO } from "date-fns";
import { payerBrandLabel } from "@/lib/payerCanonical";

const CENTS = 0.005;        // half-cent tolerance, matching reconcileGrouping.js
const CLOSE_PCT = 0.01;     // "close" = within 1% of the deposit
const PERIOD_LAG_DAYS = 45; // payers routinely remit well after the period ends

/**
 * How far AHEAD of the deposit an invoice's period may start before the pairing
 * is treated as a mismatch. 45 days tolerates a legitimate prepayment of next
 * month's rent (and a period_start that is really an invoice-issue date on
 * legacy rows) without tolerating the Jan-deposit/Aug-invoice case above.
 * Exported so the dialog's copy and soleStrongCandidate speak of one threshold.
 */
export const PERIOD_MISMATCH_GRACE_DAYS = 45;

/** Penalty applied when the grace window is exceeded. See the note above. */
export const PERIOD_MISMATCH_PENALTY = 150;

export const CANDIDATE_WEIGHTS = Object.freeze({
  exact: 100,
  close: 40,
  payer: 30,
  period: 20,
  llc: 10,
});

function amt(v) {
  return Math.abs(Number(v) || 0);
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

// Escape a needle for use inside a RegExp.
function escapeRe(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Does `haystack` contain `needle` as a whole token? A plain includes() would
 * let a 3-letter alias like "ILS" match inside "BILLS" / "UTILS"; requiring a
 * non-alphanumeric boundary on each side keeps the short aliases honest.
 */
function containsToken(haystack, needle) {
  const n = String(needle || "").trim();
  if (n.length < 2) return false;
  return new RegExp(`(^|[^a-z0-9])${escapeRe(n.toLowerCase())}([^a-z0-9]|$)`, "i").test(haystack);
}

/**
 * The strings that would plausibly identify this payer in a bank memo line.
 * The raw alias ("MasterCare Long-Term") rarely appears verbatim, and the
 * canonical is snake_case, so both are also offered in a de-punctuated form
 * alongside the short brand label ("MasterCare") the memo actually carries.
 */
function payerNeedles(alias) {
  if (!alias) return [];
  const raw = [alias.alias, alias.canonical, payerBrandLabel(alias)];
  const out = new Set();
  for (const s of raw) {
    const base = String(s || "").trim();
    if (!base) continue;
    out.add(base);
    // "mastercare_long_term" -> "mastercare long term";
    // "Private Pay (Resident's Portion)" -> "Private Pay"
    const cleaned = base
      .replace(/\s*\(.*?\)\s*/g, " ")
      .replace(/[_-]+/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    if (cleaned) out.add(cleaned);
    const firstWord = cleaned.split(" ")[0];
    if (firstWord && firstWord.length >= 4) out.add(firstWord);
  }
  return [...out].filter(s => s.length >= 2);
}

/**
 * Score ONE open invoice as a candidate for ONE deposit.
 *
 * @param {object} invoice          accounting_invoice row (balance, llc_id, payer_alias_id,
 *                                  period_start, period_end, date).
 * @param {object} deposit          bank_transaction row (amount, llc_id, transaction_date,
 *                                  description, vendor_name).
 * @param {object} payerAliasById   { [payer_alias_id]: PayerAlias }
 * @returns {{ score: number, daysEarly: (number|null),
 *             flags: { exact: boolean, close: boolean, payer: boolean,
 *                      period: boolean, llc: boolean, periodMismatch: boolean } }}
 */
export function scoreInvoiceCandidate(invoice, deposit, payerAliasById = {}) {
  const depAmt = amt(deposit?.amount);
  const balance = amt(invoice?.balance);

  const exact = depAmt > 0 && Math.abs(balance - depAmt) < CENTS;
  const close = !exact && depAmt > 0 && Math.abs(balance - depAmt) <= depAmt * CLOSE_PCT;

  // ── payer: alias name visible in the deposit memo / vendor ────────────────
  const haystack = `${deposit?.description || ""} ${deposit?.vendor_name || ""}`.toLowerCase();
  const alias = payerAliasById?.[invoice?.payer_alias_id] || null;
  const payer = !!haystack.trim() && payerNeedles(alias).some(n => containsToken(haystack, n));

  // ── period: deposit lands in [period_start, period_end + 45d] ─────────────
  // period_start is nullable on legacy/manual invoices; invoice.date stands in
  // for it, and period_end falls back to whichever start we ended up with.
  const startSrc = invoice?.period_start || invoice?.date || null;
  const endSrc = invoice?.period_end || startSrc;
  const start = toDate(startSrc);
  const end = toDate(endSrc);
  const txn = toDate(deposit?.transaction_date);
  const period =
    !!start && !!end && !!txn &&
    differenceInCalendarDays(txn, start) >= 0 &&
    differenceInCalendarDays(addDays(end, PERIOD_LAG_DAYS), txn) >= 0;

  // ── periodMismatch: the invoice's period had not started yet ──────────────
  // The anchor is period_start, falling back to invoice.date — the SAME anchor
  // the period term uses, so the two terms can never disagree about which date
  // the invoice's service window begins on. daysEarly > 0 means the deposit
  // predates that anchor; past the grace window it is a mismatch.
  const daysEarly = start && txn ? differenceInCalendarDays(start, txn) : null;
  const periodMismatch = daysEarly !== null && daysEarly > PERIOD_MISMATCH_GRACE_DAYS;

  // ── llc: same finance entity (CLAUDE.md §3 rule 3 — llc_id is canonical) ──
  const llc = !!invoice?.llc_id && !!deposit?.llc_id && invoice.llc_id === deposit.llc_id;

  let score = 0;
  if (exact) score += CANDIDATE_WEIGHTS.exact;
  if (close) score += CANDIDATE_WEIGHTS.close;
  if (payer) score += CANDIDATE_WEIGHTS.payer;
  if (period) score += CANDIDATE_WEIGHTS.period;
  if (llc) score += CANDIDATE_WEIGHTS.llc;
  // Applied LAST and deliberately larger than every positive weight combined
  // could offset: a mismatched row lands below zero, i.e. below every
  // in-window candidate, however perfect its amount.
  if (periodMismatch) score -= PERIOD_MISMATCH_PENALTY;

  return { score, daysEarly, flags: { exact, close, payer, period, llc, periodMismatch } };
}

/** The score at (and above) which a row is treated as a one-click answer. */
export const STRONG_CANDIDATE_SCORE = CANDIDATE_WEIGHTS.exact;

/**
 * Score every invoice and return them ranked: score DESC, then invoice date ASC
 * (oldest first) so equally-scored rows pay down the oldest debt first.
 *
 * Period-mismatched invoices are RANKED, NOT REMOVED. A genuine prepayment does
 * happen, so the operator must still be able to reach one; the −150 penalty just
 * puts every mismatch below every in-window candidate.
 *
 * @returns {Array<{ invoice: object, score: number, daysEarly: (number|null), flags: object }>}
 */
export function rankInvoiceCandidates(invoices = [], deposit, payerAliasById = {}) {
  return (invoices || [])
    .map(invoice => ({ invoice, ...scoreInvoiceCandidate(invoice, deposit, payerAliasById) }))
    .sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      const da = a.invoice?.date || "";
      const db = b.invoice?.date || "";
      if (da !== db) return da < db ? -1 : 1; // oldest invoice first
      return String(a.invoice?.number || "").localeCompare(String(b.invoice?.number || ""));
    });
}

/**
 * The single row to auto-highlight, or null. Only fires when exactly ONE
 * candidate reaches the strong threshold — an ambiguous field of equal
 * top-scorers must stay unhighlighted so the operator actually chooses.
 * Highlighting is a pre-selection, never a submit.
 *
 * A period-mismatched row is NEVER returned, whatever it scores. The penalty
 * already pushes it below zero, so this is belt-and-braces — but the rule is
 * the point, not the arithmetic: ambiguity is safe, a confident wrong answer
 * (January cash pre-selected onto an August invoice) is not.
 *
 * @param {Array} ranked  Output of rankInvoiceCandidates.
 */
export function soleStrongCandidate(ranked = []) {
  const strong = (ranked || []).filter(
    r => r.score >= STRONG_CANDIDATE_SCORE && !r.flags?.periodMismatch,
  );
  return strong.length === 1 ? strong[0] : null;
}
