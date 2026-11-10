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

// Bucket MC invoices by (resident_id, month-of-period_start) — the per-resident
// granularity the ledger export needs (mcByMonth collapses residents together).
// `monthOf` maps a date to the caller's month-index space so keys line up with
// the payout obligations. Key format: `${resident_id}|${monthIdx}`. Invoices with
// a null resident_id or an unparseable period_start are skipped.
// Returns Map<key, { billed, paid, owes }>.
export function mcByResidentMonth(invoices, monthOf) {
  const buckets = new Map();
  for (const inv of invoices || []) {
    if (inv?.resident_id == null) continue;
    const idx = monthOf(inv?.period_start);
    if (idx == null) continue;
    const key = `${inv.resident_id}|${idx}`;
    const b = buckets.get(key) || { billed: 0, paid: 0, owes: 0 };
    b.billed += Number(inv?.total) || 0;
    b.paid += Number(inv?.amount_paid) || 0;
    b.owes += Number(inv?.balance) || 0;
    buckets.set(key, b);
  }
  return buckets;
}

// Collapse a date-ish value to a year*12+month integer, parsed from the YYYY-MM
// prefix so it is timezone-safe; null on unparseable input. Mirrors the
// `monthIndex` helper on BedLeasePayoutDashboard/BedLeaseDetail so the month keys
// line up across the MC-invoice and payout-obligation sides.
function monthOfDate(val) {
  const s = String(val ?? "");
  const m = /^(\d{4})-(\d{2})/.exec(s);
  if (m) return Number(m[1]) * 12 + (Number(m[2]) - 1);
  const d = new Date(val);
  return Number.isNaN(d.getTime()) ? null : d.getFullYear() * 12 + d.getMonth();
}

// Matched per-resident-month margin — the honest MasterCare margin.
//
// The blunt all-time "SUM(MC billed) − SUM(payouts owed)" is distorted two ways:
//   (a) payout months MasterCare hasn't invoiced yet inflate the payout side, and
//   (b) Room & Board / Private Pay residents carry payouts but bring in no MC
//       revenue, so they drag the margin down against revenue they never earned.
//
// matchedMargin fixes both by INNER-joining the two sides on (resident_id, month):
//   - MC invoices bucketed per (resident_id, month-of-period_start) → summed total.
//   - Payout obligations bucketed per (resident_id, service_month) → summed
//     amount_owed.
//   - Only (resident, month) pairs present on BOTH sides contribute. A payout with
//     no matching MC invoice (R&B/PP, or a not-yet-invoiced month) is excluded, and
//     an MC invoice with no matching payout is excluded too.
//
// Returns { mcBilled, payoutOwed, margin, marginPct, matchedMonths }. marginPct is
// margin/mcBilled*100, and is 0 when no months match (mcBilled === 0).
export function matchedMargin(invoices, obligations) {
  const key = (residentId, idx) => `${residentId}|${idx}`;

  // MC billed per (resident_id, month).
  const mcBuckets = new Map();
  for (const inv of invoices || []) {
    if (inv?.resident_id == null) continue;
    const idx = monthOfDate(inv?.period_start);
    if (idx == null) continue;
    const k = key(inv.resident_id, idx);
    mcBuckets.set(k, (mcBuckets.get(k) || 0) + (Number(inv?.total) || 0));
  }

  // Payout owed per (resident_id, service_month).
  const payoutBuckets = new Map();
  for (const o of obligations || []) {
    if (o?.resident_id == null) continue;
    const idx = monthOfDate(o?.service_month);
    if (idx == null) continue;
    const k = key(o.resident_id, idx);
    payoutBuckets.set(k, (payoutBuckets.get(k) || 0) + (Number(o?.amount_owed) || 0));
  }

  // INNER join on the shared key.
  let mcBilled = 0;
  let payoutOwed = 0;
  let matchedMonths = 0;
  for (const [k, billed] of mcBuckets) {
    if (!payoutBuckets.has(k)) continue;
    mcBilled += billed;
    payoutOwed += payoutBuckets.get(k);
    matchedMonths += 1;
  }

  const margin = mcBilled - payoutOwed;
  const marginPct = mcBilled ? (margin / mcBilled) * 100 : 0;
  return { mcBilled, payoutOwed, margin, marginPct, matchedMonths };
}

// ── Ready-to-pay queue ──────────────────────────────────────────────────────
//
// Derived live on every render — there is no stored "ready" status, no trigger,
// and nothing here writes. A resident-month is "MC-cleared" when MasterCare has
// FULLY paid us for it: across that (resident_id, month-of-period_start)'s MC
// invoices,
//   SUM(balance) === 0  AND  SUM(amount_paid) > 0.
//
// Returns Set<`${resident_id}|${monthIdx}`>. Used both by the queue (which rows
// are ready) and by the dashboard grid (cell colors), so the two can never
// disagree about what "cleared" means.
export function mcClearedKeys(invoices) {
  const agg = new Map();
  for (const inv of invoices || []) {
    if (inv?.resident_id == null) continue;
    const idx = monthOfDate(inv?.period_start);
    if (idx == null) continue;
    const k = `${inv.resident_id}|${idx}`;
    const a = agg.get(k) || { paid: 0, balance: 0 };
    a.paid += Number(inv?.amount_paid) || 0;
    a.balance += Number(inv?.balance) || 0;
    agg.set(k, a);
  }
  const cleared = new Set();
  for (const [k, a] of agg) {
    if (a.balance === 0 && a.paid > 0) cleared.add(k);
  }
  return cleared;
}

/**
 * Build the "Ready to Pay" queue: every UNPAID payout obligation
 * (status not paid / cancelled), grouped home → resident → month, each month tagged with
 * whether MasterCare has cleared it.
 *
 * Deliberately NOT filtered by resident status or by service month: a resident
 * who has moved out (or was never placed) still has real money owed for the
 * months they were here, and those are exactly the rows that get forgotten.
 * `isDischarged` only TAGS them — it never drops them. Future ("prepaid")
 * months are kept for the same reason; the caller decides how to label them.
 *
 * Obligations with no resident_id are skipped — they cannot be grouped under a
 * resident, and the record_bed_lease_payout RPC requires one.
 *
 * Read-only. Paying goes through RecordPayoutModal → record_bed_lease_payout.
 *
 * @param {Array} invoices    live bed-lease MC invoices (see liveMcInvoices)
 * @param {Array} obligations bed_lease_payout_obligation rows
 * @param {Object} opts
 * @param {(facilityId:string)=>string} opts.homeNameFor
 * @param {(residentId:string)=>string} opts.residentNameFor
 * @param {(residentId:string)=>boolean} opts.isDischarged
 * @param {Array|Set} opts.dismissedObligationIds  paid this session, hide ahead of the refetch
 * @returns {{
 *   homes: Array<{ facility_id, home, residents: Array<{
 *     resident_id, name, discharged,
 *     months: Array<{ obligation_id, service_month, monthIdx, amount, cleared }>,
 *     readyTotal, unpaidTotal, readyCount
 *   }>, readyTotal, unpaidTotal }>,
 *   readyTotal: number, unpaidTotal: number, clearedKeys: Set<string>
 * }}
 */
export function buildPayoutQueue(invoices, obligations, opts = {}) {
  const { homeNameFor, residentNameFor, isDischarged } = opts;
  const dismissed = new Set([...(opts.dismissedObligationIds || [])].map(String));
  const clearedKeys = mcClearedKeys(invoices);

  const byFacility = new Map();
  let readyTotal = 0;
  let unpaidTotal = 0;

  for (const o of obligations || []) {
    if (!o || o.status === "paid" || o.status === "cancelled" || o.resident_id == null) continue;
    if (o.id != null && dismissed.has(String(o.id))) continue;

    const idx = monthOfDate(o.service_month);
    const cleared = idx != null && clearedKeys.has(`${o.resident_id}|${idx}`);
    const amount = Number(o.amount_owed) || 0;

    const fid = o.facility_id ?? null;
    let home = byFacility.get(fid);
    if (!home) {
      home = {
        facility_id: fid,
        home: homeNameFor ? homeNameFor(fid) : (fid ?? "Unknown home"),
        residents: new Map(),
        readyTotal: 0,
        unpaidTotal: 0,
      };
      byFacility.set(fid, home);
    }

    let res = home.residents.get(o.resident_id);
    if (!res) {
      res = {
        resident_id: o.resident_id,
        name: residentNameFor ? residentNameFor(o.resident_id) : String(o.resident_id),
        discharged: isDischarged ? !!isDischarged(o.resident_id) : false,
        months: [],
        readyTotal: 0,
        unpaidTotal: 0,
        readyCount: 0,
      };
      home.residents.set(o.resident_id, res);
    }

    res.months.push({
      obligation_id: o.id,
      service_month: o.service_month,
      monthIdx: idx,
      amount,
      cleared,
      status: o.status,
      notes: o.notes ?? null,
    });
    res.unpaidTotal += amount;
    home.unpaidTotal += amount;
    unpaidTotal += amount;
    if (cleared) {
      res.readyTotal += amount;
      res.readyCount += 1;
      home.readyTotal += amount;
      readyTotal += amount;
    }
  }

  // Homes alphabetical; residents alphabetical; months chronological (a month
  // that will not parse sorts last rather than to 1970).
  const homes = [...byFacility.values()]
    .map((h) => ({
      ...h,
      residents: [...h.residents.values()]
        .map((r) => ({
          ...r,
          months: r.months
            .slice()
            .sort((a, b) => (a.monthIdx ?? Infinity) - (b.monthIdx ?? Infinity)),
        }))
        .sort((a, b) => String(a.name || "").localeCompare(String(b.name || ""))),
    }))
    .sort((a, b) => String(a.home || "").localeCompare(String(b.home || "")));

  return { homes, readyTotal, unpaidTotal, clearedKeys };
}
