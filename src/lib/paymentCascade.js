/**
 * paymentCascade — reading `accounting_payment.cascaded_from_payment_id`.
 *
 * WHAT THE DATABASE ALREADY DOES
 * When a payment exceeds the invoice it was posted to, the remainder is applied
 * to that resident's oldest unpaid invoices for the same payer, oldest first.
 * `cascade_payment_to_oldest()` writes one child `accounting_payment` row per
 * invoice it credits, each carrying `cascaded_from_payment_id` pointing back at
 * the payment the money actually came in as.
 *
 * Nothing on the client performs a cascade, decides where the remainder goes,
 * or may write `cascaded_from_payment_id`. This module only reads it.
 *
 * ⚠️ THE DEPOSIT STILL RECONCILES TO ONE FIGURE.
 * A $650 cheque that clears a $600 invoice and puts $50 against an older one is
 * $650 received, not $700. The parent row and its children are the SAME money
 * seen twice — once as it arrived, once as it was applied. Every screen that
 * shows both must say so, or a reconciler will hunt a deposit that never
 * existed. That sentence is `CASCADE_SAME_MONEY_NOTE`, and it exists here so no
 * screen has to invent its own wording for it.
 */

/** The one sentence every cascade display has to carry. */
export const CASCADE_SAME_MONEY_NOTE =
  "Same money, applied across invoices — not an additional payment received.";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/**
 * "Oct 3" from a plain 'YYYY-MM-DD' calendar date.
 *
 * Parsed by hand rather than through `new Date()`: `payment_date` is a DATE
 * column, and `new Date("2026-10-03")` is UTC midnight, which renders as Oct 2
 * in Pacific. The same off-by-one this codebase bans everywhere else.
 */
export function shortPaymentDate(value) {
  const s = String(value || "").slice(0, 10);
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (!m) return s || null;
  const month = MONTHS[Number(m[2]) - 1];
  if (!month) return s;
  return `${month} ${Number(m[3])}`;
}

function money(n) {
  return `$${(Number(n) || 0).toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

/** True where this row was created by the cascade rather than posted by hand. */
export function isCascadedRow(payment) {
  return !!payment?.cascaded_from_payment_id;
}

/**
 * "Applied from the payment received on Oct 3" — what a cascaded row IS.
 *
 * No figure: since migration 20261216104500 a parent row keeps only what stayed
 * on its own invoice (its children carry the rest), so the parent's amount is no
 * longer the amount received. Older parents still carry the full amount. Rather
 * than print a number that is right for one kind and wrong for the other, the
 * label names the date only; the parent row's own line shows its figures.
 */
export function cascadeFromLabel(parent) {
  if (!parent) return "Applied from an earlier payment";
  const when = shortPaymentDate(parent.payment_date);
  return `Applied from the payment received${when ? ` on ${when}` : " earlier"}`;
}

/**
 * Where a parent payment's remainder went, as a summary. Null where nothing
 * cascaded — most payments clear one invoice and stop there.
 */
export function cascadeToSummary(children = []) {
  const rows = (children || []).filter((c) => c && !c.is_soft_deleted);
  if (rows.length === 0) return null;
  const total = Math.round(rows.reduce((s, c) => s + (Number(c.amount) || 0), 0) * 100) / 100;
  return {
    count: rows.length,
    total,
    text: `${money(total)} more from this payment was applied to ${rows.length} older invoice${
      rows.length === 1 ? "" : "s"
    }`,
  };
}

/** Index cascaded children by the payment they came from. */
export function groupCascadeChildren(payments = []) {
  const byParent = {};
  for (const p of payments || []) {
    if (!p?.cascaded_from_payment_id) continue;
    if (p.is_soft_deleted) continue;
    (byParent[p.cascaded_from_payment_id] ||= []).push(p);
  }
  return byParent;
}

/** The distinct parent ids referenced by a set of rows. */
export function cascadeParentIds(payments = []) {
  return Array.from(
    new Set((payments || []).map((p) => p?.cascaded_from_payment_id).filter(Boolean))
  );
}

/**
 * The anchor id a cascade link points at.
 *
 * Both the parent and its children render in the resident's Payment History, so
 * a cascaded row can link to the payment it came from and land on it. The id is
 * stamped on every payment row that renders, not only on parents, so a link in
 * either direction resolves.
 */
export function paymentAnchorId(paymentId) {
  return `payment-${paymentId}`;
}

/** A link to a payment inside a resident's billing tab. */
export function paymentAnchorHref(residentId, paymentId) {
  if (!residentId || !paymentId) return null;
  return `/residents/${residentId}?tab=billing#${paymentAnchorId(paymentId)}`;
}
