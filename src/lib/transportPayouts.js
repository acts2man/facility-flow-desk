// Transportation driver payouts (Phase 4): pay periods and the preview.
//
// The pay-period rule lives in ONE place in the database —
// public.transport_payout_period(date), migration
// 20261021035125_transportation_payouts_phase4.sql — and is mirrored here so
// the page can group rides without a round trip. transportPayouts.test.js runs
// the same cases as supabase/tests/transportation_rides/04_phase4_payouts.sql.
//
//   rides on the 1st–15th  → paid the 20th   (period "opens" the 16th)
//   rides on the 16th–end  → paid the 5th of next month (period "opens" the 1st)
//
// A ride shows on the page as soon as its appointment date is today or earlier,
// even while its period's available_on is still in the future, so it can be
// paid right away. Rides dated after today wait in `upcoming` (the database
// refuses to pay a ride that has not happened yet). available_on is kept as
// returned by transportPayoutPeriod(); it no longer hides rides.
//
// Payout dates follow the APPOINTMENT date only. Only LLC-paid and
// Resident/RP-backbill rides are payable (payout_status 'unpaid' / 'paid');
// MotiveCare and "pays the company directly" rides are logged but excluded.
// The preview is built when the page opens — there is no scheduler.

const pad = (n) => String(n).padStart(2, "0");
const iso = (y, m, d) => `${y}-${pad(m)}-${pad(d)}`;
const lastDay = (y, m) => new Date(Date.UTC(y, m, 0)).getUTCDate(); // m is 1-based

/** { period_start, period_end, available_on, pay_on } for a 'YYYY-MM-DD' date, or null. */
export function transportPayoutPeriod(dateStr) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr || "");
  if (!m) return null;
  const y = Number(m[1]), mo = Number(m[2]), d = Number(m[3]);
  const ny = mo === 12 ? y + 1 : y;
  const nm = mo === 12 ? 1 : mo + 1;
  if (d <= 15) {
    return { period_start: iso(y, mo, 1), period_end: iso(y, mo, 15), available_on: iso(y, mo, 16), pay_on: iso(y, mo, 20) };
  }
  return {
    period_start: iso(y, mo, 16),
    period_end: iso(y, mo, lastDay(y, mo)),
    available_on: iso(ny, nm, 1),
    pay_on: iso(ny, nm, 5),
  };
}

const money = (n) => Math.round(Number(n || 0) * 100) / 100;

/**
 * Build the preview from ride rows.
 *
 * @param {Array<object>} rides  resident_transportation rows with a driver
 * @param {string} today         'YYYY-MM-DD' (Pacific — pass todayLA())
 * @returns {{
 *   periods: Array<{ key, period_start, period_end, available_on, pay_on,
 *                    llcs: Array<{ llc_id, drivers: Array<{ key, vendor_id, driver_id, driver_name,
 *                                  unpaid: object[], paid: object[], unpaid_total, paid_total }>,
 *                              unpaid_total, paid_total }>,
 *                    unpaid_total }>,
 *   upcoming: Array<{ key, period_start, period_end, available_on, pay_on, count, total }>,
 *   payerNotSet: object[],
 * }}
 * `periods` holds rides dated today or earlier (appointment_date <= today),
 * whether or not the period's available_on has passed; `upcoming` summarises
 * unpaid rides dated after today. Rides with no payer are listed apart:
 * they cannot be paid until the payer is chosen.
 */
export function buildPayoutPreview(rides = [], today, driverName = () => "") {
  const periods = new Map();
  const upcoming = new Map();
  const payerNotSet = [];

  for (const r of rides) {
    // payout_status is computed in Postgres: cancelled rides read 'excluded'
    // unless already paid, so no separate status check is needed here.
    if (r?.payout_status === "payer_not_set") { payerNotSet.push(r); continue; }
    if (!r?.driver_id) continue;
    if (r.payout_status !== "unpaid" && r.payout_status !== "paid") continue;
    const p = transportPayoutPeriod(r.appointment_date);
    if (!p) continue;
    const key = p.period_start;

    if (r.appointment_date > today) {
      if (r.payout_status !== "unpaid") continue;
      const u = upcoming.get(key) || { key, ...p, count: 0, total: 0 };
      u.count += 1; u.total = money(u.total + Number(r.ride_total || 0));
      upcoming.set(key, u);
      continue;
    }

    const per = periods.get(key) || { key, ...p, llcs: new Map(), unpaid_total: 0 };
    const llcKey = r.llc_id || "—";
    const llc = per.llcs.get(llcKey) || { llc_id: r.llc_id || null, drivers: new Map(), unpaid_total: 0, paid_total: 0 };
    const dKey = `${r.vendor_id || "novendor"}|${r.driver_id}`;
    const drv = llc.drivers.get(dKey) || {
      key: dKey, vendor_id: r.vendor_id || null, driver_id: r.driver_id,
      driver_name: driverName(r) || "Driver", unpaid: [], paid: [], unpaid_total: 0, paid_total: 0,
    };
    const amt = Number(r.ride_total || 0);
    if (r.payout_status === "unpaid") {
      drv.unpaid.push(r); drv.unpaid_total = money(drv.unpaid_total + amt);
      llc.unpaid_total = money(llc.unpaid_total + amt); per.unpaid_total = money(per.unpaid_total + amt);
    } else {
      drv.paid.push(r); drv.paid_total = money(drv.paid_total + amt);
      llc.paid_total = money(llc.paid_total + amt);
    }
    llc.drivers.set(dKey, drv);
    per.llcs.set(llcKey, llc);
    periods.set(key, per);
  }

  const byDate = (a, b) => (a.appointment_date || "").localeCompare(b.appointment_date || "");
  const out = [...periods.values()]
    .sort((a, b) => b.period_start.localeCompare(a.period_start))
    .map((per) => ({
      ...per,
      llcs: [...per.llcs.values()]
        .sort((a, b) => String(a.llc_id).localeCompare(String(b.llc_id)))
        .map((l) => ({
          ...l,
          drivers: [...l.drivers.values()]
            .map((d) => ({ ...d, unpaid: d.unpaid.sort(byDate), paid: d.paid.sort(byDate) }))
            .sort((a, b) => a.driver_name.localeCompare(b.driver_name)),
        })),
    }));

  return {
    periods: out,
    upcoming: [...upcoming.values()].sort((a, b) => a.period_start.localeCompare(b.period_start)),
    payerNotSet: payerNotSet.sort(byDate),
  };
}

/** Allocation preview for a selection: { llc: $ to 240, backbill: $ to 960 }. */
export function payoutCategorySplit(rides = []) {
  let llc = 0, backbill = 0;
  for (const r of rides) {
    if (r.who_pays === "llc") llc += Number(r.ride_total || 0);
    else backbill += Number(r.ride_total || 0);
  }
  return { llc: money(llc), backbill: money(backbill) };
}

export const PAYOUT_METHODS = [
  { value: "check", label: "Check" },
  { value: "ach",   label: "ACH" },
  { value: "zelle", label: "Zelle" },
];
