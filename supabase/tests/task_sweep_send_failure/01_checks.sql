-- Role-by-role proof of public.task_sweep_send_failure, run AFTER the migration. Every check prints PASS or FAIL.
-- Leaves the table empty again at the end (rows are made and removed inside this file).
\set ON_ERROR_STOP 0
\pset tuples_only on
create or replace function pg_temp.ok(p_name text, p_cond boolean) returns void language plpgsql as $$
begin raise notice '%: %', case when p_cond then 'PASS' else 'FAIL' end, p_name; end $$;
-- run one statement as a role, report 'ok' or the SQLSTATE
create or replace function pg_temp.try(p_role text, p_uid text, p_sql text) returns text language plpgsql as $$
begin
  perform set_config('test.uid', coalesce(p_uid, ''), true);
  execute format('set local role %I', p_role);
  begin execute p_sql; reset role; return 'ok';
  exception when others then reset role; return sqlstate; end;
end $$;
create or replace function pg_temp.count_as(p_role text, p_uid text) returns int language plpgsql as $$
declare n int;
begin
  perform set_config('test.uid', coalesce(p_uid, ''), true);
  execute format('set local role %I', p_role);
  begin select count(*) into n from public.task_sweep_send_failure; reset role; return n;
  exception when others then reset role; return -1; end;
end $$;

begin;
insert into public.task (id) values ('aaaaaaaa-0000-4000-8000-000000000001');
-- seed three rows as the table owner (bypasses everything) so the read checks have something to see
insert into public.task_sweep_send_failure (run_at, kind, task_id, recipient_user_id, error_text) values
  (now(), 'single_task',        'aaaaaaaa-0000-4000-8000-000000000001', '00000000-0000-0000-0000-000000000006', 'seed one'),
  (now(), 'walkthrough_digest', null,                                   '00000000-0000-0000-0000-000000000006', 'seed two'),
  (now(), 'escalation',         'aaaaaaaa-0000-4000-8000-000000000001', '00000000-0000-0000-0000-000000000006', 'seed three');

-- ── READ: executive seats only ───────────────────────────────────────────────────────────────
select pg_temp.ok('executive_director reads all 3 rows',        pg_temp.count_as('authenticated', '00000000-0000-0000-0000-000000000001') = 3);
select pg_temp.ok('app_manager reads all 3 rows',               pg_temp.count_as('authenticated', '00000000-0000-0000-0000-000000000002') = 3);
select pg_temp.ok('platform admin with no functional role: 0',  pg_temp.count_as('authenticated', '00000000-0000-0000-0000-000000000003') = 0);
select pg_temp.ok('home_director: 0 rows',                      pg_temp.count_as('authenticated', '00000000-0000-0000-0000-000000000004') = 0);
select pg_temp.ok('accounting_manager: 0 rows',                 pg_temp.count_as('authenticated', '00000000-0000-0000-0000-000000000005') = 0);
select pg_temp.ok('caregiver: 0 rows',                          pg_temp.count_as('authenticated', '00000000-0000-0000-0000-000000000006') = 0);
select pg_temp.ok('INACTIVE executive_director: 0 rows',        pg_temp.count_as('authenticated', '00000000-0000-0000-0000-000000000007') = 0);
select pg_temp.ok('team lead (compliance_manager): 0 rows',     pg_temp.count_as('authenticated', '00000000-0000-0000-0000-000000000008') = 0);
select pg_temp.ok('authenticated with no login id: 0 rows',     pg_temp.count_as('authenticated', null) = 0);
select pg_temp.ok('anon: select refused (42501)',               pg_temp.try('anon', null, 'select 1 from public.task_sweep_send_failure') = '42501');
select pg_temp.ok('service_role reads all 3 rows',              pg_temp.count_as('service_role', null) = 3);

-- ── WRITE: service_role only ─────────────────────────────────────────────────────────────────
select pg_temp.ok('service_role insert ok', pg_temp.try('service_role', null,
  $q$insert into public.task_sweep_send_failure (run_at, kind, task_id, recipient_user_id, error_text) values (now(), 'single_task', null, '00000000-0000-0000-0000-000000000006', 'by service')$q$) = 'ok');
select pg_temp.ok('service_role update (resolved_at) ok', pg_temp.try('service_role', null,
  $q$update public.task_sweep_send_failure set resolved_at = now() where error_text = 'by service'$q$) = 'ok');
select pg_temp.ok('service_role has NO delete grant (42501)', pg_temp.try('service_role', null, $q$delete from public.task_sweep_send_failure where error_text = 'by service'$q$) = '42501');
select pg_temp.ok('service_role has NO truncate grant (42501)', pg_temp.try('service_role', null, $q$truncate public.task_sweep_send_failure$q$) = '42501');
select pg_temp.ok('service_role: the refused delete / truncate left every row in place', (select count(*) from public.task_sweep_send_failure) >= 4);
do $$ declare u text; begin
  for u in select unnest(array['00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000002','00000000-0000-0000-0000-000000000003','00000000-0000-0000-0000-000000000006']) loop
    perform pg_temp.ok('authenticated ' || right(u, 2) || ': insert refused (42501)', pg_temp.try('authenticated', u,
      $q$insert into public.task_sweep_send_failure (run_at, kind, recipient_user_id, error_text) values (now(), 'single_task', '00000000-0000-0000-0000-000000000006', 'x')$q$) = '42501');
    perform pg_temp.ok('authenticated ' || right(u, 2) || ': update refused (42501)', pg_temp.try('authenticated', u,
      $q$update public.task_sweep_send_failure set resolved_at = now()$q$) = '42501');
    perform pg_temp.ok('authenticated ' || right(u, 2) || ': delete refused (42501)', pg_temp.try('authenticated', u,
      $q$delete from public.task_sweep_send_failure$q$) = '42501');
    perform pg_temp.ok('authenticated ' || right(u, 2) || ': truncate refused (42501)', pg_temp.try('authenticated', u,
      $q$truncate public.task_sweep_send_failure$q$) = '42501');
  end loop;
end $$;
select pg_temp.ok('anon: insert refused (42501)',   pg_temp.try('anon', null, $q$insert into public.task_sweep_send_failure (run_at, kind, recipient_user_id, error_text) values (now(), 'single_task', gen_random_uuid(), 'x')$q$) = '42501');
select pg_temp.ok('anon: delete refused (42501)',   pg_temp.try('anon', null, $q$delete from public.task_sweep_send_failure$q$) = '42501');
select pg_temp.ok('anon: truncate refused (42501)', pg_temp.try('anon', null, $q$truncate public.task_sweep_send_failure$q$) = '42501');

-- ── SHAPE ────────────────────────────────────────────────────────────────────────────────────
select pg_temp.ok('bad kind refused (23514)',            pg_temp.try('service_role', null, $q$insert into public.task_sweep_send_failure (run_at, kind, recipient_user_id, error_text) values (now(), 'other', gen_random_uuid(), 'x')$q$) = '23514');
select pg_temp.ok('error_text of 500 chars accepted',    pg_temp.try('service_role', null, $q$insert into public.task_sweep_send_failure (run_at, kind, recipient_user_id, error_text) values (now(), 'escalation', gen_random_uuid(), repeat('x', 500))$q$) = 'ok');
select pg_temp.ok('error_text of 501 chars refused (23514)', pg_temp.try('service_role', null, $q$insert into public.task_sweep_send_failure (run_at, kind, recipient_user_id, error_text) values (now(), 'escalation', gen_random_uuid(), repeat('x', 501))$q$) = '23514');
select pg_temp.ok('missing recipient refused (23502)',   pg_temp.try('service_role', null, $q$insert into public.task_sweep_send_failure (run_at, kind, error_text) values (now(), 'escalation', 'x')$q$) = '23502');
select pg_temp.ok('missing error_text refused (23502)',  pg_temp.try('service_role', null, $q$insert into public.task_sweep_send_failure (run_at, kind, recipient_user_id) values (now(), 'escalation', gen_random_uuid())$q$) = '23502');
select pg_temp.ok('missing run_at refused (23502)',      pg_temp.try('service_role', null, $q$insert into public.task_sweep_send_failure (kind, recipient_user_id, error_text) values ('escalation', gen_random_uuid(), 'x')$q$) = '23502');
select pg_temp.ok('unknown task id refused (23503)',     pg_temp.try('service_role', null, $q$insert into public.task_sweep_send_failure (run_at, kind, task_id, recipient_user_id, error_text) values (now(), 'single_task', gen_random_uuid(), gen_random_uuid(), 'x')$q$) = '23503');
select pg_temp.ok('walkthrough_digest with NULL task accepted', (select count(*) from public.task_sweep_send_failure where kind = 'walkthrough_digest' and task_id is null) >= 1);
select pg_temp.ok('resolved_at, created_at default as intended', (select bool_and(resolved_at is null or error_text = 'by service') and bool_and(created_at is not null) from public.task_sweep_send_failure));
-- deleting a task keeps the log row, task_id goes NULL
delete from public.task where id = 'aaaaaaaa-0000-4000-8000-000000000001';
select pg_temp.ok('deleting the task keeps its failure rows with task_id NULL', (select count(*) from public.task_sweep_send_failure where error_text in ('seed one', 'seed three') and task_id is null) = 2);

-- ── CATALOGUE ────────────────────────────────────────────────────────────────────────────────
select pg_temp.ok('row security is ON', (select relrowsecurity from pg_class where oid = 'public.task_sweep_send_failure'::regclass));
select pg_temp.ok('exactly ONE policy, a SELECT for authenticated that calls is_legal_exec()',
  (select count(*) = 1 and bool_and(cmd = 'SELECT' and roles = '{authenticated}' and qual like '%is_legal_exec%') from pg_policies where schemaname = 'public' and tablename = 'task_sweep_send_failure'));
select pg_temp.ok('no policy named authenticated_all and none with a literal true', not exists (select 1 from pg_policies where tablename = 'task_sweep_send_failure' and (policyname = 'authenticated_all' or qual = 'true' or with_check = 'true')));
select pg_temp.ok('anon holds no privilege of any kind', not has_table_privilege('anon', 'public.task_sweep_send_failure', 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER'));
select pg_temp.ok('service_role holds SELECT, INSERT and UPDATE (what the sweep needs)', has_table_privilege('service_role', 'public.task_sweep_send_failure', 'SELECT')
  and has_table_privilege('service_role', 'public.task_sweep_send_failure', 'INSERT') and has_table_privilege('service_role', 'public.task_sweep_send_failure', 'UPDATE'));
select pg_temp.ok('service_role holds neither DELETE nor TRUNCATE (even though the default gave it both)', not has_table_privilege('service_role', 'public.task_sweep_send_failure', 'DELETE,TRUNCATE'));
select pg_temp.ok('authenticated holds SELECT only', has_table_privilege('authenticated', 'public.task_sweep_send_failure', 'SELECT')
  and not has_table_privilege('authenticated', 'public.task_sweep_send_failure', 'INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER'));
rollback;
select pg_temp.ok('table is empty again after this file', (select count(*) from public.task_sweep_send_failure) = 0);
