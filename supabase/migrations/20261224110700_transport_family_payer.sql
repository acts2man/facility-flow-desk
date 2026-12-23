-- Family / responsible party appointments (owner rule 2026-12-23).
--
-- A resident appointment that family or a responsible party drives is a
-- reminder only: it keeps the day-before / day-after overseer tasks
-- (trg_appointment_overseer_tasks reads every resident_transportation row,
-- whatever its transport_type) and carries no driver, no driver pay and no
-- resident charge.
--
-- The screen saves transport_type = 'family' (the column has no CHECK) and
-- who_pays = 'family'. This migration only widens the payer list and pins
-- that a family row can never be paid or carry a driver:
--   * payout_status (generated) is 'excluded' for any payer other than llc or
--     resident_rp + backbill, so it never reaches Transportation Payouts;
--   * transport_ride_pni_sync acts only on resident_rp + backbill, so it never
--     makes a PNI charge;
--   * the new CHECK refuses a family row with a driver, a driver pay, a
--     payment link or a PNI link.
-- No existing row is changed: 0 rows have who_pays 'family' today.

alter table public.resident_transportation
  drop constraint resident_transportation_who_pays_check;

alter table public.resident_transportation
  add constraint resident_transportation_who_pays_check
  check (who_pays is null or who_pays = any (array['llc', 'resident_rp', 'motivecare', 'home_covered', 'family']));

alter table public.resident_transportation
  add constraint resident_transportation_family_no_money_check
  check (
    who_pays is distinct from 'family'
    or (
      driver_id is null
      and coalesce(driver_pay_amount, 0) = 0
      and contractor_payment_id is null
      and pni_transaction_id is null
    )
  );

comment on constraint resident_transportation_family_no_money_check on public.resident_transportation is
  'A family / responsible party appointment is a reminder only: no driver, no driver pay, no payout and no PNI charge.';
