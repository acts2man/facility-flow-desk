// Bed-lease MasterCare invoice model — real accounting_invoice data that backs
// the Bed Lease Payout Dashboard's MasterCare summary cards and each home's
// MasterCare section on BedLeaseDetail.
//
// READ-ONLY. Nothing here creates or mutates accounting_invoice rows — the
// dashboards only sum billed / paid / balance over the bed-lease MasterCare
// subset. The subset is:
//
//   accounting_invoice WHERE llc_id = 'LLC-0013'
//     AND COALESCE(is_soft_deleted, false) = false
//     AND payer_alias_id IN (Recuperative, Long-Term/Wrapped)
//
// The soft-delete predicate is applied in JS (liveMcInvoices) rather than in the
// Supabase filter on purpose: PostgREST `.neq(is_soft_deleted, true)` would drop
// rows where the column is NULL, but COALESCE(...,false)=false must KEEP those.

// LLC whose MasterCare invoices belong to the bed-lease program.
export const BED_LEASE_LLC_ID = "LLC-0013";

// The two MasterCare payer aliases billed under the bed-lease program.
export const MC_PAYER_ALIAS_IDS = [
  "4ed10c09-bb96-4097-a3a7-c1602e15a875", // MasterCare Recuperative
  "70391de7-21d5-4c81-b4b4-7f87b6a7b02b", // MasterCare Long-Term / Wrapped
];

// Base44/Supabase-adapter filter object for the bed-lease MasterCare invoices.
// Pass `extra` (e.g. { facility_id }) to scope the query to a single home.
export function mcInvoiceFilter(extra = {}) {
  return {
    llc_id: BED_LEASE_LLC_ID,
    payer_alias_id: { $in: MC_PAYER_ALIAS_IDS },
    ...extra,
  };
}

// Keep only live rows: COALESCE(is_soft_deleted, false) = false — i.e. drop rows
// explicitly flagged deleted, keep NULL/false/undefined.
export function liveMcInvoices(rows) {
  return (rows || []).filter((inv) => !inv?.is_soft_deleted);
}

// Sum the sacred trio across a set of MC invoices.
//   billed = SUM(total)        — MasterCare billed
//   paid   = SUM(amount_paid)  — MasterCare paid us
//   owes   = SUM(balance)      — MasterCare still owes us
export function sumMc(invoices) {
  let billed = 0;
  let paid = 0;
  let owes = 0;
  for (const inv of invoices || []) {
    billed += Number(inv?.total) || 0;
    paid += Number(inv?.amount_paid) || 0;
    owes += Number(inv?.balance) || 0;
  }
  return { billed, paid, owes };
}

// Bucket MC invoices by the month of `period_start` (date_trunc month). An
// invoice whose period spans a month boundary is attributed wholly to the month
// of its period_start. `monthOf` maps a date to the caller's month-index space
// (year*12+month) so the returned buckets line up with the page's payout rows.
// Returns Map<monthIdx, { billed, paid, owes }>; invoices with an unparseable
// period_start are skipped.
export function mcByMonth(invoices, monthOf) {
  const buckets = new Map();
  for (const inv of invoices || []) {
    const idx = monthOf(inv?.period_start);
    if (idx == null) continue;
    const b = buckets.get(idx) || { billed: 0, paid: 0, owes: 0 };
    b.billed += Number(inv?.total) || 0;
    b.paid += Number(inv?.amount_paid) || 0;
    b.owes += Number(inv?.balance) || 0;
    buckets.set(idx, b);
  }
  return buckets;
}
