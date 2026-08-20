// Bed-lease "Payment history" — structured display rows for BedLeaseDetail.
//
// A payout payment is written by the `record_bed_lease_payout` Postgres
// function, which stamps every obligation the check covered with
// `payout_payment_id`. Those obligations — not the free-text memo — are the
// source of truth for WHO the payout was for and WHICH service months it
// covered, so the Resident and Month(s) columns are derived from them.
//
// The memo is a fallback only: legacy payments recorded before the link
// existed, and error rows where no obligation was ever attached, have nothing
// to derive from and would otherwise render as a row of em dashes.
//
// Read-only: no writes, no fetching — pure derivation over rows the page
// already loaded.

import { monthIndexOf } from "@/lib/bedLeasePayoutsDue";

/**
 * Render month indexes (year*12+month) as a compact list: "Apr, May 2026".
 * The year is printed once, after the last month that belongs to it, so a
 * payout spanning a year boundary still reads correctly ("Dec 2025, Jan 2026").
 */
export function formatMonthList(idxs) {
  const sorted = [...new Set((idxs || []).filter(i => i != null))].sort((a, b) => a - b);
  if (sorted.length === 0) return "—";
  return sorted
    .map((idx, i) => {
      const year = Math.floor(idx / 12);
      const month = new Date(year, idx % 12, 1).toLocaleDateString("en-US", { month: "short" });
      const nextYear = i + 1 < sorted.length ? Math.floor(sorted[i + 1] / 12) : null;
      // Same year as the next entry → hold the year back and print it there.
      return nextYear === year ? month : `${month} ${year}`;
    })
    .join(", ");
}

/**
 * Build the Date | Resident | Month(s) | Amount | Status rows.
 *
 * @param {Array} payments    bed_lease_payout_payment rows for this home
 * @param {Array} obligations bed_lease_payout_obligation rows for this home
 * @param {Object} opts
 * @param {(residentId:string)=>string} opts.residentNameFor resolves moved-out
 *        residents too — obligations outlive a resident's placement here.
 * @returns {Array} rows, newest send_date first (blank dates last)
 */
export function buildPayoutPaymentRows(payments, obligations, opts = {}) {
  const residentNameFor = opts.residentNameFor || (() => "—");

  // payout_payment_id → the obligations that payment settled.
  const byPayment = new Map();
  for (const o of obligations || []) {
    if (!o?.payout_payment_id) continue;
    const key = String(o.payout_payment_id);
    const list = byPayment.get(key);
    if (list) list.push(o);
    else byPayment.set(key, [o]);
  }

  const rows = (payments || []).map(p => {
    const linked = p?.id != null ? byPayment.get(String(p.id)) || [] : [];

    // One payout is normally one resident × N months, but a hand-written row
    // could span residents — name them all rather than silently showing one.
    const names = [...new Set(linked.map(o => o.resident_id).filter(Boolean).map(residentNameFor))]
      .filter(Boolean)
      .sort((a, b) => String(a).localeCompare(String(b)));

    const monthIdxs = linked.map(o => monthIndexOf(o.service_month)).filter(i => i != null);
    const memo = (p?.memo || "").trim();

    return {
      id: p?.id,
      sendDate: p?.send_date || "",
      amount: Number(p?.amount) || 0,
      status: p?.status || "",
      // counts === false means the payment is excluded from paid-to-date; the
      // row is dimmed rather than hidden.
      counts: p?.counts,
      notes: (p?.notes || "").trim(),
      memo,
      hasObligations: linked.length > 0,
      obligationCount: linked.length,
      residentLabel: names.length === 0
        ? "—"
        : names.length === 1
          ? names[0]
          : `${names[0]} +${names.length - 1} more`,
      residentTitle: names.join(", "),
      monthIdxs,
      monthsLabel: formatMonthList(monthIdxs),
    };
  });

  // send_date descending; null/blank dates sort to the end.
  return rows.sort((a, b) => {
    if (!a.sendDate && !b.sendDate) return 0;
    if (!a.sendDate) return 1;
    if (!b.sendDate) return -1;
    return b.sendDate.localeCompare(a.sendDate);
  });
}
