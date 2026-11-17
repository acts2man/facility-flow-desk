// Transportation driver payouts (Phase 4): the "due now" list.
//
// The pay-period rule lives in ONE place in the database —
// public.transport_payout_period(date), migration
// 20261021035125_transportation_payouts_phase4.sql — and is mirrored here so
// the page can group rides without a round trip. transportPayouts.test.js runs
// the same cases as supabase/tests/transportation_rides/04_phase4_payouts.sql.
//
// The page is a plain "due now" list: every unpaid ride dated today or earlier
// is owed and can be paid. It shows no pay periods or pay-on dates, and the
// period's available_on never hides a ride. transportPayoutPeriod() stays only
// because the database function mirrors it. Rides dated after today wait in
// `upcoming` (the database refuses to pay a ride that has not happened yet).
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
 * The company that PAYS a ride: the driver's paying-company override
 * (staff.payout_llc_override, reached through vendor.staff_id), else the ride's
 * own company. Mirrors public.transport_ride_paying_llc(). The ride's llc_id
 * stays the COST company (the resident's home company) — it is never changed.
 *
 * @param {object} ride
 * @param {Map<string,string>|null} overrides   staff_id → override LLC (overrideMap())
 * @param {Record<string,string>|null} staffByVendor   vendor_id → staff_id
 */
export function ridePayingLlc(ride, overrides, staffByVendor) {
  const staffId = staffByVendor?.[ride?.vendor_id];
  const override = staffId ? overrides?.get?.(staffId) : null;
  return String(override || "").trim() || ride?.llc_id || null;
}

/**
 * Build the "due now" list from ride rows. There are no pay periods here: every
 * unpaid ride dated today or earlier is owed now.
 *
 * @param {Array<object>} rides  resident_transportation rows with a driver
 * @param {string} today         'YYYY-MM-DD' (Pacific — pass todayLA())
 * @param {(ride) => string|null} driverName
 * @param {(ride) => string|null} [payingLlcOf]  the PAYING company of a ride (ridePayingLlc);
 *                                default: the ride's own llc_id. Groups are keyed by it; each
 *                                ride keeps its own llc_id (the cost company).
 * @returns {{
 *   llcs: Array<{ llc_id, drivers: Array<{ key, vendor_id, driver_id, driver_name,
 *                 unpaid: object[], paid: object[], unpaid_total, paid_total }>,
 *                 unpaid_total, paid_total }>,
 *   unpaid_total: number,
 *   upcoming: { count: number, total: number },
 *   payerNotSet: object[],
 * }}
 * `llcs` holds rides dated today or earlier (appointment_date <= today), grouped
 * LLC -> driver; paid rides stay next to their driver. `upcoming` summarises
 * unpaid rides dated after today (the database refuses to pay a ride that has
 * not happened). Rides with no payer are listed apart: they cannot be paid
 * until the payer is chosen.
 */
export function buildPayoutPreview(rides = [], today, driverName = () => "", payingLlcOf = (r) => r?.llc_id) {
  const llcs = new Map();
  const upcoming = { count: 0, total: 0 };
  const payerNotSet = [];
  let unpaidTotal = 0;

  for (const r of rides) {
    // payout_status is computed in Postgres: cancelled rides read 'excluded'
    // unless already paid, so no separate status check is needed here.
    if (r?.payout_status === "payer_not_set") { payerNotSet.push(r); continue; }
    if (!r?.driver_id) continue;
    if (r.payout_status !== "unpaid" && r.payout_status !== "paid") continue;
    if (!r.appointment_date) continue;
    const amt = Number(r.ride_total || 0);

    if (r.appointment_date > today) {
      if (r.payout_status !== "unpaid") continue;
      upcoming.count += 1; upcoming.total = money(upcoming.total + amt);
      continue;
    }

    const payingLlc = payingLlcOf(r) || null;
    const llcKey = payingLlc || "—";
    const llc = llcs.get(llcKey) || { llc_id: payingLlc, drivers: new Map(), unpaid_total: 0, paid_total: 0 };
    const dKey = `${r.vendor_id || "novendor"}|${r.driver_id}`;
    const drv = llc.drivers.get(dKey) || {
      key: dKey, vendor_id: r.vendor_id || null, driver_id: r.driver_id,
      driver_name: driverName(r) || "Driver", unpaid: [], paid: [], unpaid_total: 0, paid_total: 0,
    };
    if (r.payout_status === "unpaid") {
      drv.unpaid.push(r); drv.unpaid_total = money(drv.unpaid_total + amt);
      llc.unpaid_total = money(llc.unpaid_total + amt); unpaidTotal = money(unpaidTotal + amt);
    } else {
      drv.paid.push(r); drv.paid_total = money(drv.paid_total + amt);
      llc.paid_total = money(llc.paid_total + amt);
    }
    llc.drivers.set(dKey, drv);
    llcs.set(llcKey, llc);
  }

  const byDate = (a, b) => (a.appointment_date || "").localeCompare(b.appointment_date || "");
  return {
    llcs: [...llcs.values()]
      .sort((a, b) => String(a.llc_id).localeCompare(String(b.llc_id)))
      .map((l) => ({
        ...l,
        drivers: [...l.drivers.values()]
          .map((d) => ({ ...d, unpaid: d.unpaid.sort(byDate), paid: d.paid.sort(byDate) }))
          .sort((a, b) => a.driver_name.localeCompare(b.driver_name)),
      })),
    unpaid_total: unpaidTotal,
    upcoming,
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
