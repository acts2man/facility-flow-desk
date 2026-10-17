/**
 * Pure helpers behind the Cash Not Deposited per Home report
 * (src/pages/CashNotDepositedReport.jsx). Kept out of the page so the row
 * shape, the filters, the two headline numbers and the CSV columns can be
 * tested without rendering it. Read-only: nothing here writes anything.
 */
import { summarizeAllocation } from "@/lib/cashNotDeposited";

// Which table a row came from. "PNI" is the only one worth calling out, but both
// are labeled so the CSV is unambiguous.
export const sourceLabel = (src) => (src === "pni" ? "PNI" : "Payment");

/**
 * ONE row shape for both sources so every filter, grouping, total and CSV cell
 * is source-agnostic. Live-row exclusions differ per table and are applied
 * here: payments drop is_soft_deleted; PNI drops voided / deleted / written-off
 * rows and anything that is not a deposit.
 */
export function toReportRows(rawPayments, rawPni) {
  const paymentRows = (rawPayments || [])
    .filter(p => !p.is_soft_deleted)
    .map(p => ({
      id: p.id,
      source: "payment",
      date: p.payment_date || "",
      llc_id: p.llc_id || null,
      facility_id: p.facility_id || null,
      resident_id: p.resident_id || null,
      amount: Number(p.amount || 0),
      cash_taken_by: p.cash_taken_by || "",
      reference_number: p.reference_number || "",
      notes: p.notes || "",
    }));
  const pniRows = (rawPni || [])
    .filter(t => t.txn_type === "deposit" && !t.voided_at && !t.deleted_at && !t.written_off_at)
    .map(t => ({
      id: t.id,
      source: "pni",
      date: t.transaction_date || "",
      llc_id: t.llc_id || null,
      // pni_transaction carries no facility_id — these group as "No home".
      facility_id: null,
      resident_id: t.resident_id || null,
      amount: Number(t.amount || 0),
      cash_taken_by: t.cash_taken_by || "",
      reference_number: t.reference_number || "",
      notes: t.notes || "",
    }));
  return [...paymentRows, ...pniRows];
}

/**
 * source row id -> its allocation rows, sorted for a stable "Allocated to"
 * string. payment_allocation carries exactly one parent — payment_id for a
 * payment split, pni_transaction_id for a PNI one (enforced by
 * payment_allocation_one_parent_check) — so keying on whichever is set indexes
 * both sources into one map.
 */
export function indexAllocations(allocations) {
  const m = new Map();
  for (const a of allocations || []) {
    const key = a.payment_id || a.pni_transaction_id;
    if (!key) continue;
    if (!m.has(key)) m.set(key, []);
    m.get(key).push(a);
  }
  for (const rows of m.values()) {
    rows.sort((x, y) => String(x.recipient_name).localeCompare(String(y.recipient_name)));
  }
  return m;
}

/**
 * Apply the report's filters. The "Allocated to" filter matches a row when ANY
 * of its split rows names the recipient — "show me every row Javier is on", not
 * "rows only Javier is on".
 */
export function filterReportRows(rows, { dateFrom, dateTo, llcFilter = "all", recipientFilter = "all" } = {}, allocBySource = new Map()) {
  return (rows || []).filter(r => {
    const d = r.date || "";
    if (!d) return false;
    if (dateFrom && d < dateFrom) return false;
    if (dateTo && d > dateTo) return false;
    if (llcFilter !== "all" && r.llc_id !== llcFilter) return false;
    if (recipientFilter !== "all") {
      const allocRows = allocBySource.get(r.id) || [];
      if (!allocRows.some(a => a.recipient_name === recipientFilter)) return false;
    }
    return true;
  });
}

/** The two headline numbers: Entries (n PNI) and Total cash not deposited. */
export function reportTotals(rows) {
  const list = rows || [];
  return {
    count: list.length,
    pniCount: list.filter(r => r.source === "pni").length,
    total: list.reduce((s, r) => s + Number(r.amount || 0), 0),
  };
}

export const CND_CSV_HEADERS = [
  "LLC", "Home", "Resident", "Source", "Date", "Amount",
  "Cash Taken By", "Allocated To", "Reference / Check #", "Notes",
];

/** One CSV line, in CND_CSV_HEADERS order. */
export function cndCsvRow(r, { llc, home, resident, allocRows = [] }) {
  return [
    llc,
    home,
    resident,
    sourceLabel(r.source),
    r.date || "",
    Number(r.amount || 0).toFixed(2),
    r.cash_taken_by || "",
    summarizeAllocation(allocRows),
    r.reference_number || "",
    r.notes || "",
  ];
}
