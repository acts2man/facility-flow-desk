-- Transportation payouts honor the paying-company override (staff.payout_llc_override),
-- migration 20261117002022_transport_payout_paying_llc_override.sql.
--
--   paying company  = coalesce(staff.payout_llc_override via vendor.staff_id, ride.llc_id)
--   cost company    = ride.llc_id (the resident's home company), never rewritten
--
-- Fixture world: Ann lives at Elm (LLC-0002, facility f2) from Oct 11, so her
-- rides cost LLC-0002. Timoci's staff row carries the override LLC-0001 (Oak),
-- the way Timoci Nakalevu (Jim) carries LLC-0004 live; Oak has its own bank
-- account (b002). Gina has no staff link: today's behavior must not move.
--
-- Everything runs in one transaction that ends in ROLLBACK, so it is safe to
-- run on a throwaway database or inside BEGIN ... ROLLBACK on live (it only
-- writes test rows). Every check is recorded and the full list printed. Runs
-- after 10.
\set ON_ERROR_STOP on
begin;

create temp table proof_result (n serial, ok boolean, name text, detail text);
create or replace function pg_temp.proof(label text, ok boolean, detail text default null) returns void language sql as $$
  insert into proof_result (ok, name, detail) values (coalesce(ok, false), label, detail) $$;
-- the error text when the statement is refused, NULL when it goes through.
create or replace function pg_temp.err(stmt text) returns text language plpgsql as $$
begin
  begin execute stmt; exception when others then return sqlerrm; end;
  return null;
end $$;
create or replace function pg_temp.rec(p_llc text, p_vendor uuid, ids uuid[], amt numeric, ref text,
                                       dry boolean default false, bank uuid default null)
returns jsonb language sql as $$
  select record_transport_payout(p_llc, p_vendor, ids, '2026-10-26', amt, 'ach', ref, bank, null, null, null, dry)
$$;

select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000004a1', false);
select set_config('test.can_run_payout', 'on', false);

-- Timoci's staff row: paid by Oak (LLC-0001) whichever home the ride was at.
insert into staff (id, first_name, last_name, payout_llc_override)
values ('00000000-0000-0000-0000-00000000f001', 'Timoci', 'Nakalevu', 'LLC-0001');
update transport_driver set base_rate = 80 where driver_key = 'timoci_nakalevu';
update transport_driver set base_rate = 100 where driver_key = 'gina_walker';

-- Ann (Elm, LLC-0002). Timoci: T1 LLC pays, T2 backbilled. Gina: G1 LLC pays.
insert into resident_transportation (id, resident_id, appointment_date, appointment_category, driver_id, who_pays, resident_pay_method)
select v.id::uuid, '00000000-0000-0000-0000-0000000002e1', v.d::date, 'medical', d.id, v.who, v.how
  from (values ('00000000-0000-0000-0000-00000000a101', '2026-10-12', 'timoci_nakalevu', 'llc', null),
               ('00000000-0000-0000-0000-00000000a102', '2026-10-13', 'timoci_nakalevu', 'resident_rp', 'backbill'),
               ('00000000-0000-0000-0000-00000000a103', '2026-10-14', 'gina_walker', 'llc', null)) v(id, d, k, who, how)
  join transport_driver d on d.driver_key = v.k;

create temp table before_counts as select (select count(*) from contractor_payment) cp, (select count(*) from check_register) cr;

-- ── 1. the rule ──
select pg_temp.proof('rides are costed to the resident''s company (LLC-0002), untouched by the override',
  (select bool_and(llc_id = 'LLC-0002') and count(*) = 3 from resident_transportation
    where id::text like '00000000-0000-0000-0000-00000000a10%'));
select pg_temp.proof('override driver: paying company is the override (LLC-0001), whatever the ride company',
  transport_ride_paying_llc('00000000-0000-0000-0000-00000000a002', 'LLC-0002') = 'LLC-0001'
  and transport_ride_paying_llc('00000000-0000-0000-0000-00000000a002', 'LLC-0007') = 'LLC-0001'
  and transport_ride_paying_llc('00000000-0000-0000-0000-00000000a002', null) = 'LLC-0001');
select pg_temp.proof('no linked staff: paying company = ride company (today''s behavior)',
  transport_ride_paying_llc('00000000-0000-0000-0000-00000000a001', 'LLC-0002') = 'LLC-0002');
select pg_temp.proof('unknown or NULL vendor: ride company',
  transport_ride_paying_llc(gen_random_uuid(), 'LLC-0002') = 'LLC-0002'
  and transport_ride_paying_llc(null, 'LLC-0002') = 'LLC-0002');
update staff set payout_llc_override = '  ' where id = '00000000-0000-0000-0000-00000000f001';
select pg_temp.proof('a blank override is no override',
  transport_ride_paying_llc('00000000-0000-0000-0000-00000000a002', 'LLC-0002') = 'LLC-0002');
update staff set payout_llc_override = null where id = '00000000-0000-0000-0000-00000000f001';
select pg_temp.proof('linked staff with no override: ride company',
  transport_ride_paying_llc('00000000-0000-0000-0000-00000000a002', 'LLC-0002') = 'LLC-0002');
update staff set payout_llc_override = 'LLC-0001' where id = '00000000-0000-0000-0000-00000000f001';
select pg_temp.proof('clients cannot be handed the allocation helper, but may ask who pays',
  has_function_privilege('authenticated', 'public.transport_ride_paying_llc(uuid, text)', 'execute')
  and not has_function_privilege('anon', 'public.transport_ride_paying_llc(uuid, text)', 'execute')
  and not has_function_privilege('authenticated', 'public.transport_payout_allocations(uuid[], text)', 'execute'));

-- ── 1b. the page's lookup works for the payout tier WITHOUT finance access ──
-- Fixture: has_finance_access() is false, can_run_payout() follows test.can_run_payout.
-- The role `authenticated` has NO table grants here, which stands in for the live
-- finance-only vendor table: a direct read is refused, the lookup function is not.
select pg_temp.proof('setup: payout access on, finance access off',
  public.can_run_payout() and not public.has_finance_access());
do $$
declare v_n int; v_override text; v_staff uuid; v_direct_denied boolean; v_staff_denied boolean;
begin
  set local role authenticated;
  select count(*), max(payout_llc_override), max(staff_id::text)::uuid into v_n, v_override, v_staff
    from public.transport_driver_pay_info(array['00000000-0000-0000-0000-00000000a002', '00000000-0000-0000-0000-00000000a001']::uuid[]);
  begin perform 1 from public.vendor limit 1; v_direct_denied := false;
  exception when insufficient_privilege then v_direct_denied := true; end;
  begin perform 1 from public.staff limit 1; v_staff_denied := false;
  exception when insufficient_privilege then v_staff_denied := true; end;
  reset role;
  perform pg_temp.proof('payout-tier user, no finance access: a direct read of vendor / staff is refused (why the old page read failed)',
    v_direct_denied and v_staff_denied);
  perform pg_temp.proof('same user: the lookup returns Timoci''s staff link and override LLC-0001, and nothing for Gina (no staff link)',
    v_n = 1 and v_override = 'LLC-0001' and v_staff = '00000000-0000-0000-0000-00000000f001');
end $$;
select set_config('test.can_run_payout', 'off', false);
select pg_temp.proof('a user with neither payout nor finance access is refused (42501)',
  pg_temp.err($q$select * from public.transport_driver_pay_info(array['00000000-0000-0000-0000-00000000a002']::uuid[])$q$) ilike '%not authorized%');
select set_config('test.can_run_payout', 'on', false);
select pg_temp.proof('lookup is not granted to anon, is granted to authenticated',
  not has_function_privilege('anon', 'public.transport_driver_pay_info(uuid[])', 'execute')
  and has_function_privilege('authenticated', 'public.transport_driver_pay_info(uuid[])', 'execute'));
update staff set payout_llc_override = '  ' where id = '00000000-0000-0000-0000-00000000f001';
select pg_temp.proof('a blank override comes back as no override',
  (select payout_llc_override is null from public.transport_driver_pay_info(array['00000000-0000-0000-0000-00000000a002']::uuid[])));
update staff set payout_llc_override = 'LLC-0001' where id = '00000000-0000-0000-0000-00000000f001';

-- ── 2. refusals: the paying company is the only one a ride can be paid from ──
select pg_temp.proof('override driver paid from the RIDE company is refused',
  (select (pg_temp.rec('LLC-0002', '00000000-0000-0000-0000-00000000a002', array['00000000-0000-0000-0000-00000000a101']::uuid[], 80, 'X1', true))->>'error') ilike '%different LLC%');
select pg_temp.proof('override driver: no payment was written by that refusal',
  (select count(*) = 0 from contractor_payment where vendor_id = '00000000-0000-0000-0000-00000000a002' and transport_ride_ids && array['00000000-0000-0000-0000-00000000a101']::uuid[]));
select pg_temp.proof('wrong paying LLC for a driver with no override is refused',
  (select (pg_temp.rec('LLC-0001', '00000000-0000-0000-0000-00000000a001', array['00000000-0000-0000-0000-00000000a103']::uuid[], 100, 'X2', true))->>'error') ilike '%different LLC%');
select pg_temp.proof('an unrelated LLC for the override driver is refused too',
  (select (pg_temp.rec('LLC-0007', '00000000-0000-0000-0000-00000000a002', array['00000000-0000-0000-0000-00000000a101']::uuid[], 80, 'X3', true))->>'error') ilike '%different LLC%');
select pg_temp.proof('the paying company''s bank account is required (the cost company''s is refused)',
  (select (pg_temp.rec('LLC-0001', '00000000-0000-0000-0000-00000000a002', array['00000000-0000-0000-0000-00000000a101']::uuid[], 80, 'X4', true,
                       '00000000-0000-0000-0000-00000000b001'))->>'error') ilike '%does not belong%');
select pg_temp.proof('allocations helper returns NULL when a ride is not paid from the given company',
  transport_payout_allocations(array['00000000-0000-0000-0000-00000000a101']::uuid[], 'LLC-0002') is null
  and transport_payout_allocations(array['00000000-0000-0000-0000-00000000a103']::uuid[], 'LLC-0001') is null);

-- ── 3. override driver: dry run, then recorded for real ──
create temp table dry as select pg_temp.rec('LLC-0001', '00000000-0000-0000-0000-00000000a002',
  array['00000000-0000-0000-0000-00000000a101', '00000000-0000-0000-0000-00000000a102']::uuid[], 160, 'T-1', true) r;
select pg_temp.proof('dry run ok from the paying company; bank defaults to ITS only account (Oak)',
  (select (r->>'ok')::boolean and (r->>'amount')::numeric = 160 and r->>'bank_account_id' = '00000000-0000-0000-0000-00000000b002' from dry),
  (select r::text from dry));
select pg_temp.proof('dry run lines: 240 (no resident) + 960 (Ann), both on Elm (the resident''s home), none on Oak',
  (select count(*) = 2
      and count(*) filter (where (a->>'expense_category_id')::uuid = (select id from expense_category where code = '240')
                             and a->>'resident_id' is null and (a->>'amount')::numeric = 80) = 1
      and count(*) filter (where (a->>'expense_category_id')::uuid = (select id from expense_category where code = '960')
                             and a->>'resident_id' = '00000000-0000-0000-0000-0000000002e1' and (a->>'amount')::numeric = 80) = 1
      and bool_and(a->>'facility_id' = '00000000-0000-0000-0000-0000000000f2')
    from dry, jsonb_array_elements(r->'allocations') a));
select pg_temp.proof('dry run wrote nothing',
  (select b.cp = (select count(*) from contractor_payment) and b.cr = (select count(*) from check_register) from before_counts b));

create temp table pay1 as select pg_temp.rec('LLC-0001', '00000000-0000-0000-0000-00000000a002',
  array['00000000-0000-0000-0000-00000000a101', '00000000-0000-0000-0000-00000000a102']::uuid[], 160, 'T-1') r;
create temp table ids1 as select (r->>'contractor_payment_id')::uuid cp, (r->>'check_register_id')::uuid cr from pay1;
select pg_temp.proof('recorded', (select (r->>'ok')::boolean from pay1), (select r::text from pay1));
select pg_temp.proof('check register: paid FROM Oak (LLC-0001) on Oak''s account, coded to Elm''s home',
  (select cr.llc_id = 'LLC-0001' and cr.bank_account_id = '00000000-0000-0000-0000-00000000b002' and cr.amount = 160
          and jsonb_array_length(cr.allocations) = 2
          and (select bool_and(a->>'facility_id' = '00000000-0000-0000-0000-0000000000f2') from jsonb_array_elements(cr.allocations) a)
     from check_register cr where cr.id = (select cr from ids1)));
select pg_temp.proof('1099 ledger row: issued by Oak (LLC-0001), carries Timoci''s staff id, single cost home = Elm',
  (select cp.llc_id = 'LLC-0001' and cp.staff_id = '00000000-0000-0000-0000-00000000f001'
          and cp.facility_id = '00000000-0000-0000-0000-0000000000f2' and cp.payment_type = 'transportation' and cp.net_amount = 160
     from contractor_payment cp where cp.id = (select cp from ids1)));
select pg_temp.proof('rides paid, and still costed to LLC-0002 (no ride row rewritten)',
  (select bool_and(payout_status = 'paid' and llc_id = 'LLC-0002' and contractor_payment_id = (select cp from ids1))
     from resident_transportation where id in ('00000000-0000-0000-0000-00000000a101', '00000000-0000-0000-0000-00000000a102')));
-- 960 backbill: the backbilled ride keeps its PNI charge for the resident and its 960 line.
select pg_temp.proof('960 backbill case: backbilled ride still has its PNI charge; the check carries a 960 line for Ann on Elm',
  (select pni_transaction_id is not null from resident_transportation where id = '00000000-0000-0000-0000-00000000a102')
  and (select count(*) = 1 from check_register cr, jsonb_array_elements(cr.allocations) a
        where cr.id = (select cr from ids1)
          and (a->>'expense_category_id')::uuid = (select id from expense_category where code = '960')
          and a->>'resident_id' = '00000000-0000-0000-0000-0000000002e1' and a->>'facility_id' = '00000000-0000-0000-0000-0000000000f2'));
select pg_temp.proof('paying the same rides twice is still refused',
  (select (pg_temp.rec('LLC-0001', '00000000-0000-0000-0000-00000000a002', array['00000000-0000-0000-0000-00000000a101']::uuid[], 80, 'T-2', true))->>'error') ilike '%already paid%');

-- ── 4. a driver with no override: exactly as before ──
create temp table pay2 as select pg_temp.rec('LLC-0002', '00000000-0000-0000-0000-00000000a001',
  array['00000000-0000-0000-0000-00000000a103']::uuid[], 100, 'G-1') r;
select pg_temp.proof('no-override driver: paid from the ride company, its bank account, coded to its home',
  (select (r->>'ok')::boolean from pay2)
  and (select cr.llc_id = 'LLC-0002' and cr.bank_account_id = '00000000-0000-0000-0000-00000000b001'
          and (select bool_and(a->>'facility_id' = '00000000-0000-0000-0000-0000000000f2') from jsonb_array_elements(cr.allocations) a)
     from check_register cr where cr.id = (select (r->>'check_register_id')::uuid from pay2))
  and (select cp.llc_id = 'LLC-0002' and cp.staff_id is null from contractor_payment cp where cp.id = (select (r->>'contractor_payment_id')::uuid from pay2)));

-- ── 5. void, then restore ──
update contractor_payment set status = 'voided' where id = (select cp from ids1);
select pg_temp.proof('void: check void, both rides unpaid again',
  (select status = 'void' from check_register where id = (select cr from ids1))
  and (select bool_and(payout_status = 'unpaid' and contractor_payment_id is null) from resident_transportation
        where id in ('00000000-0000-0000-0000-00000000a101', '00000000-0000-0000-0000-00000000a102')));
select pg_temp.proof('restore on the payment while its check is void is still refused',
  pg_temp.err(format($q$update contractor_payment set status = 'recorded' where id = %L$q$, (select cp from ids1))) ilike '%Restore this payout''s check%');

-- 5a. the override is removed while the payout is void: the rides would now be
-- paid by Elm, not Oak, so the restore is refused and changes nothing.
update staff set payout_llc_override = null where id = '00000000-0000-0000-0000-00000000f001';
select pg_temp.proof('restore refused once the override no longer points at the payment''s company',
  pg_temp.err(format($q$update check_register set status = 'outstanding' where id = %L$q$, (select cr from ids1))) ilike '%can''t be restored%');
select pg_temp.proof('refused restore changed nothing: still void, rides unpaid',
  (select status = 'void' from check_register where id = (select cr from ids1))
  and (select status = 'voided' from contractor_payment where id = (select cp from ids1))
  and (select bool_and(payout_status = 'unpaid') from resident_transportation
        where id in ('00000000-0000-0000-0000-00000000a101', '00000000-0000-0000-0000-00000000a102')));

-- 5b. the override moves to a third company: refused as well.
update staff set payout_llc_override = 'LLC-0007' where id = '00000000-0000-0000-0000-00000000f001';
select pg_temp.proof('restore refused when the override now names another company',
  pg_temp.err(format($q$update check_register set status = 'outstanding' where id = %L$q$, (select cr from ids1))) ilike '%can''t be restored%');

-- 5c. the override is back: restore works, rides paid by the same payment, coding unchanged.
update staff set payout_llc_override = 'LLC-0001' where id = '00000000-0000-0000-0000-00000000f001';
update check_register set status = 'outstanding' where id = (select cr from ids1);
select pg_temp.proof('void then restore still works: payment recorded, both rides paid by it, still costed to LLC-0002',
  (select status = 'recorded' from contractor_payment where id = (select cp from ids1))
  and (select bool_and(contractor_payment_id = (select cp from ids1) and payout_status = 'paid' and llc_id = 'LLC-0002')
         from resident_transportation where id in ('00000000-0000-0000-0000-00000000a101', '00000000-0000-0000-0000-00000000a102')));

-- 5d. the restore re-checks the cost home too: Ann moved to another Elm-company
-- home for the ride dates, so the cost belongs on that home's books and the
-- restore is refused.
update contractor_payment set status = 'voided' where id = (select cp from ids1);
insert into facility (id, name, llc_id) values ('00000000-0000-0000-0000-0000000000f3', 'Elm Two', 'LLC-0002');
insert into room values ('00000000-0000-0000-0000-000000000103', '00000000-0000-0000-0000-0000000000f3');
insert into bed values ('00000000-0000-0000-0000-0000000001c1', '00000000-0000-0000-0000-000000000103');
insert into assignment values ('00000000-0000-0000-0000-0000000003a3', '00000000-0000-0000-0000-0000000002e1',
  '00000000-0000-0000-0000-0000000001c1', '2026-10-12', null, 'active', '2026-10-12');
select pg_temp.proof('a ride whose home changed since payment can''t be restored (coding no longer matches)',
  pg_temp.err(format($q$update check_register set status = 'outstanding' where id = %L$q$, (select cr from ids1))) is not null);
delete from assignment where id = '00000000-0000-0000-0000-0000000003a3';

-- 5e. the driver with no override: void and restore round-trip exactly as before.
update contractor_payment set status = 'voided' where id = (select (r->>'contractor_payment_id')::uuid from pay2);
select pg_temp.proof('no-override driver: void frees the ride',
  (select payout_status = 'unpaid' from resident_transportation where id = '00000000-0000-0000-0000-00000000a103'));
update check_register set status = 'outstanding' where id = (select (r->>'check_register_id')::uuid from pay2);
select pg_temp.proof('no-override driver: restore re-marks the ride paid',
  (select payout_status = 'paid' from resident_transportation where id = '00000000-0000-0000-0000-00000000a103')
  and (select status = 'recorded' from contractor_payment where id = (select (r->>'contractor_payment_id')::uuid from pay2)));

-- ── 6. one payout can span both halves of the month (the flat "due now" list pays everything owed at once) ──
-- Rides on Oct 15 and Oct 16 sit in different pay periods; one payment still covers both,
-- from the paying company, with the period taken from the rides themselves.
insert into resident_transportation (id, resident_id, appointment_date, appointment_category, driver_id, who_pays)
select v.id::uuid, '00000000-0000-0000-0000-0000000002e1', v.d::date, 'medical', d.id, 'llc'
  from (values ('00000000-0000-0000-0000-00000000a104', '2026-10-15'), ('00000000-0000-0000-0000-00000000a105', '2026-10-16')) v(id, d)
  cross join transport_driver d where d.driver_key = 'timoci_nakalevu';
create temp table span as select pg_temp.rec('LLC-0001', '00000000-0000-0000-0000-00000000a002',
  array['00000000-0000-0000-0000-00000000a104', '00000000-0000-0000-0000-00000000a105']::uuid[], 160, 'T-SPAN') r;
select pg_temp.proof('rides from both halves of the month (Oct 15 and Oct 16) are ONE payout from the paying company',
  (select (r->>'ok')::boolean from span)
  and (select count(*) = 1 and bool_and(cp.llc_id = 'LLC-0001' and cp.net_amount = 160
                                    and cp.period_start = '2026-10-15' and cp.period_end = '2026-10-16')
         from contractor_payment cp where cp.id = (select (r->>'contractor_payment_id')::uuid from span))
  and (select bool_and(payout_status = 'paid' and llc_id = 'LLC-0002') from resident_transportation
        where id in ('00000000-0000-0000-0000-00000000a104', '00000000-0000-0000-0000-00000000a105')),
  (select r::text from span));

\o
select n, case when ok then 'PASS' else 'FAIL' end as result, name, left(coalesce(detail, ''), 160) as detail from proof_result order by n;
do $$
declare v_total int; v_ok int;
begin
  select count(*), count(*) filter (where ok) into v_total, v_ok from proof_result;
  if v_ok <> v_total then
    raise exception 'paying-LLC proofs: % of % FAILED', v_total - v_ok, v_total;
  end if;
  raise notice 'paying-LLC proofs: %/% passed', v_ok, v_total;
end $$;
rollback;
\echo 'transportation rides paying-company override: all checks passed'
