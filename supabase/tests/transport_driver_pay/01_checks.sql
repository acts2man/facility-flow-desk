-- Checks for 20261215181500_transport_driver_pay_split.sql.
-- RUN: ONE batch = BLOCK A, then the MIGRATION, then BLOCK B. Block B ends in
-- RAISE EXCEPTION, so everything (migration included) rolls back; nothing persists.
--
-- Proven when: no existing ride changes status or amount; driver pay 0 takes a ride
-- off the payout list while the resident charge (ride_total and its PNI charge) is
-- untouched; a payout pays driver pay, not the resident charge; every snapshot of an
-- already-paid ride still compares equal (so voids can still be restored); a paid
-- ride's driver pay is locked; anon cannot execute the money functions.

-- ===== BLOCK A (before the migration) =====
create temp table _before as
  select id, payout_status, ride_total, pni_transaction_id, contractor_payment_id
    from public.resident_transportation;

-- ===== BLOCK B (after the migration) =====
do $t$
declare
  res text := '';
  n int; a numeric; b numeric; s text; j jsonb; rd public.resident_transportation;
  v_pio uuid := '5c07666e-aade-4cde-a48b-c09719496778';
  v_gin uuid; v_leg uuid; v_paid uuid; v_pni numeric;
  v_llc text;
begin
  perform set_config('request.jwt.claims', '{"sub":"41e48971-5109-4b7f-b81c-02177f6cf06a","role":"authenticated"}', true);
  perform set_config('request.jwt.claim.sub', '41e48971-5109-4b7f-b81c-02177f6cf06a', true);

  -- C1 nothing existing moved
  select count(*) into n from public.resident_transportation r join _before x on x.id = r.id
   where r.payout_status is distinct from x.payout_status or r.ride_total is distinct from x.ride_total
      or r.pni_transaction_id is distinct from x.pni_transaction_id
      or r.contractor_payment_id is distinct from x.contractor_payment_id;
  res := res || format('C1  rows changed by the migration: %s (want 0)%s', n, E'\n');
  select count(*) into n from public.resident_transportation where payout_amount is distinct from ride_total;
  res := res || format('C1b rows where payout_amount <> ride_total: %s (want 0)%s', n, E'\n');

  -- C2 driver pay 0 on Pio's $150 ride: off the payout list, resident charge untouched
  update public.resident_transportation set driver_pay_amount = 0 where id = v_pio;
  select * into rd from public.resident_transportation where id = v_pio;
  select amount into v_pni from public.pni_transaction where id = rd.pni_transaction_id and voided_at is null and deleted_at is null;
  res := res || format('C2  Pio ride: status=%s ride_total=%s payout_amount=%s PNI charge=%s (want excluded 150 0 150)%s',
                       rd.payout_status, rd.ride_total, rd.payout_amount, v_pni, E'\n');

  -- C3 Ginnings ride: charged 150, driver pay 50 -> payable for 50
  select id into v_gin from public.resident_transportation where driver_other_name = '.' and appointment_date = '2026-11-25';
  update public.resident_transportation set driver_pay_amount = 50 where id = v_gin;
  select * into rd from public.resident_transportation where id = v_gin;
  select amount into v_pni from public.pni_transaction where id = rd.pni_transaction_id and voided_at is null and deleted_at is null;
  res := res || format('C3  Ginnings ride: status=%s ride_total=%s payout_amount=%s PNI charge=%s (want unpaid 150 50 150)%s',
                       rd.payout_status, rd.ride_total, rd.payout_amount, v_pni, E'\n');

  -- C4 the payout function pays driver pay, not the resident charge
  v_llc := public.transport_ride_paying_llc(rd.vendor_id, rd.llc_id);
  j := public.record_transport_payout(v_llc, rd.vendor_id, array[v_gin], current_date, 50, 'ach', null, null, null, null, null, true);
  res := res || format('C4a dry run, amount 50: ok=%s amount=%s (want true 50) err=%s%s', j->>'ok', j->>'amount', j->>'error', E'\n');
  j := public.record_transport_payout(v_llc, rd.vendor_id, array[v_gin], current_date, 150, 'ach', null, null, null, null, null, true);
  res := res || format('C4b dry run, amount 150 (resident charge): ok=%s (want false) err=%s%s', j->>'ok', left(j->>'error', 90), E'\n');
  j := public.record_transport_payout(v_llc, rd.vendor_id, array[v_pio], current_date, 0, 'ach', null, null, null, null, null, true);
  res := res || format('C4c Pio ride (driver pay 0): ok=%s (want false) err=%s%s', j->>'ok', left(j->>'error', 120), E'\n');

  -- C5 an ordinary legacy unpaid ride still pays its full total
  select r2.id into v_leg from public.resident_transportation r2
   where r2.payout_status = 'unpaid' and r2.driver_pay_amount is null and r2.vendor_id is not null
     and r2.ride_total > 0 and r2.appointment_date <= current_date and r2.id <> v_gin order by r2.appointment_date limit 1;
  if v_leg is not null then
    select * into rd from public.resident_transportation where id = v_leg;
    j := public.record_transport_payout(public.transport_ride_paying_llc(rd.vendor_id, rd.llc_id), rd.vendor_id, array[v_leg], current_date, rd.ride_total, 'ach', null, null, null, null, null, true);
    res := res || format('C5  legacy ride dry run: ok=%s amount=%s ride_total=%s err=%s%s', j->>'ok', j->>'amount', rd.ride_total, left(j->>'error', 90), E'\n');
  else
    res := res || 'C5  no other unpaid legacy ride to try' || E'\n';
  end if;

  -- C6 every already-paid ride still matches its recorded snapshot (restore after void keeps working)
  select count(*) into n from public.contractor_payment cp
    cross join lateral jsonb_each(cp.transport_ride_snapshot) e
    join public.resident_transportation rt on rt.id::text = e.key
   where jsonb_typeof(cp.transport_ride_snapshot) = 'object'
     and public.transport_ride_paid_state(rt) is distinct from e.value;
  select count(*) into a from public.contractor_payment cp cross join lateral jsonb_each(cp.transport_ride_snapshot) e
   where jsonb_typeof(cp.transport_ride_snapshot) = 'object';
  res := res || format('C6  snapshots that no longer match: %s of %s (compare with the same count on the old function)%s', n, a, E'\n');

  -- C7 a paid ride's driver pay is locked
  select id into v_paid from public.resident_transportation where contractor_payment_id is not null limit 1;
  if v_paid is not null then
    begin
      update public.resident_transportation set driver_pay_amount = 1 where id = v_paid;
      res := res || 'C7  paid ride driver pay change: ALLOWED (want blocked)' || E'\n';
    exception when others then
      res := res || format('C7  paid ride driver pay change blocked: %s%s', left(sqlerrm, 70), E'\n');
    end;
  else res := res || 'C7  no paid ride to try' || E'\n'; end if;

  -- C8 negative pay refused
  begin
    update public.resident_transportation set driver_pay_amount = -5 where id = v_pio;
    res := res || 'C8  negative driver pay: ALLOWED (want blocked)' || E'\n';
  exception when others then
    res := res || format('C8  negative driver pay blocked (%s)%s', sqlstate, E'\n');
  end;

  -- C9 history still runs
  select count(*) into n from public.transport_payout_history(50);
  res := res || format('C9  payout history rows: %s (no error)%s', n, E'\n');

  -- C10 signed-out callers have no access
  res := res || format('C10 anon can run record_transport_payout=%s allocations=%s history=%s (want false false false)%s',
    has_function_privilege('anon', 'public.record_transport_payout(text,uuid,uuid[],date,numeric,text,text,uuid,date,date,text,boolean)', 'execute'),
    has_function_privilege('anon', 'public.transport_payout_allocations(uuid[],text)', 'execute'),
    has_function_privilege('anon', 'public.transport_payout_history(integer)', 'execute'), E'\n');

  -- C11 an in-house ride with no payer still reads payer_not_set
  begin
    update public.resident_transportation set who_pays = null, resident_pay_method = null, driver_pay_amount = 0 where id = v_pio;
    select payout_status into s from public.resident_transportation where id = v_pio;
    res := res || format('C11 in-house ride, no payer: status=%s (want payer_not_set)%s', s, E'\n');
  exception when others then
    res := res || format('C11 could not set no-payer state (%s %s)%s', sqlstate, left(sqlerrm, 80), E'\n');
  end;

  -- C12 home-covered rides (TKT-01086, added after this PR was first written) stay off the payout list
  select count(*) into n from public.resident_transportation
   where who_pays = 'home_covered' and payout_status <> 'excluded';
  res := res || format('C12 home-covered rides payable: %s (want 0)%s', n, E'\n');

  raise exception E'DRY RUN RESULT (rolled back, nothing saved):\n%', res;
end $t$;
