-- Tests for migration 20261117180100_audit_and_sync_hold_billing_flags.sql.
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
\ir ../../migrations/20261117180100_audit_and_sync_hold_billing_flags.sql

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

-- (c) a dismissed flag is not re-added (not by the trigger, not by a full sync)
insert into resident_hold_event (id, resident_id, status)
values ('bbbbbbbb-0000-0000-0000-000000000003','aaaaaaaa-0000-0000-0000-000000000001','active');
update resident_billing_flag set dismissed_at = now(), dismissed_by = 'test', dismissed_reason = 'test'
 where resident_id='aaaaaaaa-0000-0000-0000-000000000001'
   and billing_flag_id = (select id from billing_flag where derived_rule_key='out_of_facility');
select public.sync_resident_billing_flags('aaaaaaaa-0000-0000-0000-000000000001');
select public.sync_resident_billing_flags();
insert into resident_hold_event (id, resident_id, status)             -- 2nd active hold fires the trigger again
values ('bbbbbbbb-0000-0000-0000-000000000004','aaaaaaaa-0000-0000-0000-000000000001','active');
select pg_temp.ok((select count(*) from resident_billing_flag where resident_id='aaaaaaaa-0000-0000-0000-000000000001'
                      and billing_flag_id=(select id from billing_flag where derived_rule_key='out_of_facility')) = 1
              and (select dismissed_at is not null from resident_billing_flag where resident_id='aaaaaaaa-0000-0000-0000-000000000001'
                      and billing_flag_id=(select id from billing_flag where derived_rule_key='out_of_facility')),
                  '(c) dismissed flag stays one dismissed row, not re-added');
delete from resident_hold_event where resident_id='aaaaaaaa-0000-0000-0000-000000000001';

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
-- A's dismissed row was removed when A's holds were deleted above (the condition
-- ended, so the dismissal ended with it); re-activating A therefore gets a fresh
-- flag. B gets its first. Both are live (not dismissed), one row each.
select pg_temp.ok((select count(*) from resident_billing_flag x join billing_flag f on f.id=x.billing_flag_id
                    where f.derived_rule_key='out_of_facility'
                      and x.resident_id in ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-0000-0000-0000-000000000002')
                      and x.dismissed_at is null) = 2
              and (select count(distinct resident_id) from resident_billing_flag x join billing_flag f on f.id=x.billing_flag_id
                    where f.derived_rule_key='out_of_facility'
                      and x.resident_id in ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-0000-0000-0000-000000000002')) = 2,
                  '(d2) one UPDATE touching two residents: trigger ran twice, no error, A and B each get one live flag');
delete from resident_hold_event where resident_id in
 ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-0000-0000-0000-000000000002');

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

rollback;
