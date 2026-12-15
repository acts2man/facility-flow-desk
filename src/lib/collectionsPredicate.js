/**
 * collectionsPredicate — the SINGLE source of truth for "is this invoice
 * included in collections / outstanding-AR?".
 *
 * Three copies of this predicate previously lived inline in:
 *   - src/lib/syncCollectionBalanceFromInvoices.js
 *   - src/components/collections/CollectionCaseInvoiceList.jsx
 *   - src/pages/FinanceReports.jsx
 * They are now all routed through isCollectibleInvoice().
 *
 * BEHAVIOR GUARANTEE: for every invoice that has NO collections hold, this
 * returns EXACTLY the same result as the original predicate:
 *
 *   ["open","overdue"].includes(i.status) && (i.balance||0) > 0 && i.invoice_type !== "credit_memo"
 *
 * The ONLY additional behavior: an invoice under an active collections hold
 * (collections_hold_until set AND >= today) is excluded. This suppresses an
 * invoice with funds in transit (e.g. an intercompany transfer) from
 * collections until the hold date passes — after which it reappears
 * automatically with no scheduler, because the predicate stops excluding it.
 */

/** Local calendar today as 'YYYY-MM-DD' (matches Postgres `date` text form). */
export function todayISO() {
  const d = new Date();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${d.getFullYear()}-${m}-${day}`;
}

/**
 * True when the invoice is under an active collections hold (funds in
 * transit, e.g. an intercompany transfer). Display-only helper: it changes
 * no status or balance.
 * @param {object} invoice  AccountingInvoice row
 * @param {string} [today]  reference date 'YYYY-MM-DD'
 */
export function isInvoiceOnCollectionsHold(invoice, today = todayISO()) {
  const holdUntil = invoice?.collections_hold_until;
  return !!holdUntil && String(holdUntil) >= today;
}

/**
 * @param {object} invoice  AccountingInvoice row
 * @param {string} [today]  reference date 'YYYY-MM-DD' (defaults to local today)
 * @returns {boolean}
 */
export function isCollectibleInvoice(invoice, today = todayISO()) {
  if (!invoice) return false;

  // Original predicate — unchanged.
  const base =
    ["open", "overdue"].includes(invoice.status) &&
    (invoice.balance || 0) > 0 &&
    invoice.invoice_type !== "credit_memo";
  if (!base) return false;

  // Additional exclusion: active collections hold (funds in transit).
  // Date columns come back as 'YYYY-MM-DD' strings, so lexical >= is correct.
  if (isInvoiceOnCollectionsHold(invoice, today)) return false;

  return true;
}
