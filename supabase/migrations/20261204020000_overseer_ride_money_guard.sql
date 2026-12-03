-- Overseer portal: an Administrator Overseer cannot change the MONEY columns of a transportation ride.
--
-- WHY: public.resident_transportation has overseer INSERT and UPDATE policies (resident_transportation_overseer_insert /
-- _update, row scope only). They do not limit COLUMNS, so a signed-in overseer could set who_pays, resident_pay_method,
-- override_total, vendor_id, llc_id, pni_transaction_id or contractor_payment_id on a ride in her own homes. The overseer tab now
-- shares the staff PCP & Transportation tab (money fields hidden on screen), and the screen is not the control: this trigger is.
--
-- WHAT IT DOES: one BEFORE INSERT OR UPDATE row trigger, trg_transport_ride_00_overseer_money_guard. It does nothing unless
-- public.overseer_lock_applies() is true for the signed-in login (every other login, service_role and the SECURITY DEFINER
-- payout code returns NEW untouched). For a locked login it refuses (42501):
--   INSERT: a non-NULL who_pays, resident_pay_method, override_total, vendor_id, llc_id, pni_transaction_id, contractor_payment_id.
--   UPDATE: any change to who_pays, resident_pay_method, override_total, vendor_id, pni_transaction_id, contractor_payment_id,
--           and any change of llc_id to a non-NULL value.
-- llc_id may be set to NULL: that is what the staff form sends when a ride's date changes, and transport_ride_before_write then
-- re-derives it from the resident's assignment on that date. The overseer never chooses the value.
-- ALLOWED for her (not tested here): appointment details, driver_id, driver_other_name, driver_other_rate, total_hours,
-- extra_mileage, extra_mileage_amount, wheelchair, status, notes, PCS steps.
--
-- ORDER: BEFORE triggers fire in name order. '00_' sorts before 'before_write' ('0' < 'b'), so this guard sees what the
-- CLIENT sent. transport_ride_before_write (which re-stamps vendor_id and llc_id from the driver / assignment) runs after it and
-- is not blocked. The proof prints the live firing order.
--
-- NOT CHANGED: overseer_lock_applies() and every other helper, every policy, grant and other trigger. The function is SECURITY
-- INVOKER (it only calls overseer_lock_applies(), executable by authenticated).
-- calculated_total and rate_snapshot are NOT in this list on purpose (see the PR: they are re-derived by before_write only when
-- an input changes, so a direct overseer write to them would stand; recommendation is in the PR description).
-- ROLLBACK: supabase/rollbacks/20261204020000_rollback_overseer_ride_money_guard.sql
-- PROOF: supabase/tests/overseer_portal/assemble_ride_money_guard_proof.sh (one rolled-back batch on live).

create or replace function public.overseer_transport_money_guard()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if not (select public.overseer_lock_applies()) then
    return new;
  end if;

  if tg_op = 'INSERT' then
    if new.who_pays is not null or new.resident_pay_method is not null or new.override_total is not null
       or new.vendor_id is not null or new.llc_id is not null
       or new.pni_transaction_id is not null or new.contractor_payment_id is not null then
      raise exception 'Payer, pay method, totals, vendor, company and payment links are set by the accounting team, not on an overseer login.'
        using errcode = '42501';
    end if;
  else
    if new.who_pays              is distinct from old.who_pays
       or new.resident_pay_method   is distinct from old.resident_pay_method
       or new.override_total        is distinct from old.override_total
       or new.vendor_id             is distinct from old.vendor_id
       or new.pni_transaction_id    is distinct from old.pni_transaction_id
       or new.contractor_payment_id is distinct from old.contractor_payment_id
       or (new.llc_id is distinct from old.llc_id and new.llc_id is not null) then
      raise exception 'Payer, pay method, totals, vendor, company and payment links are set by the accounting team, not on an overseer login.'
        using errcode = '42501';
    end if;
  end if;
  return new;
end $$;

revoke all on function public.overseer_transport_money_guard() from public, anon;
grant execute on function public.overseer_transport_money_guard() to authenticated, service_role;

drop trigger if exists trg_transport_ride_00_overseer_money_guard on public.resident_transportation;
create trigger trg_transport_ride_00_overseer_money_guard
  before insert or update on public.resident_transportation
  for each row execute function public.overseer_transport_money_guard();
