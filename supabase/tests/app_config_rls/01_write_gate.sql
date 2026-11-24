-- app_config: table x login x select / insert / update / delete, every attempt made FOR REAL inside its own
-- subtransaction and undone by a sentinel, so a reported OK means the operation was genuinely permitted and the table is left
-- exactly as it was (asserted at the end). Run AFTER the migration.
\set ON_ERROR_STOP 1
create or replace function pg_temp.ck(p_ok boolean, p_label text) returns void language plpgsql as $$
begin if p_ok then raise notice 'PASS %', p_label; else raise exception 'FAIL %', p_label; end if; end $$;

create or replace function pg_temp.try_op(p_op text) returns text language plpgsql as $$
declare v_n int; v_msg text;
begin
  begin
    case p_op
      when 'select' then select count(*) into v_n from public.app_config;
      when 'insert' then insert into public.app_config(key, value) values ('zz_probe', 'x'); get diagnostics v_n = row_count;
      when 'update' then update public.app_config set value = value where key = 'email_sandbox'; get diagnostics v_n = row_count;
      else delete from public.app_config where key = 'email_sandbox'; get diagnostics v_n = row_count;
    end case;
    raise exception 'UNDO:%', v_n;
  exception when others then
    get stacked diagnostics v_msg = message_text;
    if v_msg like 'UNDO:%' then
      return case when p_op = 'select' then 'sees ' || substring(v_msg from 6)
                  when substring(v_msg from 6) = '0' then 'blocked' else 'OK' end;
    end if;
    return 'refused';
  end;
end $$;
grant execute on function pg_temp.try_op(text) to anon, authenticated;

create or replace function pg_temp.matrix(p_uid uuid) returns text language plpgsql as $$
begin
  perform set_config('test.uid', coalesce(p_uid::text, ''), true);
  return 'select=' || pg_temp.try_op('select') || ' insert=' || pg_temp.try_op('insert')
      || ' update=' || pg_temp.try_op('update') || ' delete=' || pg_temp.try_op('delete');
end $$;
grant execute on function pg_temp.matrix(uuid) to anon, authenticated;

-- 0. the starting point: ANY signed-in login can write (this is the defect) ------------------------------------------------
create or replace function pg_temp.id(n int) returns uuid language sql as
$$ select ('00000000-0000-0000-0000-0000000000' || lpad(n::text, 2, '0'))::uuid $$;
set role authenticated;
select pg_temp.ck(pg_temp.matrix(pg_temp.id(10)) = 'select=sees 3 insert=OK update=OK delete=OK', 'BEFORE: a caregiver can read AND write app_config');
reset role;
-- :mig is the migration file's path, passed by scripts/verify-app-config-rls-sql.sh (found by name, so re-stamping the version
-- is a plain rename).
\i :mig
-- (the pg_temp functions are session-local, so they survive the migration)

-- 1. table x login x operation, after ------------------------------------------------------------------------------------
create temp table expect (n int, seat text, want text);
insert into expect values
 (1,  'executive_director',    'select=sees 3 insert=OK update=OK delete=OK'),
 (2,  'app_manager',           'select=sees 3 insert=OK update=OK delete=OK'),
 (3,  'office_manager',        'select=sees 3 insert=refused update=blocked delete=blocked'),
 (4,  'compliance_manager',    'select=sees 3 insert=refused update=blocked delete=blocked'),
 (5,  'accounting_manager',    'select=sees 3 insert=refused update=blocked delete=blocked'),
 (6,  'resident_services_coordinator', 'select=sees 3 insert=refused update=blocked delete=blocked'),
 (7,  'placement_agent',       'select=sees 3 insert=refused update=blocked delete=blocked'),
 (8,  'home_director',         'select=sees 3 insert=refused update=blocked delete=blocked'),
 (9,  'home_admin',            'select=sees 3 insert=refused update=blocked delete=blocked'),
 (10, 'caregiver',             'select=sees 3 insert=refused update=blocked delete=blocked'),
 (11, 'it_department',         'select=sees 3 insert=refused update=blocked delete=blocked'),
 (12, 'INACTIVE executive_director', 'select=sees 3 insert=refused update=blocked delete=blocked'),
 (13, 'platform admin, no functional role', 'select=sees 3 insert=refused update=blocked delete=blocked'),
 (14, 'no role at all',        'select=sees 3 insert=refused update=blocked delete=blocked'),
 (15, 'no assignment row',     'select=sees 3 insert=refused update=blocked delete=blocked');
grant select on expect to authenticated;
set role authenticated;
do $$
declare r record; got text;
begin
  for r in select * from expect order by n loop
    got := pg_temp.matrix(pg_temp.id(r.n));
    perform pg_temp.ck(got = r.want, format('%s: %s', r.seat, got));
  end loop;
end $$;
reset role;

-- 2. anon: no uid at all -----------------------------------------------------------------------------------------------------
set role anon;
select pg_temp.ck(pg_temp.matrix(null) = 'select=sees 0 insert=refused update=refused delete=refused', 'anon: sees nothing, every write refused outright (no privilege)');
reset role;
-- 3. service_role (the edge functions and the billing engine) bypasses RLS ------------------------------------------------
set role service_role;
select pg_temp.ck(pg_temp.matrix(null) = 'select=sees 3 insert=OK update=OK delete=OK', 'service_role: unchanged');
reset role;

-- 4. TRUNCATE is not stopped by RLS, so the privilege itself must be gone ---------------------------------------------------
select pg_temp.ck(not has_table_privilege('authenticated', 'public.app_config', 'truncate'), 'authenticated cannot TRUNCATE');
select pg_temp.ck(not has_table_privilege('anon', 'public.app_config', 'truncate'), 'anon cannot TRUNCATE');
select pg_temp.ck(not has_table_privilege('authenticated', 'public.app_config', 'trigger') and not has_table_privilege('authenticated', 'public.app_config', 'references'), 'authenticated has no TRIGGER / REFERENCES');
select pg_temp.ck(not has_table_privilege('anon', 'public.app_config', 'insert') and not has_table_privilege('anon', 'public.app_config', 'update') and not has_table_privilege('anon', 'public.app_config', 'delete'), 'anon has no write privilege');
select pg_temp.ck(has_table_privilege('authenticated', 'public.app_config', 'select') and has_table_privilege('service_role', 'public.app_config', 'select'), 'reads are still granted');

-- 5. the function itself ----------------------------------------------------------------------------------------------------
select pg_temp.ck(not has_function_privilege('anon', 'public.can_write_app_config()', 'execute'), 'anon cannot execute can_write_app_config()');
select pg_temp.ck(has_function_privilege('authenticated', 'public.can_write_app_config()', 'execute'), 'authenticated can');
select pg_temp.ck((select count(*) from pg_policies where schemaname = 'public' and tablename = 'app_config') = 4, 'exactly four policies: read + insert + update + delete');
select pg_temp.ck(not exists (select 1 from pg_policies where tablename = 'app_config' and policyname = 'authenticated_all'), 'the open FOR ALL policy is gone');

-- 6. nothing was left behind -------------------------------------------------------------------------------------------------
select pg_temp.ck((select count(*) from public.app_config) = 3
  and (select value from public.app_config where key = 'email_sandbox') = 'off'
  and not exists (select 1 from public.app_config where key = 'zz_probe'), 'all three rows and their values untouched; no probe row left');
