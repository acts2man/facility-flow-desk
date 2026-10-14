import { describe, it, expect } from "vitest";
import { calcRideTotal, calcRideTotalForDriver, extraHalfHours } from "../transportRidePricing";

// Same cases as supabase/tests/transportation_rides/02_behaviour.sql, so the
// form's preview and public.transport_ride_calc_total() agree.
const t = (base, addon, wc, inc, rate, hrs, miles) =>
  calcRideTotal({ baseRate: base, wheelchairAddon: addon, wheelchair: wc, includedHours: inc,
    extraHalfHourRate: rate, totalHours: hrs, extraMileageAmount: miles });

describe("transport ride pricing (mirrors transport_ride_calc_total)", () => {
  it("matches the SQL proof cases", () => {
    expect(t(100, null, false, 4, 25, 4, null)).toBe(100);
    expect(t(100, null, false, 4, 25, 4.1, null)).toBe(125);
    expect(t(65, null, false, 4, 25, 5, null)).toBe(115);
    expect(t(150, 25, true, 4, 25, 3, 15)).toBe(190);
    expect(t(null, null, false, 4, 25, 6, 10)).toBeNull();
    expect(t(100, null, false, 4, 25, 4.5, 20)).toBe(145);
  });

  it("rounds UP to the next half hour, never on exact boundaries", () => {
    expect(extraHalfHours(4)).toBe(0);
    expect(extraHalfHours(4.5)).toBe(1);
    expect(extraHalfHours(4.51)).toBe(2);
    expect(extraHalfHours(3)).toBe(0);
  });

  it("only adds the wheelchair add-on when the driver offers one", () => {
    const gina = { base_rate: 100, wheelchair_addon: null, included_hours: 4, extra_half_hour_rate: 25 };
    const compass = { base_rate: 150, wheelchair_addon: 25, included_hours: 4, extra_half_hour_rate: 25 };
    expect(calcRideTotalForDriver(gina, { wheelchair: true })).toBe(100);
    expect(calcRideTotalForDriver(compass, { wheelchair: true })).toBe(175);
  });

  it("uses the written-in amount for an Other driver and ignores mileage unless ticked", () => {
    const other = { is_write_in: true, base_rate: null, included_hours: 4, extra_half_hour_rate: 25 };
    expect(calcRideTotalForDriver(other, { driver_other_rate: 80, total_hours: 5 })).toBe(130);
    expect(calcRideTotalForDriver(other, { driver_other_rate: 80, extra_mileage: false, extra_mileage_amount: 30 })).toBe(80);
    expect(calcRideTotalForDriver(other, {})).toBeNull();
  });
});
