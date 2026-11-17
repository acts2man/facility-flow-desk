import { describe, it, expect } from "vitest";
import { transportPayoutPeriod, buildPayoutPreview, payoutCategorySplit } from "../transportPayouts";

// Same cases as supabase/tests/transportation_rides/04_phase4_payouts.sql, so
// the page and public.transport_payout_period() agree.
describe("transportPayoutPeriod (mirrors transport_payout_period)", () => {
  it("1st-15th: opens the 16th, paid the 20th", () => {
    expect(transportPayoutPeriod("2026-10-15")).toEqual(
      { period_start: "2026-10-01", period_end: "2026-10-15", available_on: "2026-10-16", pay_on: "2026-10-20" });
    expect(transportPayoutPeriod("2026-10-01").period_end).toBe("2026-10-15");
  });
  it("16th-end: opens the 1st, paid the 5th of next month", () => {
    expect(transportPayoutPeriod("2026-10-16")).toEqual(
      { period_start: "2026-10-16", period_end: "2026-10-31", available_on: "2026-11-01", pay_on: "2026-11-05" });
    expect(transportPayoutPeriod("2028-02-29")).toEqual(
      { period_start: "2028-02-16", period_end: "2028-02-29", available_on: "2028-03-01", pay_on: "2028-03-05" });
    expect(transportPayoutPeriod("2026-12-31")).toEqual(
      { period_start: "2026-12-16", period_end: "2026-12-31", available_on: "2027-01-01", pay_on: "2027-01-05" });
    expect(transportPayoutPeriod("2026-04-30").period_end).toBe("2026-04-30");
  });
  it("bad input → null", () => {
    expect(transportPayoutPeriod("")).toBeNull();
    expect(transportPayoutPeriod(null)).toBeNull();
  });
});

const ride = (id, date, extra = {}) => ({
  id, appointment_date: date, driver_id: "d-gina", vendor_id: "v-gina", llc_id: "LLC-0002",
  who_pays: "llc", payout_status: "unpaid", ride_total: 100, status: "scheduled", ...extra,
});

describe("buildPayoutPreview (plain due-now list)", () => {
  const name = () => "Gina Walker";
  it("groups every ride dated today or earlier by LLC and driver, whatever its pay period; later rides go to upcoming", () => {
    const rides = [
      ride("a", "2026-10-02"),
      ride("b", "2026-10-14", { who_pays: "resident_rp", resident_pay_method: "backbill", ride_total: 150 }),
      ride("c", "2026-10-05", { llc_id: "LLC-0001" }),
      ride("d", "2026-10-16"), // a different pay period, still due today
      ride("e", "2026-10-20", { ride_total: 40 }), // dated after today -> upcoming
    ];
    const p = buildPayoutPreview(rides, "2026-10-16", name);
    expect(p).not.toHaveProperty("periods");
    expect(p.unpaid_total).toBe(450);
    expect(p.llcs.map(l => [l.llc_id, l.unpaid_total])).toEqual([["LLC-0001", 100], ["LLC-0002", 350]]);
    expect(p.llcs[1].drivers).toHaveLength(1);
    expect(p.llcs[1].drivers[0].unpaid.map(r => r.id)).toEqual(["a", "b", "d"]);
    expect(p.upcoming).toEqual({ count: 1, total: 40 });
  });
  it("a ride dated today shows right away, even before its pay period would open", () => {
    const p = buildPayoutPreview([ride("n", "2026-11-11", { ride_total: 140 })], "2026-11-11", name);
    expect(p.upcoming).toEqual({ count: 0, total: 0 });
    expect(p.unpaid_total).toBe(140);
    expect(p.llcs[0].drivers[0].unpaid.map(r => r.id)).toEqual(["n"]);
  });
  it("a ride dated tomorrow goes to upcoming only", () => {
    const p = buildPayoutPreview([ride("t", "2026-11-12", { ride_total: 90 })], "2026-11-11", name);
    expect(p.llcs).toHaveLength(0);
    expect(p.unpaid_total).toBe(0);
    expect(p.upcoming).toEqual({ count: 1, total: 90 });
  });
  it("a paid ride dated after today is ignored; paid rides stay next to their driver", () => {
    const p = buildPayoutPreview([
      ride("p1", "2026-10-03", { payout_status: "paid" }),
      ride("p2", "2026-10-20", { payout_status: "paid" }),
      ride("u1", "2026-10-04"),
    ], "2026-10-10", name);
    expect(p.upcoming).toEqual({ count: 0, total: 0 });
    const drv = p.llcs[0].drivers[0];
    expect(drv.paid.map(r => r.id)).toEqual(["p1"]);
    expect(drv.unpaid.map(r => r.id)).toEqual(["u1"]);
    expect(p.llcs[0]).toMatchObject({ unpaid_total: 100, paid_total: 100 });
    expect(p.unpaid_total).toBe(100);
  });
  it("excluded and no-payer rides never reach the payout list; no-payer rides are reported apart", () => {
    const rides = [
      ride("x", "2026-10-02", { payout_status: "excluded", who_pays: "motivecare" }),
      ride("y", "2026-10-03", { payout_status: "payer_not_set", who_pays: null }),
      ride("z", "2026-10-04", { payout_status: "paid" }),
    ];
    const p = buildPayoutPreview(rides, "2026-10-20", name);
    expect(p.payerNotSet.map(r => r.id)).toEqual(["y"]);
    const drv = p.llcs[0].drivers[0];
    expect(drv.unpaid).toHaveLength(0);
    expect(drv.paid.map(r => r.id)).toEqual(["z"]);
    expect(p.unpaid_total).toBe(0);
  });
  it("splits 240 (LLC absorbs) from 960 (backbilled)", () => {
    expect(payoutCategorySplit([ride("a", "2026-10-02"), ride("b", "2026-10-02", { who_pays: "resident_rp", ride_total: 75.5 })]))
      .toEqual({ llc: 100, backbill: 75.5 });
  });
});
