-- Tests for migration 20261117181500_audit_and_sync_hold_billing_flags.sql.
-- Everything runs in ONE transaction that ends in ROLLBACK.
--
-- !! This file CREATES OR REPLACES functions and triggers (it loads the migration
-- !! with \ir inside the transaction), so it is DDL. It is meant for the throwaway
-- !! local cluster:  bash scripts/verify-hold-flag-sync-sql.sh
-- !! Do not run it on live. The live-safe check is 1_dry_run_sync_all_flags.sql.
--
-- Needs 0_fixture.sql first (table shapes + the live pre-migration functions).
\set ON_ERROR_STOP on
begin;

create function pg_temp.ok(c boolean, msg text) returns void language plpgsql as $$
begin
  if c is not true then raise exception 'FAIL: %', msg; end if;
  raise notice 'PASS  %', msg;
end $$;

-- Fixture rows: A and B are plain residents, P has an active payment plan.
insert into resident (id, first_name, last_name) values
 ('aaaaaaaa-0000-0000-0000-000000000001','Test','A'),
 ('aaaaaaaa-0000-0000-0000-000000000002','Test','B'),
 ('aaaaaaaa-0000-0000-0000-000000000003','Test','P');
insert into resident (id, first_name, last_name, income_setup_status) values
 ('aaaaaaaa-0000-0000-0000-000000000004','Test','D','established');   -- income flags scenario
insert into billing_profile (resident_id, payer_name) values
 ('aaaaaaaa-0000-0000-0000-000000000004','Charity (Subsidy)');

-- ---------------------------------------------------------------------------
-- Control: the pre-migration (live) function really has both bugs. This makes
-- test (e) and (d) meaningful: they fail on the old function, pass on the new.
-- ---------------------------------------------------------------------------
insert into collection_payment_plan (resident_id) values ('aaaaaaaa-0000-0000-0000-000000000003');
do $$
declare v_before int; v_after int; v_err text;
begin
  select count(*) into v_before from resident_billing_flag x join billing_flag f on f.id=x.billing_flag_id
   where x.resident_id='aaaaaaaa-0000-0000-0000-000000000003' and f.derived_rule_key='payment_plan';
  perform pg_temp.ok(v_before = 1, 'control: plan trigger created the Payment Plan flag');

  perform public.sync_resident_billing_flags('aaaaaaaa-0000-0000-0000-000000000003');
  select count(*) into v_after from resident_billing_flag x join billing_flag f on f.id=x.billing_flag_id
   where x.resident_id='aaaaaaaa-0000-0000-0000-000000000003' and f.derived_rule_key='payment_plan';
  perform pg_temp.ok(v_after = 0, 'control: OLD sync deletes the Payment Plan flag (the bug)');

  begin
    perform public.sync_resident_billing_flags('aaaaaaaa-0000-0000-0000-000000000003');
    v_err := null;
  exception when others then v_err := sqlerrm; end;
  perform pg_temp.ok(v_err like '%_want%already exists%', 'control: OLD sync fails on a 2nd call in one txn (' || coalesce(v_err,'no error') || ')');
end $$;
drop table if exists _want;                       -- leave the temp table state clean
delete from resident_billing_flag where resident_id='aaaaaaaa-0000-0000-0000-000000000003';
delete from collection_payment_plan where resident_id='aaaaaaaa-0000-0000-0000-000000000003';

-- ---------------------------------------------------------------------------
-- Load the migration under test (inside this transaction).
-- ---------------------------------------------------------------------------
\ir ../../migrations/20261117181500_audit_and_sync_hold_billing_flags.sql

-- (a) a hold insert creates the Out of Facility flag
insert into resident_hold_event (id, resident_id, status)
values ('bbbbbbbb-0000-0000-0000-000000000001','aaaaaaaa-0000-0000-0000-000000000001','active');
select pg_temp.ok((select count(*) from resident_billing_flag x join billing_flag f on f.id=x.billing_flag_id
                    where x.resident_id='aaaaaaaa-0000-0000-0000-000000000001'
                      and f.name='Resident Out of Facility' and x.source='derived') = 1,
                  '(a) hold insert creates the Out of Facility flag');

-- (b) ending the hold removes it (update path), and deleting a hold does too
update resident_hold_event set status='ended' where id='bbbbbbbb-0000-0000-0000-000000000001';
select pg_temp.ok((select count(*) from resident_billing_flag x join billing_flag f on f.id=x.billing_flag_id
                    where x.resident_id='aaaaaaaa-0000-0000-0000-000000000001'
                      and f.name='Resident Out of Facility') = 0,
                  '(b) ending the hold removes the flag');
insert into resident_hold_event (id, resident_id, status)
values ('bbbbbbbb-0000-0000-0000-000000000002','aaaaaaaa-0000-0000-0000-000000000001','active');
delete from resident_hold_event where id='bbbbbbbb-0000-0000-0000-000000000002';
select pg_temp.ok((select count(*) from resident_billing_flag x join billing_flag f on f.id=x.billing_flag_id
                    where x.resident_id='aaaaaaaa-0000-0000-0000-000000000001'
                      and f.name='Resident Out of Facility') = 0,
                  '(b2) deleting an active hold removes the flag');

-- (c) DISMISSED ROWS ARE HISTORY: never deleted, never changed, never duplicated.
insert into resident_hold_event (id, resident_id, status)
values ('bbbbbbbb-0000-0000-0000-000000000003','aaaaaaaa-0000-0000-0000-000000000001','active');
update resident_billing_flag set dismissed_at = '2026-10-08 10:19:53-07', dismissed_by = 'test', dismissed_reason = 'He is back in home'
 where resident_id='aaaaaaaa-0000-0000-0000-000000000001'
   and billing_flag_id = (select id from billing_flag where derived_rule_key='out_of_facility');
create temp table _dis as
  select * from resident_billing_flag
   where resident_id='aaaaaaaa-0000-0000-0000-000000000001'
     and billing_flag_id = (select id from billing_flag where derived_rule_key='out_of_facility');
select pg_temp.ok((select count(*) from _dis where dismissed_at is not null) = 1, '(c) setup: A has one dismissed Out of Facility row');
create function pg_temp.dis_intact() returns boolean language sql as $f$
  select (select count(*) from resident_billing_flag where resident_id='aaaaaaaa-0000-0000-0000-000000000001'
            and billing_flag_id=(select billing_flag_id from _dis)) = 1
     and exists (select 1 from resident_billing_flag x join _dis d on d.id = x.id
                  where x.dismissed_at is not distinct from d.dismissed_at
                    and x.dismissed_by is not distinct from d.dismissed_by
                    and x.dismissed_reason is not distinct from d.dismissed_reason
                    and x.source = d.source and x.billing_flag_id = d.billing_flag_id)
$f$;

-- c1: survives a sync for the resident and a full sync while the hold is still active
select public.sync_resident_billing_flags('aaaaaaaa-0000-0000-0000-000000000001');
select public.sync_resident_billing_flags();
select pg_temp.ok(pg_temp.dis_intact(), '(c1) dismissed row survives sync(A) and sync(all) during the hold, unchanged');

-- c2: survives the hold ENDING (update path) and the hold being DELETED, and a full sync after
update resident_hold_event set status='ended' where id='bbbbbbbb-0000-0000-0000-000000000003';
select pg_temp.ok(pg_temp.dis_intact(), '(c2) dismissed row survives the hold ending (trigger), unchanged');
select public.sync_resident_billing_flags();
select pg_temp.ok(pg_temp.dis_intact(), '(c2b) dismissed row survives a full sync with no active hold, unchanged');
delete from resident_hold_event where id='bbbbbbbb-0000-0000-0000-000000000003';
select pg_temp.ok(pg_temp.dis_intact(), '(c2c) dismissed row survives the hold being deleted, unchanged');

-- c3: a NEW hold after a dismissed one. live has UNIQUE (resident_id, billing_flag_id), so a
-- second (fresh, active) row for the same resident + flag cannot exist. The sync leaves the
-- dismissed row alone and adds nothing; no error.
do $$
declare v_state text;
begin
  begin
    insert into resident_billing_flag (resident_id, billing_flag_id, billing_flag_name, group_key, source)
    select 'aaaaaaaa-0000-0000-0000-000000000001', billing_flag_id, billing_flag_name, group_key, 'derived' from _dis;
    v_state := 'inserted';
  exception when unique_violation then v_state := 'unique_violation'; end;
  perform pg_temp.ok(v_state = 'unique_violation',
    '(c3a) a second row for the same resident + flag is refused by resident_billing_flag_uq (this is why a new hold cannot get a fresh flag)');
end $$;
insert into resident_hold_event (id, resident_id, status)
values ('bbbbbbbb-0000-0000-0000-000000000004','aaaaaaaa-0000-0000-0000-000000000001','active');
select pg_temp.ok(pg_temp.dis_intact(), '(c3b) a NEW hold after a dismissed one: dismissed row untouched, no second row, no error');
delete from resident_hold_event where resident_id='aaaaaaaa-0000-0000-0000-000000000001';

-- c4: dismissed INCOME / profile rows whose condition no longer holds also survive, while an
-- ordinary (not dismissed) row in the same position is still removed (the guard is narrow).
-- D: income 'established' + a Charity profile => wanted: income_established, charity.
insert into resident_billing_flag (resident_id, billing_flag_id, billing_flag_name, group_key, source, dismissed_at, dismissed_reason)
select 'aaaaaaaa-0000-0000-0000-000000000004', id, name, group_key, 'derived', now(), 'Income established'
  from billing_flag where derived_rule_key = 'income_none';                   -- dismissed, NOT wanted
insert into resident_billing_flag (resident_id, billing_flag_id, billing_flag_name, group_key, source)
select 'aaaaaaaa-0000-0000-0000-000000000004', id, name, group_key, 'derived'
  from billing_flag where derived_rule_key = 'income_in_process';             -- active, NOT wanted
-- the wanted charity row already exists (earlier full syncs added it): dismiss it
update resident_billing_flag set dismissed_at = now(), dismissed_reason = 'Has income'
 where resident_id='aaaaaaaa-0000-0000-0000-000000000004'
   and billing_flag_id = (select id from billing_flag where derived_rule_key='charity');   -- dismissed, still wanted
select public.sync_resident_billing_flags();
select pg_temp.ok((select count(*) from resident_billing_flag x join billing_flag f on f.id=x.billing_flag_id
                    where x.resident_id='aaaaaaaa-0000-0000-0000-000000000004' and x.dismissed_at is not null
                      and f.derived_rule_key in ('income_none','charity')) = 2,
                  '(c4) dismissed income_none (not wanted) and dismissed charity (wanted) both survive a full sync');
select pg_temp.ok((select count(*) from resident_billing_flag x join billing_flag f on f.id=x.billing_flag_id
                    where x.resident_id='aaaaaaaa-0000-0000-0000-000000000004'
                      and f.derived_rule_key = 'income_in_process') = 0,
                  '(c4b) an ordinary (not dismissed) unwanted derived row is still removed');
select pg_temp.ok((select count(*) from resident_billing_flag x join billing_flag f on f.id=x.billing_flag_id
                    where x.resident_id='aaaaaaaa-0000-0000-0000-000000000004' and x.dismissed_at is null
                      and f.derived_rule_key = 'income_established') = 1,
                  '(c4c) the wanted income_established flag was added as a live row');

-- (d) repeated syncs in one transaction do not error; one UPDATE touching two residents fires the trigger twice
do $$
begin
  perform public.sync_resident_billing_flags('aaaaaaaa-0000-0000-0000-000000000001');
  perform public.sync_resident_billing_flags('aaaaaaaa-0000-0000-0000-000000000001');
  perform public.sync_resident_billing_flags();
  perform public.sync_resident_billing_flags();
  perform pg_temp.ok(true, '(d) four sync calls in one transaction, no error');
end $$;
insert into resident_hold_event (id, resident_id, status) values
 ('bbbbbbbb-0000-0000-0000-000000000005','aaaaaaaa-0000-0000-0000-000000000001','ended'),
 ('bbbbbbbb-0000-0000-0000-000000000006','aaaaaaaa-0000-0000-0000-000000000002','ended');
update resident_hold_event set status='active' where id in
 ('bbbbbbbb-0000-0000-0000-000000000005','bbbbbbbb-0000-0000-0000-000000000006');
-- A still has its dismissed row (one row, unchanged, no live flag added: see c3). B gets its first live flag.
select pg_temp.ok(pg_temp.dis_intact()
              and (select count(*) from resident_billing_flag x join billing_flag f on f.id=x.billing_flag_id
                    where f.derived_rule_key='out_of_facility' and x.resident_id='aaaaaaaa-0000-0000-0000-000000000002'
                      and x.dismissed_at is null) = 1,
                  '(d2) one UPDATE touching two residents: trigger ran twice, no error; A keeps its dismissed row, B gets a live flag');
delete from resident_hold_event where resident_id in
 ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-0000-0000-0000-000000000002');
select pg_temp.ok(pg_temp.dis_intact()
              and (select count(*) from resident_billing_flag x join billing_flag f on f.id=x.billing_flag_id
                    where f.derived_rule_key='out_of_facility' and x.resident_id='aaaaaaaa-0000-0000-0000-000000000002') = 0,
                  '(d3) ending B''s hold removes B''s live flag; A''s dismissed row still intact');

-- (e) the sync leaves a resident's Payment Plan flag untouched
insert into collection_payment_plan (resident_id) values ('aaaaaaaa-0000-0000-0000-000000000003');
create temp table _pp as
  select x.id from resident_billing_flag x join billing_flag f on f.id=x.billing_flag_id
   where x.resident_id='aaaaaaaa-0000-0000-0000-000000000003' and f.derived_rule_key='payment_plan';
select pg_temp.ok((select count(*) from _pp) = 1, '(e) setup: plan resident has the Payment Plan flag');
select public.sync_resident_billing_flags('aaaaaaaa-0000-0000-0000-000000000003');
select public.sync_resident_billing_flags();
insert into resident_hold_event (resident_id, status) values ('aaaaaaaa-0000-0000-0000-000000000003','active');  -- trigger path too
select pg_temp.ok((select count(*) from resident_billing_flag where id in (select id from _pp)) = 1,
                  '(e) Payment Plan flag row (same id) survives sync(P), sync(all) and a hold insert');
delete from resident_hold_event where resident_id='aaaaaaaa-0000-0000-0000-000000000003';
select pg_temp.ok((select count(*) from resident_billing_flag where id in (select id from _pp)) = 1,
                  '(e2) Payment Plan flag survives the hold ending too');

-- (f) a failure inside the sync does not roll back the hold save
alter table resident_billing_flag add constraint test_block_ooF
  check (billing_flag_name is distinct from 'Resident Out of Facility') not valid;
insert into resident_hold_event (id, resident_id, status)
values ('bbbbbbbb-0000-0000-0000-000000000007','aaaaaaaa-0000-0000-0000-000000000002','active');
select pg_temp.ok((select count(*) from resident_hold_event where id='bbbbbbbb-0000-0000-0000-000000000007') = 1,
                  '(f) hold row is saved even though the flag sync failed (WARNING above is expected)');
select pg_temp.ok((select count(*) from resident_billing_flag x join billing_flag f on f.id=x.billing_flag_id
                    where x.resident_id='aaaaaaaa-0000-0000-0000-000000000002' and f.derived_rule_key='out_of_facility') = 0,
                  '(f2) the failed sync left no partial flag behind');
update resident_hold_event set status='ended' where id='bbbbbbbb-0000-0000-0000-000000000007';
select pg_temp.ok((select status from resident_hold_event where id='bbbbbbbb-0000-0000-0000-000000000007') = 'ended',
                  '(f3) hold update also saves when the sync fails');
alter table resident_billing_flag drop constraint test_block_ooF;

-- (g) audit rows were written for both tables
select pg_temp.ok((select count(*) from audit_log where entity_type='resident_hold_event' and action='insert') > 0
              and (select count(*) from audit_log where entity_type='resident_billing_flag' and action='insert') > 0
              and (select count(*) from audit_log where entity_type='resident_billing_flag' and action='delete') > 0,
                  '(g) audit_log has insert rows for holds and flags and delete rows for flags');

-- Global guard: no dismissed row was removed at any point in this file.
select pg_temp.ok(pg_temp.dis_intact()
              and (select count(*) from resident_billing_flag where dismissed_at is not null) = 3,
                  '(z) at the end: all 3 dismissed rows (A out_of_facility; D income_none, charity) are still present');

rollback;
