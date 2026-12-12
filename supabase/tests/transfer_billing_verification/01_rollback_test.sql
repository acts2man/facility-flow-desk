-- ============================================================================
-- bed_lease → main transfer billing-verification task — LIVE rollback proof
-- ============================================================================
-- Runs against LIVE inside a transaction that ends in ROLLBACK, so nothing
-- persists. Not part of the CI suite (it reads the real accounting seat out of
-- app_config and the real user_profile rows).
--
-- How to run (Supabase MCP execute_sql, or psql as postgres):
--   begin;
--   set local lock_timeout = '10s';
--   \i supabase/migrations/20261119125839_transfer_billing_verification_task.sql
--   \i supabase/tests/transfer_billing_verification/01_rollback_test.sql
--   rollback;
-- (With execute_sql, paste the migration text and this file between "begin;"
-- and "rollback;" in ONE call; the last SELECT is the result.)
--
-- NOTE for execute_sql: the Supabase MCP holds any statement containing DROP
-- for a confirmation prompt and times out after 60 s when nobody answers. The
-- migration has exactly one — `drop trigger if exists
-- trg_transfer_billing_verification on public.move_history` — which exists
-- only so the migration is re-runnable. For an unattended run, DELETE that one
-- line from the pasted text: the trigger does not exist in live yet, so the
-- CREATE TRIGGER that follows it succeeds on its own. psql runs the file
-- unchanged.
--
-- FIXTURES are all synthetic and created inside the transaction: four
-- facilities (two bed_lease, two main) and five residents, all named 'ZZTBV …'.
-- No real resident, facility, billing profile, invoice or recurring setting is
-- read for anything but the accounting-seat lookup, and nothing is written
-- outside this transaction. There is no backfill: the two bed_lease → main
-- move_history rows already in live (2026-07-17, 2026-10-14 — Edith, Robert)
-- are never touched by an AFTER INSERT trigger.
--
-- WHAT IT PROVES
--   (a) one bed_lease → main move_history row → exactly 1 task, 1 task_event,
--       1 in-app system_alert, with every field shown;
--   (b) the SAME transfer recorded again (new move_history row, same resident /
--       from / to / date) → still 1 task, 1 created event, 1 alert;
--   (b2) a LATER, different transfer for the same resident → its own task
--        (the key is the transfer, not the resident);
--   (c) main → main → no task. Also main → bed_lease, bed_lease → bed_lease,
--       room_and_board → main, and a room change (to = from) → no task;
--   (e) the existing payout trigger is untouched and wrote nothing here.
-- (d) "all counts zero after rollback" is checked by 02_after_rollback_check.sql
--     in a SEPARATE call, after this transaction has rolled back.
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

-- ── Fixtures ────────────────────────────────────────────────────────────────
-- Bulk-import hatch: the duplicate-person guard is not what is under test.
select set_config('app.suppress_duplicate_check', 'on', true);

insert into zz_f(k, v)
values ('llc', (select llc_id from public.facility where llc_id is not null order by created_at limit 1));

with ins as (
  insert into public.facility (name, facility_type, status, llc_id)
  values ('ZZTBV Bed Lease Home A', 'bed_lease', 'active', pg_temp.f('llc')) returning id)
insert into zz_f(k, v) select 'f_bl_a', id::text from ins;
with ins as (
  insert into public.facility (name, facility_type, status, llc_id)
  values ('ZZTBV Bed Lease Home B', 'bed_lease', 'active', pg_temp.f('llc')) returning id)
insert into zz_f(k, v) select 'f_bl_b', id::text from ins;
with ins as (
  insert into public.facility (name, facility_type, status, llc_id)
  values ('ZZTBV Main Home 1', 'main', 'active', pg_temp.f('llc')) returning id)
insert into zz_f(k, v) select 'f_main1', id::text from ins;
with ins as (
  insert into public.facility (name, facility_type, status, llc_id)
  values ('ZZTBV Main Home 2', 'main', 'active', pg_temp.f('llc')) returning id)
insert into zz_f(k, v) select 'f_main2', id::text from ins;
with ins as (
  insert into public.facility (name, facility_type, status, llc_id)
  values ('ZZTBV Room And Board Home', 'room_and_board', 'active', pg_temp.f('llc')) returning id)
insert into zz_f(k, v) select 'f_rnb', id::text from ins;

with ins as (
  insert into public.resident (first_name, last_name, date_of_birth, resident_match_key, status)
  values ('ZZTBV', 'ResidentA', '1940-01-01', 'zztbv-resident-a', 'active') returning id)
insert into zz_f(k, v) select 'r_a', id::text from ins;
with ins as (
  insert into public.resident (first_name, last_name, date_of_birth, resident_match_key, status)
  values ('ZZTBV', 'ResidentC', '1941-02-02', 'zztbv-resident-c', 'active') returning id)
insert into zz_f(k, v) select 'r_c', id::text from ins;
with ins as (
  insert into public.resident (first_name, last_name, date_of_birth, resident_match_key, status)
  values ('ZZTBV', 'ResidentD', '1942-03-03', 'zztbv-resident-d', 'active') returning id)
insert into zz_f(k, v) select 'r_d', id::text from ins;
with ins as (
  insert into public.resident (first_name, last_name, date_of_birth, resident_match_key, status)
  values ('ZZTBV', 'ResidentE', '1943-04-04', 'zztbv-resident-e', 'active') returning id)
insert into zz_f(k, v) select 'r_e', id::text from ins;
with ins as (
  insert into public.resident (first_name, last_name, date_of_birth, resident_match_key, status)
  values ('ZZTBV', 'ResidentF', '1944-05-05', 'zztbv-resident-f', 'active') returning id)
insert into zz_f(k, v) select 'r_f', id::text from ins;

-- Baseline: how much of each thing already exists for our synthetic residents.
select pg_temp.t('T00 fixtures created (5 facilities, 5 residents)', 'OK 5 facilities · 5 residents',
  $$select (select count(*) from public.facility where name like 'ZZTBV %') || ' facilities · '
        || (select count(*) from public.resident where first_name = 'ZZTBV') || ' residents'$$);
select pg_temp.t('T01 accounting seat resolved from app_config', 'OK bookkeeping.department02@gmail.com · active',
  $$select up.email || ' · ' || case when coalesce(up.is_active,false) then 'active' else 'INACTIVE' end
      from public.user_profile up
     where lower(up.email) = lower(trim((select value from public.app_config where key = 'task_department_default_accounting')))$$);
select pg_temp.t('T02 trigger + index + function exist', 'OK trigger=1 index=1 function=1',
  $$select 'trigger=' || (select count(*) from pg_trigger t join pg_class c on c.oid = t.tgrelid
                           where c.relname = 'move_history' and t.tgname = 'trg_transfer_billing_verification')
        || ' index=' || (select count(*) from pg_indexes where schemaname = 'public'
                          and indexname = 'uq_task_transfer_billing_verification')
        || ' function=' || (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                             where n.nspname = 'public' and p.proname = 'create_transfer_billing_verification_task')$$);
select pg_temp.t('T03 task_type still has no CHECK constraint', 'OK 0',
  $$select count(*)::text from pg_constraint
     where conrelid = 'public.task'::regclass and contype = 'c'
       and pg_get_constraintdef(oid) ilike '%task_type%'
       and pg_get_constraintdef(oid) ilike '%= ANY%'$$);

-- ══════════════════════════════════════════════════════════════════════════
-- (a) bed_lease → main  →  exactly one task, one event, one alert
-- ══════════════════════════════════════════════════════════════════════════
with ins as (
  insert into public.move_history (resident_id, from_facility_id, to_facility_id, move_in_date, transfer_type)
  values (pg_temp.f('r_a')::uuid, pg_temp.f('f_bl_a')::uuid, pg_temp.f('f_main1')::uuid, '2026-11-20', 'cross_facility')
  returning id)
insert into zz_f(k, v) select 'mh_a1', id::text from ins;

select pg_temp.t('A1 task count for resident A', 'OK 1',
  format($$select count(*)::text from public.task
            where task_type = 'transfer_billing_verification' and resident_id = %L$$, pg_temp.f('r_a')));
select pg_temp.t('A2 task row — title', 'OK Billing verification after transfer: ZZTBV ResidentA',
  format($$select title from public.task
            where task_type = 'transfer_billing_verification' and resident_id = %L$$, pg_temp.f('r_a')));
select pg_temp.t('A3 task row — type / source / dept / status / priority', 'OK transfer_billing_verification · auto · accounting · pending · normal',
  format($$select task_type || ' · ' || source || ' · ' || department || ' · ' || status || ' · ' || priority
             from public.task where task_type = 'transfer_billing_verification' and resident_id = %L$$, pg_temp.f('r_a')));
select pg_temp.t('A4 task row — due_date = move_in_date + 3', 'OK 2026-11-23',
  format($$select due_date::text from public.task
            where task_type = 'transfer_billing_verification' and resident_id = %L$$, pg_temp.f('r_a')));
select pg_temp.t('A5 task row — assignee is the accounting seat', 'OK bookkeeping.department02@gmail.com',
  format($$select up.email from public.task t join public.user_profile up on up.id = t.assigned_to
            where t.task_type = 'transfer_billing_verification' and t.resident_id = %L$$, pg_temp.f('r_a')));
select pg_temp.t('A6 task row — source pointer is the move_history row', 'OK move_history · ' || coalesce(pg_temp.f('mh_a1'),'?'),
  format($$select source_entity_type || ' · ' || source_entity_id::text from public.task
            where task_type = 'transfer_billing_verification' and resident_id = %L$$, pg_temp.f('r_a')));
select pg_temp.t('A7 task row — facility_id is the NEW (main) home', 'OK ZZTBV Main Home 1',
  format($$select f.name from public.task t join public.facility f on f.id = t.facility_id
            where t.task_type = 'transfer_billing_verification' and t.resident_id = %L$$, pg_temp.f('r_a')));
select pg_temp.t('A8 task row — client_name', 'OK ZZTBV ResidentA',
  format($$select client_name from public.task
            where task_type = 'transfer_billing_verification' and resident_id = %L$$, pg_temp.f('r_a')));
select pg_temp.t('A9 task row — verification_* all NULL (CHECK reserves them)', 'OK 0 set',
  format($$select num_nonnulls(verification_outcome, verification_note, verification_period)::text || ' set'
             from public.task where task_type = 'transfer_billing_verification' and resident_id = %L$$, pg_temp.f('r_a')));
select pg_temp.t('A10 task row — description names both homes, the date and all three things to check', 'OK bed-lease=1 in-house=1 date=1 payer=1 rates=1 recurring=1',
  format($$select 'bed-lease=' || (description ilike '%%ZZTBV Bed Lease Home A (bed-lease home)%%')::int
               || ' in-house=' || (description ilike '%%ZZTBV Main Home 1 (in-house home)%%')::int
               || ' date='     || (description like '%%11/20/2026%%')::int
               || ' payer='    || (description ilike '%%Payer profiles%%')::int
               || ' rates='    || (description ilike '%%Rates%%')::int
               || ' recurring='|| (description ilike '%%Private pay recurring%%')::int
             from public.task where task_type = 'transfer_billing_verification' and resident_id = %L$$, pg_temp.f('r_a')));
select pg_temp.t('A11 task row — acceptance_criteria set', 'OK 1',
  format($$select (coalesce(trim(acceptance_criteria),'') <> '')::int::text from public.task
            where task_type = 'transfer_billing_verification' and resident_id = %L$$, pg_temp.f('r_a')));
select pg_temp.t('A12 task_event rows', 'OK 1 · created/pending',
  format($$select count(*) || ' · ' || string_agg(e.event || '/' || coalesce(e.to_status,'-'), ', ' order by e.event)
             from public.task_event e join public.task t on t.id = e.task_id
            where t.task_type = 'transfer_billing_verification' and t.resident_id = %L$$, pg_temp.f('r_a')));
select pg_temp.t('A13 task_event detail', 'OK names both homes, the date, the move_history id and the assignee',
  format($$select e.detail from public.task_event e join public.task t on t.id = e.task_id
            where t.task_type = 'transfer_billing_verification' and t.resident_id = %L and e.event = 'created'$$, pg_temp.f('r_a')));
select pg_temp.t('A14 no routing_warning (the configured seat was found)', 'OK 0',
  format($$select count(*)::text from public.task_event e join public.task t on t.id = e.task_id
            where t.task_type = 'transfer_billing_verification' and t.resident_id = %L and e.event = 'routing_warning'$$, pg_temp.f('r_a')));
select pg_temp.t('A15 in-app alert rows', 'OK 1 · task_assigned/task/info',
  format($$select count(*) || ' · ' || string_agg(a.alert_type || '/' || a.alert_domain || '/' || a.severity, ', ')
             from public.system_alert a join public.task t on t.id = a.task_id
            where t.task_type = 'transfer_billing_verification' and t.resident_id = %L$$, pg_temp.f('r_a')));
select pg_temp.t('A16 alert — addressed to the assignee, unresolved, not promotable', 'OK bookkeeping.department02@gmail.com · open · promotable=f',
  format($$select up.email || ' · ' || case when a.resolved_at is null then 'open' else 'resolved' end
               || ' · promotable=' || left(a.promotable::text, 1)
             from public.system_alert a join public.task t on t.id = a.task_id
             join public.user_profile up on up.id::text = a.assigned_to_user_id
            where t.task_type = 'transfer_billing_verification' and t.resident_id = %L$$, pg_temp.f('r_a')));
select pg_temp.t('A17 alert — title / action_url / context_key', 'OK title+url+context all point at the task',
  format($$select a.title || '  ||  ' || a.action_url || '  ||  ' || a.context_key
             from public.system_alert a join public.task t on t.id = a.task_id
            where t.task_type = 'transfer_billing_verification' and t.resident_id = %L$$, pg_temp.f('r_a')));
select pg_temp.t('A18 alert is NOT eligible for promote_alerts_to_tasks (alert_type like task\_%)', 'OK 1 excluded',
  format($$select (a.alert_type like 'task\_%%')::int || ' excluded' from public.system_alert a join public.task t on t.id = a.task_id
            where t.task_type = 'transfer_billing_verification' and t.resident_id = %L$$, pg_temp.f('r_a')));

-- ══════════════════════════════════════════════════════════════════════════
-- (b) the SAME transfer recorded again → no second task
-- ══════════════════════════════════════════════════════════════════════════
with ins as (
  insert into public.move_history (resident_id, from_facility_id, to_facility_id, move_in_date, transfer_type)
  values (pg_temp.f('r_a')::uuid, pg_temp.f('f_bl_a')::uuid, pg_temp.f('f_main1')::uuid, '2026-11-20', 'cross_facility')
  returning id)
insert into zz_f(k, v) select 'mh_a2', id::text from ins;

select pg_temp.t('B0 the repeat really is a second, distinct move_history row', 'OK 2 rows · 2 distinct ids',
  format($$select count(*) || ' rows · ' || count(distinct id) || ' distinct ids' from public.move_history
            where resident_id = %L and move_in_date = '2026-11-20'$$, pg_temp.f('r_a')));
select pg_temp.t('B1 task count for resident A after the repeat', 'OK 1',
  format($$select count(*)::text from public.task
            where task_type = 'transfer_billing_verification' and resident_id = %L$$, pg_temp.f('r_a')));
select pg_temp.t('B2 created task_event count after the repeat', 'OK 1',
  format($$select count(*)::text from public.task_event e join public.task t on t.id = e.task_id
            where t.task_type = 'transfer_billing_verification' and t.resident_id = %L and e.event = 'created'$$, pg_temp.f('r_a')));
select pg_temp.t('B3 in-app alert count after the repeat', 'OK 1',
  format($$select count(*)::text from public.system_alert a join public.task t on t.id = a.task_id
            where t.task_type = 'transfer_billing_verification' and t.resident_id = %L$$, pg_temp.f('r_a')));
select pg_temp.t('B4 the one task still points at the FIRST move_history row', 'OK ' || coalesce(pg_temp.f('mh_a1'),'?'),
  format($$select source_entity_id::text from public.task
            where task_type = 'transfer_billing_verification' and resident_id = %L$$, pg_temp.f('r_a')));

-- (b2) a LATER, different transfer for the SAME resident gets its own task
with ins as (
  insert into public.move_history (resident_id, from_facility_id, to_facility_id, move_in_date, transfer_type)
  values (pg_temp.f('r_a')::uuid, pg_temp.f('f_bl_b')::uuid, pg_temp.f('f_main2')::uuid, '2026-12-05', 'cross_facility')
  returning id)
insert into zz_f(k, v) select 'mh_a3', id::text from ins;

select pg_temp.t('B5 a later, different transfer creates a SECOND task', 'OK 2',
  format($$select count(*)::text from public.task
            where task_type = 'transfer_billing_verification' and resident_id = %L$$, pg_temp.f('r_a')));
select pg_temp.t('B6 the two tasks differ by destination home and due date', 'OK 2026-11-23 ZZTBV Main Home 1 | 2026-12-08 ZZTBV Main Home 2',
  format($$select string_agg(t.due_date::text || ' ' || f.name, ' | ' order by t.due_date)
             from public.task t join public.facility f on f.id = t.facility_id
            where t.task_type = 'transfer_billing_verification' and t.resident_id = %L$$, pg_temp.f('r_a')));

-- ══════════════════════════════════════════════════════════════════════════
-- (c) every other combination → no task
-- ══════════════════════════════════════════════════════════════════════════
insert into public.move_history (resident_id, from_facility_id, to_facility_id, move_in_date, transfer_type)
values (pg_temp.f('r_c')::uuid, pg_temp.f('f_main1')::uuid, pg_temp.f('f_main2')::uuid, '2026-11-20', 'cross_facility');
insert into public.move_history (resident_id, from_facility_id, to_facility_id, move_in_date, transfer_type)
values (pg_temp.f('r_d')::uuid, pg_temp.f('f_main1')::uuid, pg_temp.f('f_bl_a')::uuid, '2026-11-20', 'cross_facility');
insert into public.move_history (resident_id, from_facility_id, to_facility_id, move_in_date, transfer_type)
values (pg_temp.f('r_e')::uuid, pg_temp.f('f_bl_a')::uuid, pg_temp.f('f_bl_b')::uuid, '2026-11-20', 'cross_facility');
insert into public.move_history (resident_id, from_facility_id, to_facility_id, move_in_date, transfer_type)
values (pg_temp.f('r_f')::uuid, pg_temp.f('f_rnb')::uuid, pg_temp.f('f_main1')::uuid, '2026-11-20', 'cross_facility');
insert into public.move_history (resident_id, from_facility_id, to_facility_id, move_in_date, transfer_type)
values (pg_temp.f('r_f')::uuid, pg_temp.f('f_main1')::uuid, pg_temp.f('f_main1')::uuid, '2026-11-21', 'room_change');

select pg_temp.t('C1 main → main created no task', 'OK 0',
  format($$select count(*)::text from public.task where task_type = 'transfer_billing_verification' and resident_id = %L$$, pg_temp.f('r_c')));
select pg_temp.t('C2 main → bed_lease created no task', 'OK 0',
  format($$select count(*)::text from public.task where task_type = 'transfer_billing_verification' and resident_id = %L$$, pg_temp.f('r_d')));
select pg_temp.t('C3 bed_lease → bed_lease created no task', 'OK 0',
  format($$select count(*)::text from public.task where task_type = 'transfer_billing_verification' and resident_id = %L$$, pg_temp.f('r_e')));
select pg_temp.t('C4 room_and_board → main and a room change created no task', 'OK 0',
  format($$select count(*)::text from public.task where task_type = 'transfer_billing_verification' and resident_id = %L$$, pg_temp.f('r_f')));
select pg_temp.t('C5 total tasks of this type in the whole transaction', 'OK 2 (both resident A)',
  $$select count(*) || ' (' || count(distinct resident_id) || ' resident)' from public.task
     where task_type = 'transfer_billing_verification'$$);
select pg_temp.t('C6 move_history rows inserted here', 'OK 8',
  $$select count(*)::text from public.move_history mh join public.resident r on r.id = mh.resident_id
     where r.first_name = 'ZZTBV'$$);

-- ══════════════════════════════════════════════════════════════════════════
-- (e) the existing payout trigger is untouched and wrote nothing
-- ══════════════════════════════════════════════════════════════════════════
select pg_temp.t('E1 move_history_stop_bed_lease_payouts still exists and is enabled', 'OK 1 enabled',
  $$select count(*) || ' ' || case when bool_and(t.tgenabled = 'O') then 'enabled' else 'DISABLED' end
      from pg_trigger t join pg_class c on c.oid = t.tgrelid
     where c.relname = 'move_history' and t.tgname = 'move_history_stop_bed_lease_payouts'$$);
select pg_temp.t('E2 both move_history triggers are present (ours is additive)', 'OK move_history_stop_bed_lease_payouts, trg_transfer_billing_verification',
  $$select string_agg(t.tgname, ', ' order by t.tgname) from pg_trigger t join pg_class c on c.oid = t.tgrelid
     where c.relname = 'move_history' and not t.tgisinternal$$);
select pg_temp.t('E3 the payout trigger wrote no task for our residents (no payout rate)', 'OK 0',
  $$select count(*)::text from public.task t join public.resident r on r.id = t.resident_id
     where r.first_name = 'ZZTBV' and coalesce(t.task_type, '') <> 'transfer_billing_verification'$$);
select pg_temp.t('E4 nothing outside this task type was created for our residents', 'OK 2 total, all transfer_billing_verification',
  $$select count(*) || ' total, ' || count(*) filter (where task_type = 'transfer_billing_verification') || ' transfer_billing_verification'
      from public.task t join public.resident r on r.id = t.resident_id where r.first_name = 'ZZTBV'$$);

-- ══════════════════════════════════════════════════════════════════════════
-- Untouched: no billing profile, invoice or recurring setting was written
-- ══════════════════════════════════════════════════════════════════════════
select pg_temp.t('U1 no billing_profile rows for our residents', 'OK 0',
  $$select count(*)::text from public.billing_profile b join public.resident r on r.id = b.resident_id
     where r.first_name = 'ZZTBV'$$);
select pg_temp.t('U2 no accounting_invoice rows for our residents', 'OK 0',
  $$select count(*)::text from public.accounting_invoice i join public.resident r on r.id = i.resident_id
     where r.first_name = 'ZZTBV'$$);
select pg_temp.t('U3 no existing (real) resident got a task of this type', 'OK 0',
  $$select count(*)::text from public.task t join public.resident r on r.id = t.resident_id
     where t.task_type = 'transfer_billing_verification' and r.first_name <> 'ZZTBV'$$);
select pg_temp.t('U4 the 2 pre-existing bed_lease → main move_history rows got nothing (no backfill)', 'OK 2 rows · 0 tasks',
  $$select (select count(*) from public.move_history mh
             join public.facility ff on ff.id = mh.from_facility_id
             join public.facility tf on tf.id = mh.to_facility_id
             join public.resident r on r.id = mh.resident_id
            where ff.facility_type = 'bed_lease' and tf.facility_type = 'main' and r.first_name <> 'ZZTBV') || ' rows · '
        || (select count(*) from public.task t join public.resident r on r.id = t.resident_id
            where t.task_type = 'transfer_billing_verification' and r.first_name <> 'ZZTBV') || ' tasks'$$);

-- ── Report (this SELECT is the result execute_sql returns) ──────────────────
select seq, test, expected, actual from zz_r order by seq;
