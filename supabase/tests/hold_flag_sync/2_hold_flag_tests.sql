-- Tests for migration 20261118043100_audit_and_sync_hold_billing_flags.sql.
-- Everything runs in ONE transaction that ends in ROLLBACK.
--
-- !! This file CREATES OR REPLACES functions and triggers (it loads the migration
-- !! with \ir inside the transaction), so it is DDL. It is meant for the throwaway
-- !! local cluster:  bash scripts/verify-hold-flag-sync-sql.sh
-- !! Do not run it on live. The live-safe check is 1_dry_run_sync_all_flags.sql.
--
-- Needs 0_fixture.sql first (table shapes, the live pre-migration functions and the
-- live FULL unique index). The two migrations are then loaded in deploy order: the
-- partial-index migration (20261118043000), then the sync (20261118043100).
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
 ('aaaaaaaa-0000-0000-0000-000000000003','Test','P'),
 ('aaaaaaaa-0000-0000-0000-000000000005','Test','E');                   -- Undo scenario
insert into resident (id, first_name, last_name, income_setup_status) values
 ('aaaaaaaa-0000-0000-0000-000000000006','Test','F','not_started'),       -- income_none + charity, both dismissed
 ('aaaaaaaa-0000-0000-0000-000000000004','Test','D','established');   -- income flags scenario
insert into billing_profile (resident_id, payer_name) values
 ('aaaaaaaa-0000-0000-0000-000000000004','Charity (Subsidy)'),
 ('aaaaaaaa-0000-0000-0000-000000000006','Charity (Subsidy)');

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
\ir ../../migrations/20261118043000_resident_billing_flag_active_unique.sql
\ir ../../migrations/20261118043100_audit_and_sync_hold_billing_flags.sql

select pg_temp.ok((select count(*) from pg_indexes where tablename='resident_billing_flag' and indexname='resident_billing_flag_uq') = 0
              and (select indexdef from pg_indexes where indexname='resident_billing_flag_active_uq') like '%WHERE (dismissed_at IS NULL)%',
                  '(idx) the full unique index is gone; the partial one (WHERE dismissed_at IS NULL) replaced it');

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

-- Helpers for the dismissal scenarios.
create function pg_temp.n_rows(p_res uuid, p_key text, p_dismissed boolean) returns int language sql as $f$
  select count(*)::int from resident_billing_flag x join billing_flag f on f.id = x.billing_flag_id
   where x.resident_id = p_res and f.derived_rule_key = p_key and (x.dismissed_at is not null) = p_dismissed
$f$;

-- (c) "Resident Out of Facility": a dismissal covers ONLY the hold it was made for.
-- A = 'aaaa…01'.  hold C1 started 2026-10-01, flag dismissed 2026-10-08 (during C1).
insert into resident_hold_event (id, resident_id, status, hold_start)
values ('cccccccc-0000-0000-0000-000000000001','aaaaaaaa-0000-0000-0000-000000000001','active','2026-10-01 08:00-07');
update resident_billing_flag set dismissed_at = '2026-10-08 10:19:53-07', dismissed_by = 'test', dismissed_reason = 'He is back in home'
 where resident_id='aaaaaaaa-0000-0000-0000-000000000001'
   and billing_flag_id = (select id from billing_flag where derived_rule_key='out_of_facility');
create temp table _dis as
  select * from resident_billing_flag
   where resident_id='aaaaaaaa-0000-0000-0000-000000000001'
     and billing_flag_id = (select id from billing_flag where derived_rule_key='out_of_facility');
select pg_temp.ok((select count(*) from _dis where dismissed_at is not null) = 1, '(c) setup: A has one dismissed Out of Facility row for hold C1');
create function pg_temp.dis_intact() returns boolean language sql as $f$
  select exists (select 1 from resident_billing_flag x join _dis d on d.id = x.id
                  where x.dismissed_at is not distinct from d.dismissed_at
                    and x.dismissed_by is not distinct from d.dismissed_by
                    and x.dismissed_reason is not distinct from d.dismissed_reason
                    and x.source = d.source and x.billing_flag_id = d.billing_flag_id
                    and x.resident_id = d.resident_id and x.created_at = d.created_at)
     and pg_temp.n_rows('aaaaaaaa-0000-0000-0000-000000000001','out_of_facility',true) = 1
$f$;

-- c1: while the SAME hold is still active, the dismissal suppresses the flag (no fresh row)
select public.sync_resident_billing_flags('aaaaaaaa-0000-0000-0000-000000000001');
select public.sync_resident_billing_flags();
select pg_temp.ok(pg_temp.dis_intact() and pg_temp.n_rows('aaaaaaaa-0000-0000-0000-000000000001','out_of_facility',false) = 0,
                  '(c1) dismissed row survives sync(A) and sync(all) and still suppresses the flag for the SAME hold');

-- c2: ending the hold, a full sync, and deleting the hold never touch the dismissed row
update resident_hold_event set status='ended' where id='cccccccc-0000-0000-0000-000000000001';
select pg_temp.ok(pg_temp.dis_intact(), '(c2) dismissed row survives the hold ending (trigger), unchanged');
select public.sync_resident_billing_flags();
select pg_temp.ok(pg_temp.dis_intact(), '(c2b) dismissed row survives a full sync with no active hold, unchanged');
delete from resident_hold_event where id='cccccccc-0000-0000-0000-000000000001';
select pg_temp.ok(pg_temp.dis_intact(), '(c2c) dismissed row survives the hold being deleted, unchanged');

-- c3: a NEW hold (C2, started 2026-11-10, after the dismissal) gets a FRESH active flag
-- next to the dismissed one.
insert into resident_hold_event (id, resident_id, status, hold_start)
values ('cccccccc-0000-0000-0000-000000000002','aaaaaaaa-0000-0000-0000-000000000001','active','2026-11-10 08:00-08');
select pg_temp.ok(pg_temp.dis_intact()
              and pg_temp.n_rows('aaaaaaaa-0000-0000-0000-000000000001','out_of_facility',false) = 1
              and (select source = 'derived' and created_by = 'system' and id <> (select id from _dis)
                     from resident_billing_flag where resident_id='aaaaaaaa-0000-0000-0000-000000000001'
                      and billing_flag_id = (select billing_flag_id from _dis) and dismissed_at is null),
                  '(c3) a NEW hold after a dismissal creates a fresh active flag; the old dismissed row stays, unchanged');
select public.sync_resident_billing_flags('aaaaaaaa-0000-0000-0000-000000000001');
select public.sync_resident_billing_flags();
select pg_temp.ok(pg_temp.dis_intact() and pg_temp.n_rows('aaaaaaaa-0000-0000-0000-000000000001','out_of_facility',false) = 1,
                  '(c3b) repeated syncs add no duplicate: still exactly 1 dismissed + 1 active');
do $$
declare v_state text;
begin
  begin
    insert into resident_billing_flag (resident_id, billing_flag_id, billing_flag_name, group_key, source)
    select 'aaaaaaaa-0000-0000-0000-000000000001', billing_flag_id, billing_flag_name, group_key, 'derived' from _dis;
    v_state := 'inserted';
  exception when unique_violation then v_state := 'unique_violation'; end;
  perform pg_temp.ok(v_state = 'unique_violation', '(c3c) a second ACTIVE row for the same resident + flag is still refused by the partial index');
end $$;

-- c3d: ending the new hold removes ONLY the active row
update resident_hold_event set status='ended' where id='cccccccc-0000-0000-0000-000000000002';
select pg_temp.ok(pg_temp.dis_intact() and pg_temp.n_rows('aaaaaaaa-0000-0000-0000-000000000001','out_of_facility',false) = 0,
                  '(c3d) ending the new hold removes only the active flag; the dismissed row is untouched');

-- c4: every OTHER flag keeps PERMANENT suppression, hold events included.
-- F wants charity + income_none; both rows were dismissed in October and must not come back.
-- earlier full syncs already added F's two derived rows; the user dismisses them (an UPDATE, like the UI)
update resident_billing_flag set dismissed_at = '2026-10-14 09:25:11-07', dismissed_reason = 'Has income and a PP now'
 where resident_id='aaaaaaaa-0000-0000-0000-000000000006'
   and billing_flag_id in (select id from billing_flag where derived_rule_key in ('charity','income_none'));
select public.sync_resident_billing_flags('aaaaaaaa-0000-0000-0000-000000000006');
select public.sync_resident_billing_flags();
insert into resident_hold_event (resident_id, status, hold_start)           -- a NEW hold after the dismissals
values ('aaaaaaaa-0000-0000-0000-000000000006','active', '2026-11-12 08:00-08');
select pg_temp.ok(pg_temp.n_rows('aaaaaaaa-0000-0000-0000-000000000006','charity',true) = 1
              and pg_temp.n_rows('aaaaaaaa-0000-0000-0000-000000000006','charity',false) = 0
              and pg_temp.n_rows('aaaaaaaa-0000-0000-0000-000000000006','income_none',true) = 1
              and pg_temp.n_rows('aaaaaaaa-0000-0000-0000-000000000006','income_none',false) = 0,
                  '(c4) dismissed charity + income_none (conditions still true) stay suppressed after syncs AND after a new hold: not re-added');
-- the scoping is narrow: a new hold for F did get its own Out of Facility flag
select pg_temp.ok(pg_temp.n_rows('aaaaaaaa-0000-0000-0000-000000000006','out_of_facility',false) = 1,
                  '(c4b) the same new hold still creates F''s (never dismissed) Out of Facility flag');
delete from resident_hold_event where resident_id='aaaaaaaa-0000-0000-0000-000000000006';

-- c5: dismissed rows whose condition ended survive; an ordinary unwanted row is still removed.
-- D: income 'established' + a Charity profile => wanted: income_established, charity.
insert into resident_billing_flag (resident_id, billing_flag_id, billing_flag_name, group_key, source, dismissed_at, dismissed_reason)
select 'aaaaaaaa-0000-0000-0000-000000000004', id, name, group_key, 'derived', now(), 'Income established'
  from billing_flag where derived_rule_key = 'income_none';                   -- dismissed, NOT wanted
insert into resident_billing_flag (resident_id, billing_flag_id, billing_flag_name, group_key, source)
select 'aaaaaaaa-0000-0000-0000-000000000004', id, name, group_key, 'derived'
  from billing_flag where derived_rule_key = 'income_in_process';             -- active, NOT wanted
update resident_billing_flag set dismissed_at = now(), dismissed_reason = 'Has income'
 where resident_id='aaaaaaaa-0000-0000-0000-000000000004'
   and billing_flag_id = (select id from billing_flag where derived_rule_key='charity');   -- dismissed, still wanted
select public.sync_resident_billing_flags();
select pg_temp.ok(pg_temp.n_rows('aaaaaaaa-0000-0000-0000-000000000004','income_none',true) = 1
              and pg_temp.n_rows('aaaaaaaa-0000-0000-0000-000000000004','charity',true) = 1
              and pg_temp.n_rows('aaaaaaaa-0000-0000-0000-000000000004','charity',false) = 0,
                  '(c5) dismissed income_none (not wanted) and dismissed charity (wanted) both survive a full sync, charity not re-added');
select pg_temp.ok(pg_temp.n_rows('aaaaaaaa-0000-0000-0000-000000000004','income_in_process',false) = 0,
                  '(c5b) an ordinary (not dismissed) unwanted derived row is still removed');
select pg_temp.ok(pg_temp.n_rows('aaaaaaaa-0000-0000-0000-000000000004','income_established',false) = 1,
                  '(c5c) the wanted income_established flag was added as a live row');

-- c6: UNDO of an old dismissed Out of Facility row (E). C3 started 2026-10-01, dismissed
-- 2026-10-08, ended; C4 started 2026-11-12 so E has a fresh active row.
insert into resident_hold_event (id, resident_id, status, hold_start)
values ('cccccccc-0000-0000-0000-000000000003','aaaaaaaa-0000-0000-0000-000000000005','active','2026-10-01 08:00-07');
update resident_billing_flag set dismissed_at='2026-10-08 10:00-07', dismissed_by='test', dismissed_reason='back in home'
 where resident_id='aaaaaaaa-0000-0000-0000-000000000005';
update resident_hold_event set status='ended' where id='cccccccc-0000-0000-0000-000000000003';
insert into resident_hold_event (id, resident_id, status, hold_start)
values ('cccccccc-0000-0000-0000-000000000004','aaaaaaaa-0000-0000-0000-000000000005','active','2026-11-12 08:00-08');
select pg_temp.ok(pg_temp.n_rows('aaaaaaaa-0000-0000-0000-000000000005','out_of_facility',true) = 1
              and pg_temp.n_rows('aaaaaaaa-0000-0000-0000-000000000005','out_of_facility',false) = 1,
                  '(c6) setup: E has an old dismissed row and a newer active row');
do $$
declare v_state text; v_msg text;
begin
  begin
    -- exactly what the UI's Undo button sends
    update resident_billing_flag set dismissed_at=null, dismissed_by=null, dismissed_reason=null
     where resident_id='aaaaaaaa-0000-0000-0000-000000000005' and dismissed_at is not null;
    v_state := 'restored';
  exception when unique_violation then v_state := 'unique_violation'; v_msg := sqlerrm; end;
  perform pg_temp.ok(v_state = 'unique_violation',
     '(c6a) Undo of the old dismissed row while a newer active one exists is REFUSED: ' || coalesce(v_msg,'no error'));
end $$;
select pg_temp.ok(pg_temp.n_rows('aaaaaaaa-0000-0000-0000-000000000005','out_of_facility',true) = 1
              and pg_temp.n_rows('aaaaaaaa-0000-0000-0000-000000000005','out_of_facility',false) = 1,
                  '(c6b) after the refused Undo nothing changed: still 1 dismissed + 1 active');
update resident_hold_event set status='ended' where id='cccccccc-0000-0000-0000-000000000004';   -- active row goes away
update resident_billing_flag set dismissed_at=null, dismissed_by=null, dismissed_reason=null
 where resident_id='aaaaaaaa-0000-0000-0000-000000000005' and dismissed_at is not null;
select pg_temp.ok(pg_temp.n_rows('aaaaaaaa-0000-0000-0000-000000000005','out_of_facility',false) = 1
              and pg_temp.n_rows('aaaaaaaa-0000-0000-0000-000000000005','out_of_facility',true) = 0,
                  '(c6c) with no newer active row, Undo works (the row becomes active again)');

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
-- A: a hold that started (now) after the October dismissal gets a fresh active row beside the dismissed one. B gets its first.
select pg_temp.ok(pg_temp.dis_intact()
              and pg_temp.n_rows('aaaaaaaa-0000-0000-0000-000000000001','out_of_facility',false) = 1
              and pg_temp.n_rows('aaaaaaaa-0000-0000-0000-000000000002','out_of_facility',false) = 1,
                  '(d2) one UPDATE touching two residents: trigger ran twice, no error; A keeps its dismissed row and gets a fresh one, B gets a live flag');
delete from resident_hold_event where resident_id in
 ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-0000-0000-0000-000000000002');
select pg_temp.ok(pg_temp.dis_intact()
              and pg_temp.n_rows('aaaaaaaa-0000-0000-0000-000000000001','out_of_facility',false) = 0
              and pg_temp.n_rows('aaaaaaaa-0000-0000-0000-000000000002','out_of_facility',false) = 0,
                  '(d3) ending the holds removes only the active flags; A''s dismissed row still intact');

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
              and (select count(*) from resident_billing_flag where dismissed_at is not null) = 5,
                  '(z) at the end: all 5 dismissed rows still present (A out_of_facility; D income_none, charity; F income_none, charity)');

rollback;
