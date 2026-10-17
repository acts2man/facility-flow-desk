-- Transportation: lock every price input and the resident on a PAID ride.
--
-- The Phase 3 paid-ride lock (transport_ride_pni_sync, 20261013194221) checks
-- payer, driver, override_total, hours, wheelchair, extra mileage amount, LLC,
-- date and cancelling, but not calculated_total, resident_id, extra_mileage,
-- rate_snapshot or driver_other_name, and it is skipped whenever the same
-- statement also changes contractor_payment_id. An independent review
-- (2026-10-16) showed any signed-in user could set calculated_total = 999 on a
-- paid backbilled ride and the resident's PNI charge followed it, or move the
-- ride to another resident while the charge stayed behind.
--
-- This adds one BEFORE trigger, separate from the Phase 3 function (left as
-- it is): when the OLD row is paid (contractor_payment_id set), any change to
-- a price input or the resident is refused (23514), even when the same
-- statement also clears the payment link. Clearing the link alone (the void
-- path) and editing notes / destination / other non-price fields still work.
-- The trigger name sorts after trg_transport_ride_before_write (which settles
-- the price) and before trg_transport_ride_pni_sync, so the PNI charge is
-- never touched by a refused edit.
--
-- Live on 2026-10-17: 9 rides, 0 paid, 0 with a PNI charge, so no existing
-- row is affected. No data is changed by this migration.

create or replace function public.tg_transport_ride_paid_price_lock()
returns trigger
language plpgsql
set search_path to 'public'
as $$
begin
  if old.contractor_payment_id is not null
     and (new.resident_id          is distinct from old.resident_id
       or new.calculated_total     is distinct from old.calculated_total
       or new.override_total       is distinct from old.override_total
       or new.rate_snapshot        is distinct from old.rate_snapshot
       or new.extra_mileage        is distinct from old.extra_mileage
       or new.extra_mileage_amount is distinct from old.extra_mileage_amount
       or new.total_hours          is distinct from old.total_hours
       or new.wheelchair           is distinct from old.wheelchair
       or new.driver_id            is distinct from old.driver_id
       or new.driver_other_name    is distinct from old.driver_other_name
       or new.driver_other_rate    is distinct from old.driver_other_rate
       or new.who_pays             is distinct from old.who_pays
       or new.resident_pay_method  is distinct from old.resident_pay_method
       or new.llc_id               is distinct from old.llc_id
       or new.appointment_date     is distinct from old.appointment_date
       or (new.status = 'cancelled' and old.status is distinct from 'cancelled')) then
    raise exception 'This ride''s driver payout is already recorded, so its resident, price, payer, driver, date and status can''t change. Void the payment first.'
      using errcode = '23514';
  end if;
  return new;
end $$;

revoke all on function public.tg_transport_ride_paid_price_lock() from public, anon, authenticated;

drop trigger if exists trg_transport_ride_paid_price_lock on public.resident_transportation;
create trigger trg_transport_ride_paid_price_lock
  before update on public.resident_transportation
  for each row execute function public.tg_transport_ride_paid_price_lock();
