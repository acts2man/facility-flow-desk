// Ride pricing for transportation rides (resident_transportation rows with a
// driver). The DATABASE is the authority: public.transport_ride_calc_total()
// computes calculated_total on save (migration
// 20261013171758_transportation_rides_phase1.sql). This file mirrors it so the
// ride form can show the total before saving; transportRidePricing.test.js runs
// the same cases as supabase/tests/transportation_rides so the two agree.
//
//   total = base rate
//         + wheelchair add-on (only when chosen AND the driver offers one)
//         + each STARTED half hour beyond the included hours × the half-hour rate
//         + the agreed extra-mileage amount
//
// Returns null when there is no base rate (a write-in driver with no amount yet).

const num = (v) => (v === null || v === undefined || v === "" ? null : Number(v));

export function extraHalfHours(totalHours, includedHours = 4) {
  const over = Math.max((num(totalHours) ?? 0) - (num(includedHours) ?? 4), 0);
  // Round to 6 places first so 4.5 − 4 never becomes 0.5000000001 → 2 halves.
  return Math.ceil(Math.round(over * 2 * 1e6) / 1e6);
}

export function calcRideTotal({
  baseRate,
  wheelchairAddon,
  wheelchair,
  includedHours = 4,
  extraHalfHourRate = 25,
  totalHours,
  extraMileageAmount,
}) {
  const base = num(baseRate);
  if (base === null || Number.isNaN(base)) return null;
  const total =
    base +
    (wheelchair ? num(wheelchairAddon) ?? 0 : 0) +
    extraHalfHours(totalHours, includedHours) * (num(extraHalfHourRate) ?? 0) +
    (num(extraMileageAmount) ?? 0);
  return Math.round(total * 100) / 100;
}

/** Price a ride from a transport_driver row and the ride's inputs. */
export function calcRideTotalForDriver(driver, ride) {
  if (!driver) return null;
  return calcRideTotal({
    baseRate: driver.is_write_in ? ride?.driver_other_rate : driver.base_rate,
    wheelchairAddon: driver.wheelchair_addon,
    wheelchair: !!ride?.wheelchair,
    includedHours: driver.included_hours ?? 4,
    extraHalfHourRate: driver.extra_half_hour_rate ?? 25,
    totalHours: ride?.total_hours,
    extraMileageAmount: ride?.extra_mileage ? ride?.extra_mileage_amount : null,
  });
}
