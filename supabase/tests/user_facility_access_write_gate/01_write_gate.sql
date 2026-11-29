-- user_facility_access write gate. Every attempt is made FOR REAL inside its own subtransaction and undone by a sentinel, so a
-- reported OK means the operation was genuinely permitted, a "refused <sqlstate>" is the real error, and "blocked" means the
-- statement ran and matched ZERO rows (what PostgreSQL does when an UPDATE / DELETE fails its policy). The table is left exactly as
-- it was (asserted by md5 at the end). Run AFTER 00_fixture.sql.
--   :mig = the migration file, :rb = the rollback file (both passed by scripts/verify-user-facility-access-write-gate-sql.sh)
\set ON_ERROR_STOP 1
create or replace function pg_temp.ck(p_ok boolean, p_label text) returns void language plpgsql as $$
begin if p_ok then raise notice 'PASS %', p_label; else raise exception 'FAIL %', p_label; end if; end $$;

create or replace function pg_temp.try_op(p_op text, p_target uuid default 'a0000000-0000-0000-0000-000000000010') returns text language plpgsql as $$
declare v_n int; v_msg text; v_state text;
begin
  begin
    case p_op
      when 'select' then select count(*) into v_n from public.user_facility_access;
      -- a login adding a row for ITSELF at another home: the attack this gate exists to stop
      when 'insert' then insert into public.user_facility_access(user_id, user_email, facility_id)
                         values (auth.uid(), 'probe@x.test', 'f0000000-0000-0000-0000-00000000000c'); get diagnostics v_n = row_count;
      when 'insert_other' then insert into public.user_facility_access(user_id, user_email, facility_id)
                         values ('00000000-0000-0000-0000-000000000099', 'other@x.test', 'f0000000-0000-0000-0000-00000000000c'); get diagnostics v_n = row_count;
      when 'upsert' then insert into public.user_facility_access(id, user_id, user_email, facility_id)
                         values (p_target, auth.uid(), 'probe@x.test', 'f0000000-0000-0000-0000-00000000000c')
                         on conflict (id) do update set facility_id = excluded.facility_id; get diagnostics v_n = row_count;
      when 'update' then update public.user_facility_access set facility_id = 'f0000000-0000-0000-0000-00000000000c' where id = p_target; get diagnostics v_n = row_count;
      else delete from public.user_facility_access where id = p_target; get diagnostics v_n = row_count;
    end case;
    raise exception 'UNDO:%', v_n;
  exception when others then
    get stacked diagnostics v_msg = message_text, v_state = returned_sqlstate;
    if v_msg like 'UNDO:%' then
      return case when p_op = 'select' then 'sees ' || substring(v_msg from 6)
                  when substring(v_msg from 6) = '0' then 'blocked' else 'OK' end;
    end if;
    return 'refused ' || v_state;
  end;
end $$;
grant execute on function pg_temp.try_op(text, uuid) to anon, authenticated, service_role;

create or replace function pg_temp.matrix(p_uid uuid, p_target uuid default 'a0000000-0000-0000-0000-000000000010') returns text language plpgsql as $$
begin
  perform set_config('test.uid', coalesce(p_uid::text, ''), true);
  return 'select=' || pg_temp.try_op('select', p_target) || ' insert=' || pg_temp.try_op('insert', p_target)
      || ' insert_other=' || pg_temp.try_op('insert_other', p_target) || ' upsert=' || pg_temp.try_op('upsert', p_target)
      || ' update=' || pg_temp.try_op('update', p_target) || ' delete=' || pg_temp.try_op('delete', p_target);
end $$;
grant execute on function pg_temp.matrix(uuid, uuid) to anon, authenticated, service_role;
create or replace function pg_temp.id(n int) returns uuid language sql as
$$ select ('00000000-0000-0000-0000-0000000000' || lpad(n::text, 2, '0'))::uuid $$;
create or replace function pg_temp.fp() returns text language sql as
$$ select md5(coalesce(string_agg(id::text || user_id::text || facility_id::text, ',' order by id), '')) from public.user_facility_access $$;

create temp table baseline as select pg_temp.fp() as fp, (select count(*) from public.user_facility_access) as n;
grant select on baseline to authenticated;
create temp table gate_fn as select md5(prosrc) as m from pg_proc where proname = 'can_administer_user_accounts' and pronamespace = 'public'::regnamespace;

-- 0. the starting point: ANY signed-in login can write (this is the defect) -------------------------------------------------
set role authenticated;
select pg_temp.ck(pg_temp.matrix(pg_temp.id(10)) = 'select=sees 6 insert=OK insert_other=OK upsert=OK update=OK delete=OK',
  'BEFORE: a caregiver can read AND insert / update / delete user_facility_access (the defect)');
reset role;

\i :mig

-- 1. the policies, read from the catalogue -------------------------------------------------------------------------------------
select pg_temp.ck((select relrowsecurity from pg_class where oid = 'public.user_facility_access'::regclass), 'RLS is enabled');
select pg_temp.ck((select count(*) from pg_policies where schemaname = 'public' and tablename = 'user_facility_access') = 4, 'exactly four policies');
select pg_temp.ck(not exists (select 1 from pg_policies where tablename = 'user_facility_access' and policyname = 'authenticated_all'), 'authenticated_all is gone');
select pg_temp.ck((select qual from pg_policies where tablename = 'user_facility_access' and policyname = 'user_facility_access_read' and cmd = 'SELECT' and roles = '{authenticated}') = 'true',
  'reads: one SELECT policy, true, authenticated only (reading is unchanged)');
select pg_temp.ck((select with_check from pg_policies where tablename = 'user_facility_access' and policyname = 'user_facility_access_insert' and cmd = 'INSERT') ilike '%can_administer_user_accounts()%', 'INSERT is gated on can_administer_user_accounts()');
select pg_temp.ck((select qual || with_check from pg_policies where tablename = 'user_facility_access' and policyname = 'user_facility_access_update' and cmd = 'UPDATE') ilike '%can_administer_user_accounts()%can_administer_user_accounts()%', 'UPDATE is gated (USING and WITH CHECK)');
select pg_temp.ck((select qual from pg_policies where tablename = 'user_facility_access' and policyname = 'user_facility_access_delete' and cmd = 'DELETE') ilike '%can_administer_user_accounts()%', 'DELETE is gated on can_administer_user_accounts()');
select pg_temp.ck(not exists (select 1 from pg_policies where tablename = 'user_facility_access' and 'public' = any(roles)), 'no policy names public');
select pg_temp.ck((select string_agg(privilege_type, ',' order by privilege_type) from information_schema.role_table_grants where table_name = 'user_facility_access' and grantee = 'authenticated') = 'DELETE,INSERT,SELECT,UPDATE'
  and not exists (select 1 from information_schema.role_table_grants where table_name = 'user_facility_access' and grantee = 'anon'),
  'privileges unchanged: authenticated INSERT/SELECT/UPDATE/DELETE only, anon nothing');
select pg_temp.ck((select m from gate_fn) = (select md5(prosrc) from pg_proc where proname = 'can_administer_user_accounts' and pronamespace = 'public'::regnamespace), 'the migration did not touch can_administer_user_accounts()');
select pg_temp.ck(pg_temp.fp() = (select fp from baseline), 'the migration changed no row');

-- 2. table x login x operation, after ------------------------------------------------------------------------------------------
create temp table expect (n int, seat text, want text);
insert into expect select n, seat, case when writer then 'select=sees 6 insert=OK insert_other=OK upsert=OK update=OK delete=OK'
                                       else 'select=sees 6 insert=refused 42501 insert_other=refused 42501 upsert=refused 42501 update=blocked delete=blocked' end
from (values
 (1,  'executive_director (platform role user)', false),
 (2,  'app_manager', true),
 (3,  'office_manager', false), (4, 'compliance_manager', false), (5, 'accounting_manager', false),
 (6,  'resident_services_coordinator', false), (7, 'placement_agent', false), (8, 'home_director', false),
 (9,  'home_admin', false), (10, 'caregiver', false), (11, 'it_department', false),
 (12, 'INACTIVE app_manager', false),
 (13, 'platform admin, no functional role', true),
 (14, 'no role at all', false),
 (15, 'executive_director who is a platform admin', true),
 (16, 'care_home_staff', false), (17, 'care_home_admin', false)) v(n, seat, writer);
grant select on expect to authenticated;
set role authenticated;
do $$
declare r record; got text; bad int := 0;
begin
  for r in select * from expect order by n loop
    got := pg_temp.matrix(pg_temp.id(r.n));
    if got = r.want then raise notice 'PASS % -> %', r.seat, got;
    else raise warning 'FAIL % -> % (wanted %)', r.seat, got, r.want; bad := bad + 1; end if;
  end loop;
  if bad > 0 then raise exception 'FAIL % seat(s) differ', bad; end if;
end $$;

-- 3. the case Troy asked for, by name: a limited login adding / editing / removing ITS OWN access row ------------------------------
do $$
declare r record; uid uuid;
begin
  for r in select * from (values (9, 'home_admin', 'a0000000-0000-0000-0000-000000000009'), (10, 'caregiver', 'a0000000-0000-0000-0000-000000000010'),
                                 (16, 'care_home_staff', 'a0000000-0000-0000-0000-000000000016'), (17, 'care_home_admin', 'a0000000-0000-0000-0000-000000000017')) v(n, seat, own) loop
    perform set_config('test.uid', pg_temp.id(r.n)::text, true);
    perform pg_temp.ck(pg_temp.try_op('insert', r.own::uuid) = 'refused 42501', r.seat || ' inserting its own access row is refused with 42501');
    perform pg_temp.ck(pg_temp.try_op('upsert', r.own::uuid) = 'refused 42501', r.seat || ' upserting its own access row is refused with 42501');
    perform pg_temp.ck(pg_temp.try_op('update', r.own::uuid) = 'blocked', r.seat || ' moving its own row to another home changes nothing');
    perform pg_temp.ck(pg_temp.try_op('delete', r.own::uuid) = 'blocked', r.seat || ' deleting its own row changes nothing');
  end loop;
end $$;
reset role;

-- 4. signed out and the service role ---------------------------------------------------------------------------------------------
set role anon;
select pg_temp.ck(pg_temp.matrix(null) = 'select=refused 42501 insert=refused 42501 insert_other=refused 42501 upsert=refused 42501 update=refused 42501 delete=refused 42501',
  'a signed-out caller is refused everything (42501)');
reset role;
set role service_role;
select pg_temp.ck(pg_temp.matrix(null) = 'select=sees 6 insert=OK insert_other=OK upsert=OK update=OK delete=OK', 'service_role (BYPASSRLS) is unaffected: edge functions and scripts keep working');
reset role;

-- 5. nothing was left behind -----------------------------------------------------------------------------------------------------
select pg_temp.ck(pg_temp.fp() = (select fp from baseline) and (select count(*) from public.user_facility_access) = (select n from baseline), 'the table is exactly as it was after every attempt');

-- 6. re-running the migration is a no-op -------------------------------------------------------------------------------------------
\i :mig
select pg_temp.ck((select count(*) from pg_policies where tablename = 'user_facility_access') = 4, 'applying the migration twice still leaves four policies');

-- 7. the rollback file puts the table back EXACTLY as it was, and the migration can be applied again --------------------------------
\i :rb
select pg_temp.ck((select count(*) from pg_policies where tablename = 'user_facility_access') = 1
                  and exists (select 1 from pg_policies where tablename = 'user_facility_access' and policyname = 'authenticated_all' and cmd = 'ALL'
                              and roles = '{authenticated}' and permissive = 'PERMISSIVE' and qual = 'true' and with_check = 'true'),
  'ROLLBACK: the single authenticated_all FOR ALL true/true policy is back, nothing else');
set role authenticated;
select pg_temp.ck(pg_temp.matrix(pg_temp.id(10)) = 'select=sees 6 insert=OK insert_other=OK upsert=OK update=OK delete=OK', 'ROLLBACK: behaviour is the original again');
reset role;
\i :rb
select pg_temp.ck((select count(*) from pg_policies where tablename = 'user_facility_access') = 1, 'ROLLBACK is idempotent');
\i :mig
set role authenticated;
select pg_temp.ck(pg_temp.matrix(pg_temp.id(10)) = 'select=sees 6 insert=refused 42501 insert_other=refused 42501 upsert=refused 42501 update=blocked delete=blocked', 'RE-APPLY after rollback: the gate is back');
reset role;
select pg_temp.ck(pg_temp.fp() = (select fp from baseline), 'no row changed through apply, rollback and re-apply');
