-- Rolled-back live proof for 20261215190000_transport_correct_payout.sql.
-- Run as ONE batch: the migration text first, then this block. It always ends in
-- RAISE EXCEPTION, so nothing is kept.
do $t$
declare
  res text := '';
  j jsonb; n numeric; m numeric; s text; k int;
  v_p uuid; v_c uuid; v_r1 uuid; v_cr uuid; v_tot numeric; v_r1pay numeric; v_charge numeric; v_pni uuid; v_pniamt numeric;
begin
  perform set_config('request.jwt.claims', '{"sub":"41e48971-5109-4b7f-b81c-02177f6cf06a","role":"authenticated"}', true);
  perform set_config('request.jwt.claim.sub', '41e48971-5109-4b7f-b81c-02177f6cf06a', true);

  select cp.id, cp.check_register_id, cp.net_amount into v_p, v_cr, v_tot
    from contractor_payment cp join check_register cr on cr.id = cp.check_register_id
   where cp.payment_type = 'transportation' and cp.status = 'recorded' and cp.transport_ride_ids is not null
     and cr.status = 'outstanding' and cr.matched_bank_transaction_id is null and cr.matched_at is null
   order by cp.pay_date desc limit 1;
  select cp.id into v_c from contractor_payment cp join check_register cr on cr.id = cp.check_register_id
   where cp.payment_type = 'transportation' and cp.status = 'recorded' and cp.transport_ride_ids is not null and cr.status = 'cleared' limit 1;
  v_r1 := (select transport_ride_ids[1] from contractor_payment where id = v_p);
  select payout_amount, ride_total, pni_transaction_id into v_r1pay, v_charge, v_pni from resident_transportation where id = v_r1;
  select amount into v_pniamt from pni_transaction where id = v_pni;
  res := res || format('T0 payout %s total %s, ride %s pay %s charge %s pni %s%s', v_p, v_tot, v_r1, v_r1pay, v_charge, v_pniamt, E'\n');

  j := correct_transport_payout(v_p, jsonb_build_object(v_r1::text, v_r1pay + 10), 'Driver was owed $10 more', true);
  res := res || format('D1 dry run: ok=%s before=%s after=%s diff=%s (want true, %s, %s, 10)%s', j->>'ok', j->>'before_total', j->>'after_total', j->>'difference', v_tot, v_tot + 10, E'\n');
  res := res || format('D1b preview coding sum %s (want %s); ride pay unchanged after preview: %s%s',
    (select sum((e->>'amount')::numeric) from jsonb_array_elements(j->'coding_after') e), v_tot + 10,
    (select payout_amount from resident_transportation where id = v_r1) = v_r1pay, E'\n');
  j := correct_transport_payout(v_p, jsonb_build_object(upper(v_r1::text), v_r1pay + 10), 'Driver was owed more', true);
  res := res || format('D2f uppercase / odd key: ok=%s (want false, no crash)%s', j->>'ok', E'\n');
  j := correct_transport_payout(v_p, jsonb_build_object(v_r1::text, v_r1pay + 10), 'abc', true);
  res := res || format('D2a short reason: ok=%s err=%s%s', j->>'ok', j->>'error', E'\n');
  j := correct_transport_payout(v_p, jsonb_build_object(gen_random_uuid()::text, 50), 'Driver was owed more', true);
  res := res || format('D2b ride not on payout: ok=%s err=%s%s', j->>'ok', j->>'error', E'\n');
  j := correct_transport_payout(v_p, jsonb_build_object(v_r1::text, 0), 'Driver was owed more', true);
  res := res || format('D2c pay 0: ok=%s%s', j->>'ok', E'\n');
  j := correct_transport_payout(v_p, jsonb_build_object(v_r1::text, v_r1pay), 'Driver was owed more', true);
  res := res || format('D2d same amount: ok=%s err=%s%s', j->>'ok', j->>'error', E'\n');
  j := correct_transport_payout(v_p, jsonb_build_object(v_r1::text, '12'), 'Driver was owed more', true);
  res := res || format('D2e text amount: ok=%s%s', j->>'ok', E'\n');
  if v_c is not null then
    j := correct_transport_payout(v_c, jsonb_build_object((select transport_ride_ids[1] from contractor_payment where id = v_c)::text, 1), 'Driver was owed more', true);
    res := res || format('D3 cleared check: ok=%s err=%s%s', j->>'ok', left(j->>'error', 60), E'\n');
  end if;

  -- D4 real run
  j := correct_transport_payout(v_p, jsonb_build_object(v_r1::text, v_r1pay + 10), 'Driver was owed $10 more', false);
  res := res || format('D4 real: ok=%s err=%s%s', j->>'ok', j->>'error', E'\n');
  select driver_pay_amount, ride_total into n, m from resident_transportation where id = v_r1;
  res := res || format('D5 ride: driver pay %s (want %s), resident charge %s (want %s), pni %s (want %s)%s',
    n, v_r1pay + 10, m, v_charge, (select amount from pni_transaction where id = v_pni), v_pniamt, E'\n');
  res := res || format('D5b pni charge after %s (want %s)%s', (select amount from pni_transaction where id = v_pni), v_pniamt, E'\n');
  res := res || format('D6 payment net %s gross %s (want %s); register amount %s; alloc sum %s; note has Corrected=%s%s',
    (select net_amount from contractor_payment where id = v_p), (select gross from contractor_payment where id = v_p), v_tot + 10,
    (select amount from check_register where id = v_cr),
    (select sum((e->>'amount')::numeric) from check_register cr, jsonb_array_elements(cr.allocations) e where cr.id = v_cr),
    (select notes like '%Corrected%' from contractor_payment where id = v_p), E'\n');
  select count(*) into k from contractor_payment cp cross join lateral jsonb_each(cp.transport_ride_snapshot) e
    join resident_transportation r on r.id::text = e.key
   where cp.id = v_p and transport_ride_paid_state(r) is distinct from e.value;
  res := res || format('D7 snapshot mismatches after correction: %s (want 0)%s', k, E'\n');
  select payout_status into s from resident_transportation where id = v_r1;
  res := res || format('D8 ride status %s (want paid)%s', s, E'\n');

  -- D9 locks still hold without the flag
  begin update resident_transportation set driver_pay_amount = 1 where id = v_r1; res := res || 'D9a ride pay edit: ALLOWED (bad)' || E'\n';
  exception when others then res := res || 'D9a ride pay edit blocked' || E'\n'; end;
  begin update check_register set amount = 1 where id = v_cr; res := res || 'D9b check amount edit: ALLOWED (bad)' || E'\n';
  exception when others then res := res || 'D9b check amount edit blocked' || E'\n'; end;
  begin update contractor_payment set net_amount = 1 where id = v_p; res := res || 'D9c payment amount edit: ALLOWED (bad)' || E'\n';
  exception when others then res := res || 'D9c payment amount edit blocked' || E'\n'; end;
  begin
    perform set_config('app.transport_payout_correct', 'on', true);
    update contractor_payment set llc_id = 'LLC-9999' where id = v_p; res := res || 'D9d llc change under flag: ALLOWED (bad)' || E'\n';
  exception when others then res := res || 'D9d llc change under flag blocked' || E'\n'; end;
  perform set_config('app.transport_payout_correct', 'off', true);

  -- D10 void after a correction still releases the rides, and restore matches
  j := void_contractor_payment(v_p, 'proof void', false);
  select payout_status, contractor_payment_id into s, v_c from resident_transportation where id = v_r1;
  res := res || format('D10 void: ride %s payment %s (want unpaid, null)%s', s, v_c, E'\n');

  res := res || format('D11 anon execute=%s (want false)%s',
    has_function_privilege('anon', 'public.correct_transport_payout(uuid,jsonb,text,boolean)', 'execute'), E'\n');
  raise exception E'CORRECT PAYOUT DRY RUN (rolled back):\n%', res;
end $t$;
