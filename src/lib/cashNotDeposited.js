/**
 * Shared constants + helpers for the "Cash — not deposited" payment flag.
 *
 * A cash-not-deposited payment is a real payment (it settles the resident's
 * invoice) whose cash was taken/kept and will NEVER appear as a bank deposit, so
 * it is excluded from bank reconciliation / deposit matching and tracked for
 * owner-draw vs 1099 disposition. The three columns on accounting_payment are
 * cash_not_deposited (bool), cash_taken_by (text), cash_disposition
 * ('owner_draw' | '1099').
 *
 * CUSTODY vs ALLOCATION — these are two different questions and the UI keeps
 * them apart:
 *   • "Cash taken by" (cash_taken_by) = who physically took the cash. A plain
 *     name. It says nothing about whose owner-draw / 1099 bucket the money ends
 *     up in — one person routinely takes cash for a split that pays two people.
 *   • Allocation (payment_allocation rows) = the split itself. Written by the
 *     apply_cash_allocation() RPC off cash_allocation_rule when the flag is set,
 *     and editable per payment (which flips the rows to source='manual' and
 *     stops auto-recompute for that payment).
 *
 * TWO SOURCES, ONE SPLIT. pni_transaction carries the identical three columns
 * and gets the identical split: a cash-not-deposited PNI deposit is allocated by
 * apply_cash_allocation_pni() into the SAME payment_allocation table (keyed by
 * pni_transaction_id instead of payment_id) off the SAME cash_allocation_rule
 * set, so both land in the same owner-draw / 1099 totals in v_payout_summary.
 * Everything in this module is therefore source-agnostic — previewAllocation()
 * previews a PNI deposit exactly as it previews a payment.
 */

// "Cash taken by" choices — CUSTODY only, so the labels are plain names with no
// "(owner draw)" / "(1099)" suffix; that is allocation, and it lives in the
// Allocation section. `disposition` is retained because accounting_payment
// still carries the legacy cash_disposition column (the per-home report reads
// it); it is the custodian's default bucket, not the split.
// The envelope choice stores exactly this text in cash_taken_by, with the same
// '1099' disposition "Other…" uses — so saving it writes the same columns an
// "Other…" entry of this text would. Picking it is what raises the pickup tasks
// (src/lib/cashEnvelopePickup.js). Payment dialogs only; PNI hides it.
export const ENVELOPE_CASH_TAKEN_BY = "Placed in envelope for pickup later (MJ)";

export const CASHED_BY_OPTIONS = [
  { value: "mark", label: "Mark LaBella", name: "Mark LaBella", disposition: "owner_draw" },
  { value: "javier", label: "Javier Castro", name: "Javier Castro", disposition: "1099" },
  { value: "envelope", label: ENVELOPE_CASH_TAKEN_BY, name: ENVELOPE_CASH_TAKEN_BY, disposition: "1099" },
  { value: "other", label: "Other…", name: null, disposition: "1099" },
];

// The PNI dialog's list: the envelope pickup flow is for payments only.
export const PNI_CASHED_BY_OPTIONS = CASHED_BY_OPTIONS.filter((o) => o.value !== "envelope");

/**
 * The two custody columns a "Cash taken by" choice writes. Shared by Post
 * Payment and Edit Payment so the envelope choice and an "Other…" entry of the
 * same text are provably the same write.
 * @returns {{ cashTakenBy: string|null, cashDisposition: string|null }}
 */
export function cashCustodyFromChoice(cashNotDeposited, choice, otherText, options = CASHED_BY_OPTIONS) {
  if (!cashNotDeposited) return { cashTakenBy: null, cashDisposition: null };
  const opt = options.find((o) => o.value === choice) || null;
  return {
    cashTakenBy: choice === "other" ? ((otherText || "").trim() || null) : (opt?.name || null),
    cashDisposition: opt?.disposition || null,
  };
}

// Friendly label for a stored disposition / payout_type value.
export function cashDispositionLabel(disposition) {
  if (disposition === "owner_draw") return "Owner Draw";
  if (disposition === "1099") return "1099";
  return "—";
}

// payout_type on payment_allocation uses the same vocabulary as
// cash_disposition, so the label helper is shared under a clearer name.
export const payoutTypeLabel = cashDispositionLabel;

// payout_class buckets used by v_payout_summary.
export const PAYOUT_CLASS_OPTIONS = [
  { value: "A", label: "Class A — Staff payouts" },
  { value: "B", label: "Class B — Cash allocations" },
];

/**
 * Reverse a stored payment's cash fields back into the picker's UI state so an
 * already-tagged payment re-opens with the right "Cash taken by" choice
 * selected.
 * @returns {{ choice: string, other: string }}
 */
export function deriveCashedByChoice(payment, options = CASHED_BY_OPTIONS) {
  if (!payment?.cash_not_deposited) return { choice: "", other: "" };
  const name = payment.cash_taken_by || "";
  const match = options.find((o) => o.name && o.name === name);
  if (match) return { choice: match.value, other: "" };
  return { choice: "other", other: name };
}

// ── Allocation split ────────────────────────────────────────────────────────

const CENT = 0.005; // half-cent tolerance for "do these totals match?"

/** True when the allocation rows add up to the payment amount, to the cent. */
export function allocationBalances(rows, amount) {
  const total = (rows || []).reduce((s, r) => s + (Number(r.amount) || 0), 0);
  return Math.abs(total - (Number(amount) || 0)) < CENT;
}

/** Sum of an allocation row list, rounded to cents. */
export function allocationTotal(rows) {
  return Math.round((rows || []).reduce((s, r) => s + (Number(r.amount) || 0), 0) * 100) / 100;
}

/**
 * Client-side preview of the split the apply_cash_allocation() RPC will write.
 *
 * This MIRRORS the SQL exactly — floor to whole cents per rule, then hand the
 * leftover pennies out one each by largest fractional remainder, ties broken by
 * sort_order ascending. Both apply_cash_allocation() and its PNI sibling
 * apply_cash_allocation_pni() use that identical arithmetic. It exists so a
 * dialog can show the split BEFORE the source row exists (nothing to run the
 * trigger against yet); the database remains the source of truth once saved.
 *
 * @param {number} amount  payment / PNI deposit amount in dollars
 * @param {Array}  rules   active cash_allocation_rule rows
 * @returns {Array} [{ recipient_name, recipient_staff_id, amount, pct,
 *                     payout_type, payout_class, source:'auto', rule_id }]
 */
export function previewAllocation(amount, rules) {
  const amt = Number(amount) || 0;
  const active = (rules || []).filter((r) => r.active !== false && Number(r.pct) > 0);
  if (amt <= 0 || active.length === 0) return [];

  const cents = Math.round(amt * 100);
  const withBase = active.map((r) => {
    const exact = (cents * Number(r.pct)) / 100;
    const base = Math.floor(exact);
    return { rule: r, base, frac: exact - base };
  });

  const leftover = cents - withBase.reduce((s, x) => s + x.base, 0);
  // Largest remainder first; ties go to the lower sort_order, then by name — the
  // same ORDER BY the SQL window uses, so preview and DB agree penny for penny.
  const order = [...withBase].sort(
    (a, b) =>
      b.frac - a.frac ||
      (a.rule.sort_order ?? 0) - (b.rule.sort_order ?? 0) ||
      String(a.rule.recipient_name).localeCompare(String(b.rule.recipient_name)),
  );
  order.forEach((x, i) => { x.extra = i < leftover ? 1 : 0; });

  return withBase.map((x) => ({
    recipient_name: x.rule.recipient_name,
    recipient_staff_id: x.rule.recipient_staff_id || null,
    amount: (x.base + (x.extra || 0)) / 100,
    pct: Number(x.rule.pct),
    payout_type: x.rule.payout_type,
    payout_class: x.rule.payout_class || "B",
    source: "auto",
    rule_id: x.rule.id || null,
  }));
}

/** One-line summary of a row's split, for the report's "Allocated to" column. */
export function summarizeAllocation(rows) {
  if (!rows || rows.length === 0) return "";
  return rows
    .map((r) => `${r.recipient_name} $${Number(r.amount || 0).toFixed(2)}`)
    .join(" · ");
}
