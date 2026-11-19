-- ============================================================================
-- (safety) A failure inside the trigger must NOT destroy a transfer
-- ============================================================================
-- public.transfer_resident() wraps its move_history INSERT in its own
-- `exception when others` block (step 5). So an error raised FROM a trigger on
-- move_history rolls that sub-transaction back: the move still completes, but
-- the move_history row vanishes — and with it the bed-lease payout task that
-- move_history_stop_bed_lease_payouts would have written. The only trace is
-- move_history: "failed: …" in the RPC's JSON, which nothing reads.
--
-- That is why create_transfer_billing_verification_task() runs its whole body
-- inside its own exception block. This script proves it, by forcing the task
-- INSERT to fail the way a future CHECK constraint or a renamed column would.
--
-- Runs against LIVE inside a transaction that ends in ROLLBACK. Same
-- execute_sql note as 01: delete the migration's one `drop trigger if exists`
-- line for an unattended run.
--
--   begin;
--   set local lock_timeout = '10s';
--   \i supabase/migrations/20261119125839_transfer_billing_verification_task.sql
--   \i supabase/tests/transfer_billing_verification/03_trigger_cannot_break_transfer.sql
--   rollback;
--
-- Expected (all five pass; run 2026-11-19):
--   S1 transfer_resident would report move_history: written   → written
--   S2 the move_history row SURVIVED the failed task insert   → 1
--   S3 no task was created (the break really did bite)        → 0
--   S4 no orphan task_event                                   → 0
--   S5 breakage removed → the transfer creates its task again → 1 · 2026-12-23
-- ============================================================================

create temp table zz_r(seq serial, test text, expected text, actual text) on commit drop;
create temp table zz_f(k text primary key, v text) on commit drop;

create function pg_temp.t(p_test text, p_expect text, p_sql text) returns void language plpgsql as $f$
declare v text;
begin
  execute p_sql into v;
  insert into zz_r(test, expected, actual) values (p_test, p_expect, coalesce(v, '(null)'));
exception when others then
  insert into zz_r(test, expected, actual) values (p_test, p_expect, 'ERROR: ' || sqlerrm);
end $f$;

create function pg_temp.f(p_k text) returns text language sql as $f$
  select v from zz_f where k = p_k
$f$;

select set_config('app.suppress_duplicate_check', 'on', true);

insert into zz_f(k, v)
values ('llc', (select llc_id from public.facility where llc_id is not null order by created_at limit 1));
with ins as (
  insert into public.facility (name, facility_type, status, llc_id)
  values ('ZZSAFE Bed Lease', 'bed_lease', 'active', pg_temp.f('llc')) returning id)
insert into zz_f(k, v) select 'f_bl', id::text from ins;
with ins as (
  insert into public.facility (name, facility_type, status, llc_id)
  values ('ZZSAFE Main', 'main', 'active', pg_temp.f('llc')) returning id)
insert into zz_f(k, v) select 'f_main', id::text from ins;
with ins as (
  insert into public.resident (first_name, last_name, date_of_birth, resident_match_key, status)
  values ('ZZSAFE', 'ResidentX', '1945-06-06', 'zzsafe-resident-x', 'active') returning id)
insert into zz_f(k, v) select 'r_x', id::text from ins;

-- Force the trigger's task INSERT to fail. NOT VALID still enforces on new rows.
alter table public.task add constraint zz_break_transfer_task
  check (task_type is distinct from 'transfer_billing_verification') not valid;

-- Mimic transfer_resident() step 5 exactly: the move_history INSERT inside its
-- own exception block. If the trigger could raise, v_status would come back
-- 'failed: …' and the row would be gone.
do $d$
declare v_status text := 'written';
begin
  begin
    insert into public.move_history (resident_id, from_facility_id, to_facility_id, move_in_date, transfer_type)
    values ((select v from zz_f where k = 'r_x')::uuid,
            (select v from zz_f where k = 'f_bl')::uuid,
            (select v from zz_f where k = 'f_main')::uuid, '2026-11-20', 'cross_facility');
  exception when others then
    v_status := 'failed: ' || sqlerrm;
  end;
  insert into zz_f(k, v) values ('mh_status', v_status);
end $d$;

select pg_temp.t('S1 transfer_resident would report move_history: written (trigger error swallowed)', 'OK written',
  $$select v from zz_f where k = 'mh_status'$$);
select pg_temp.t('S2 the move_history row SURVIVED even though the task insert failed', 'OK 1',
  $$select count(*)::text from public.move_history mh join public.resident r on r.id = mh.resident_id
     where r.first_name = 'ZZSAFE'$$);
select pg_temp.t('S3 no task was created (the broken insert really did fail)', 'OK 0',
  $$select count(*)::text from public.task t join public.resident r on r.id = t.resident_id
     where r.first_name = 'ZZSAFE'$$);
select pg_temp.t('S4 no orphan task_event', 'OK 0',
  $$select count(*)::text from public.task_event
     where detail like 'bed-lease%transfer billing verification%'$$);

alter table public.task drop constraint zz_break_transfer_task;

insert into public.move_history (resident_id, from_facility_id, to_facility_id, move_in_date, transfer_type)
values (pg_temp.f('r_x')::uuid, pg_temp.f('f_bl')::uuid, pg_temp.f('f_main')::uuid, '2026-12-20', 'cross_facility');
select pg_temp.t('S5 after the breakage is removed, a transfer creates its task again', 'OK 1 · 2026-12-23',
  $$select count(*) || ' · ' || max(due_date)::text from public.task t join public.resident r on r.id = t.resident_id
     where r.first_name = 'ZZSAFE'$$);

select seq, test, expected, actual from zz_r order by seq;
