-- Run AFTER the real sweep code has written its rows into the real table (the vitest "real Postgres" mode, which leaves them in place).
\set ON_ERROR_STOP 0
\pset tuples_only on
create or replace function pg_temp.ok(p_name text, p_cond boolean) returns void language plpgsql as $$
begin raise notice '%: %', case when p_cond then 'PASS' else 'FAIL' end, p_name; end $$;
create or replace function pg_temp.count_as(p_role text, p_uid text) returns int language plpgsql as $$
declare n int;
begin
  perform set_config('test.uid', coalesce(p_uid, ''), false);
  execute format('set role %I', p_role);
  begin select count(*) into n from public.task_sweep_send_failure; reset role; return n;
  exception when others then reset role; return -1; end;
end $$;
select pg_temp.ok('rows written by the real sweep are present (>= 2)', (select count(*) from public.task_sweep_send_failure) >= 2);
select pg_temp.ok('an executive seat reads exactly what the sweep wrote', pg_temp.count_as('authenticated', '00000000-0000-0000-0000-000000000001') = (select count(*) from public.task_sweep_send_failure));
select pg_temp.ok('a caregiver reads none of it', pg_temp.count_as('authenticated', '00000000-0000-0000-0000-000000000006') = 0);
select pg_temp.ok('no stored error text is over 500 characters', (select coalesce(max(char_length(error_text)), 0) <= 500 from public.task_sweep_send_failure));
select pg_temp.ok('no stored error text holds an e-mail address, a bearer value or a JWT', not exists (select 1 from public.task_sweep_send_failure where error_text ~* '[a-z0-9._%+-]+@[a-z0-9-]+\.[a-z]+' or error_text ~* 'bearer\s+[a-z0-9]' or error_text ~ 'eyJ[A-Za-z0-9_-]{8,}'));
