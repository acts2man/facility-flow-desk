-- Live dry run for 20261105161357_transport_payout_llc_override.sql.
--
-- HOW TO RUN: in ONE execute_sql call (one implicit transaction), paste
--   PART A (below), then the migration file's full text, then PART B.
-- PART B always ends in RAISE EXCEPTION, so the migration, the temporary test
-- rides and everything recorded for them are rolled back; the results come
-- back as the error text. Jim's seven real unpaid rides are only DRY-RUN.
-- Afterwards confirm nothing persisted:
--   select count(*) from pg_proc where proname in ('transport_ride_paying_llc','transport_payout_rides');  -- 0
--   select count(*) from resident_transportation where notes = 'llc-override-test';                        -- 0
--
-- Tests
--   (a) Jim's 7 unpaid rides ($455): ONE payment, paid by LLC-0004 from its
--       bank account, one 240 line per resident home; no row written. The
--       same rides under LLC-0012 are refused.
--   (b) Gina Walker / Compass (no override): rides are paid by their own LLC
--       from that LLC's account, and the NEW dry run equals the OLD one
--       (captured in PART A, before the migration) key for key. Paying them
--       from another LLC is still refused.
--   (c) Existing transportation payments, their checks and all rides are
--       byte-identical before and after (md5 of every row).
--   (d) Override record → void → restore on two TEMPORARY Jim rides: header
--       LLC-0004, cost on each home, rides released on void and re-linked on
--       restore; a second payment of the same rides is refused.

-- ══ PART A (before the migration) ═══════════════════════════════════════════
begin;
select set_config('request.jwt.claim.sub', '41e48971-5109-4b7f-b81c-02177f6cf06a', true);
select set_config('request.jwt.claims', '{"sub":"41e48971-5109-4b7f-b81c-02177f6cf06a","role":"authenticated"}', true);

create temp table _t_hash as
select 'cp' as k, count(*) as n, md5(coalesce(string_agg(to_jsonb(cp)::text, '|' order by cp.id), '')) as h
  from contractor_payment cp where cp.payment_type = 'transportation' or cp.transport_ride_ids is not null
union all
select 'cr', count(*), md5(coalesce(string_agg(to_jsonb(cr)::text, '|' order by cr.id), ''))
  from check_register cr where cr.id in (select check_register_id from contractor_payment
                                         where payment_type = 'transportation' or transport_ride_ids is not null)
union all
select 'rides', count(*), md5(coalesce(string_agg(to_jsonb(r)::text, '|' order by r.id), ''))
  from resident_transportation r;

-- Temporary no-override rides: Gina (Robert Williams, LLC-0012) and Compass
-- (Margaret Chase, LLC-0007; one LLC-paid, one backbilled to the resident).
insert into resident_transportation (id, resident_id, appointment_date, appointment_category, driver_id, who_pays, resident_pay_method, notes)
select v.id::uuid, src.resident_id, v.d::date, 'medical', drv.id, v.who, v.how, 'llc-override-test'
  from (values ('00000000-0000-0000-0000-0000000b0001', '82388989-332f-4e1c-a8b6-b1ff920a123d', '2026-10-20', 'gina_walker', 'llc', null),
               ('00000000-0000-0000-0000-0000000b0002', '622575f5-637f-4c16-bbf5-f4c7e556b24c', '2026-10-21', 'compass', 'llc', null),
               ('00000000-0000-0000-0000-0000000b0003', '622575f5-637f-4c16-bbf5-f4c7e556b24c', '2026-10-22', 'compass', 'resident_rp', 'backbill')
       ) v(id, src_ride, d, k, who, how)
  join resident_transportation src on src.id = v.src_ride::uuid
  join transport_driver drv on drv.driver_key = v.k;

create temp table _t_old as
select 'gina' as k, record_transport_payout(r.llc_id, r.vendor_id, array[r.id], '2026-11-05', r.ride_total, 'ach', null, null, null, null, null, true) as res
  from resident_transportation r where r.id = '00000000-0000-0000-0000-0000000b0001'
union all
select 'compass', record_transport_payout(min(r.llc_id), (array_agg(r.vendor_id))[1], array_agg(r.id), '2026-11-05', sum(r.ride_total), 'ach', null, null, null, null, null, true)
  from resident_transportation r where r.id in ('00000000-0000-0000-0000-0000000b0002', '00000000-0000-0000-0000-0000000b0003');

-- ══ (paste the migration here) ══════════════════════════════════════════════

-- ══ PART B (after the migration) ════════════════════════════════════════════
do $t$
declare
  jim_vendor constant uuid := '4ded9758-50bf-4f97-92c6-5f08db832830';
  jim_rides  constant uuid[] := array['82388989-332f-4e1c-a8b6-b1ff920a123d','2ed05909-335b-46b9-a1e7-023c1d774f49',
    '3785f376-e39c-4096-8cc9-05bc9bc9d22a','3332fadd-d78d-4af6-b56f-75e98406d284','622575f5-637f-4c16-bbf5-f4c7e556b24c',
    'e9aade85-eb89-4b0b-8231-3c0ac9d82ccb','db2f0876-4a46-4a18-801e-321e3f238cef']::uuid[];
  out   text := '';
  res   jsonb;
  res2  jsonb;
  old   jsonb;
  n_cp0 int; n_cr0 int; n_cp1 int; n_cr1 int;
  gl_bank uuid;
  r record;
  cp_id uuid; cr_id uuid;
  tmp_ids uuid[] := array['00000000-0000-0000-0000-0000000b0011','00000000-0000-0000-0000-0000000b0012']::uuid[];
begin
  select count(*) into n_cp0 from contractor_payment;
  select count(*) into n_cr0 from check_register;
  gl_bank := payout_default_bank_account('LLC-0004');

  -- ── (a) Jim's 7 rides, dry run ──
  res := record_transport_payout('LLC-0004', jim_vendor, jim_rides, '2026-11-05', 455.00, 'ach', null, null, null, null, null, true);
  select count(*) into n_cp1 from contractor_payment;
  select count(*) into n_cr1 from check_register;
  out := out || E'\n(a) dry run: ' || res::text;
  out := out || format(E'\n(a) ok=%s llc=%s amount=%s rides=%s bank=%s (Golden Legacy default %s, bank llc %s) | rows written cp %s->%s cr %s->%s',
    res->>'ok', res->>'llc_id', res->>'amount', res->>'ride_count', res->>'bank_account_id', gl_bank,
    (select llc_id from bank_account where id = (res->>'bank_account_id')::uuid), n_cp0, n_cp1, n_cr0, n_cr1);
  for r in select e->>'home' home, e->>'resident' res_name, e->>'appointment_date' d, e->>'category_code' code, e->>'amount' amt, e->>'ride_llc_id' rl
             from jsonb_array_elements(res->'rides') e loop
    out := out || format(E'\n    %s  %-16s %-36s %s  code %s  %s', r.d, r.res_name, r.home, r.rl, r.code, r.amt);
  end loop;
  for r in select (select name from facility where id = (e->>'facility_id')::uuid) home, e->>'amount' amt, e->>'notes' note,
                  (select code from expense_category where id = (e->>'expense_category_id')::uuid) code
             from jsonb_array_elements(res->'allocations') e loop
    out := out || format(E'\n    alloc: %-36s code %s  %s  (%s)', r.home, r.code, r.amt, r.note);
  end loop;
  res2 := record_transport_payout('LLC-0012', jim_vendor, jim_rides[1:1], '2026-11-05', 65.00, 'ach', null, null, null, null, null, true);
  out := out || E'\n(a) same ride from LLC-0012: ' || res2::text;
  for r in select ride_id, paying_llc_id, home_name from transport_payout_rides(jim_rides) loop
    out := out || format(E'\n    screen: %s paying %s home %s', r.ride_id, r.paying_llc_id, r.home_name);
  end loop;

  -- ── (b) no override: new dry run = old dry run ──
  for r in select t.k, t.res as old_res from _t_old t loop
    if r.k = 'gina' then
      res := record_transport_payout((select llc_id from resident_transportation where id = '00000000-0000-0000-0000-0000000b0001'),
               (select vendor_id from resident_transportation where id = '00000000-0000-0000-0000-0000000b0001'),
               array['00000000-0000-0000-0000-0000000b0001']::uuid[], '2026-11-05',
               (select ride_total from resident_transportation where id = '00000000-0000-0000-0000-0000000b0001'),
               'ach', null, null, null, null, null, true);
    else
      select record_transport_payout(min(x.llc_id), (array_agg(x.vendor_id))[1], array_agg(x.id), '2026-11-05', sum(x.ride_total), 'ach', null, null, null, null, null, true)
        into res from resident_transportation x
       where x.id in ('00000000-0000-0000-0000-0000000b0002', '00000000-0000-0000-0000-0000000b0003');
    end if;
    out := out || format(E'\n(b) %s old: %s\n(b) %s new: %s\n(b) %s new minus added keys = old: %s | bank llc %s',
      r.k, r.old_res, r.k, res, r.k, (res - 'rides' - 'llc_id') = r.old_res,
      (select llc_id from bank_account where id = (res->>'bank_account_id')::uuid));
  end loop;
  res2 := record_transport_payout('LLC-0004', (select vendor_id from resident_transportation where id = '00000000-0000-0000-0000-0000000b0001'),
            array['00000000-0000-0000-0000-0000000b0001']::uuid[], '2026-11-05',
            (select ride_total from resident_transportation where id = '00000000-0000-0000-0000-0000000b0001'), 'ach', null, null, null, null, null, true);
  out := out || E'\n(b) Gina ride from LLC-0004: ' || res2::text;
  for r in select t.ride_id, t.paying_llc_id, x.llc_id, t.home_name from transport_payout_rides(array(select id from resident_transportation where notes = 'llc-override-test')) t
             join resident_transportation x on x.id = t.ride_id loop
    out := out || format(E'\n    screen: %s paying %s ride llc %s home %s', r.ride_id, r.paying_llc_id, r.llc_id, r.home_name);
  end loop;

  -- ── (d) record → void → restore on temporary Jim rides ──
  insert into resident_transportation (id, resident_id, appointment_date, appointment_category, driver_id, who_pays, notes)
  select v.id, src.resident_id, v.d::date, 'medical', '31f7394f-3dec-445f-8674-2bec70d924fc', 'llc', 'llc-override-test'
    from (values (tmp_ids[1], '82388989-332f-4e1c-a8b6-b1ff920a123d'::uuid, '2026-10-20'),
                 (tmp_ids[2], '2ed05909-335b-46b9-a1e7-023c1d774f49'::uuid, '2026-10-21')) v(id, src_ride, d)
    join resident_transportation src on src.id = v.src_ride;
  res := record_transport_payout('LLC-0004', jim_vendor, tmp_ids, '2026-11-05',
           (select sum(ride_total) from resident_transportation where id = any(tmp_ids)), 'ach', 'TEST-OVR', null, null, null, null, false);
  cp_id := (res->>'contractor_payment_id')::uuid; cr_id := (res->>'check_register_id')::uuid;
  out := out || E'\n(d) record: ' || res::text;
  out := out || format(E'\n(d) cp llc %s bank llc %s facility %s | cr llc %s | rides linked %s/2',
    (select llc_id from contractor_payment where id = cp_id),
    (select b.llc_id from contractor_payment c join bank_account b on b.id = c.bank_account_id where c.id = cp_id),
    (select facility_id from contractor_payment where id = cp_id),
    (select llc_id from check_register where id = cr_id),
    (select count(*) from resident_transportation where id = any(tmp_ids) and contractor_payment_id = cp_id));
  res2 := record_transport_payout('LLC-0004', jim_vendor, tmp_ids, '2026-11-05', 130, 'ach', null, null, null, null, null, true);
  out := out || E'\n(d) pay again: ' || res2::text;
  update check_register set status = 'void', voided_reason = 'test' where id = cr_id;
  out := out || format(E'\n(d) after void: cp %s, rides linked %s, payout_status %s',
    (select status from contractor_payment where id = cp_id),
    (select count(*) from resident_transportation where id = any(tmp_ids) and contractor_payment_id is not null),
    (select string_agg(payout_status, ',') from resident_transportation where id = any(tmp_ids)));
  update check_register set status = 'outstanding' where id = cr_id;
  out := out || format(E'\n(d) after restore: cp %s, rides linked %s',
    (select status from contractor_payment where id = cp_id),
    (select count(*) from resident_transportation where id = any(tmp_ids) and contractor_payment_id = cp_id));

  -- ── (c) existing rows unchanged ──
  for r in
    select b.k, b.n bn, b.h bh, a.n an, a.h ah from _t_hash b join (
      select 'cp' as k, count(*) as n, md5(coalesce(string_agg(to_jsonb(cp)::text, '|' order by cp.id), '')) as h
        from contractor_payment cp where (cp.payment_type = 'transportation' or cp.transport_ride_ids is not null) and cp.id is distinct from cp_id
      union all
      select 'cr', count(*), md5(coalesce(string_agg(to_jsonb(cr)::text, '|' order by cr.id), ''))
        from check_register cr where cr.id in (select check_register_id from contractor_payment
                                               where (payment_type = 'transportation' or transport_ride_ids is not null) and id is distinct from cp_id)
      union all
      select 'rides', count(*), md5(coalesce(string_agg(to_jsonb(rt)::text, '|' order by rt.id), ''))
        from resident_transportation rt where rt.notes is distinct from 'llc-override-test') a on a.k = b.k
  loop
    out := out || format(E'\n(c) %s: before %s rows %s / after %s rows %s -> %s', r.k, r.bn, r.bh, r.an, r.ah,
      case when r.bh = r.ah and r.bn = r.an then 'UNCHANGED' else 'CHANGED' end);
  end loop;

  raise exception 'ROLLBACK (test only)%', out;
end $t$;
