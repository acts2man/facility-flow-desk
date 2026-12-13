-- Proof for 20261212191500_facility_lease_role_gate.sql and its rollback. Run AFTER 00_fixture.sql.
-- One transaction that ends in ROLLBACK. Every attempt runs FOR REAL as the simulated role (SET ROLE + auth.uid() from test.uid) inside a
-- subtransaction undone by a sentinel: 'OK' = permitted, 'OK n' = a read returned n / a value, 'refused <sqlstate>' = the real error,
-- 'blocked' = ran and matched 0 rows (how row security refuses an UPDATE / DELETE).
--   :mig = the migration, :rb = the rollback (passed by scripts/verify-facility-lease-role-gate-sql.sh)
-- Stages: 1 BEFORE (open)  ->  2 migration applied (gated)  ->  3 migration applied AGAIN (idempotent)  ->  4 rollback (open again)
--         ->  5 rollback AGAIN  ->  6 migration re-applied after rollback (gated)
-- Seat classes: W = read + write, R = read only, N = nothing. anon (seat 0) is refused on everything in every stage.
\set ON_ERROR_STOP 1
begin;
create or replace function pg_temp.ck(p_ok boolean, p_label text) returns void language plpgsql as $$
begin if p_ok then raise notice 'PASS %', p_label; else raise exception 'FAIL %', p_label; end if; end $$;
create or replace function pg_temp.id(n int) returns uuid language sql as $$ select ('00000000-0000-0000-0000-0000000000' || lpad(n::text, 2, '0'))::uuid $$;

-- t(seat, role, sql): seat 0 = nobody signed in. Restores the superuser role afterwards.
create or replace function pg_temp.t(p_seat int, p_role text, p_sql text) returns text language plpgsql as $$
declare v_n int; v_txt text; v_msg text; v_state text;
begin
  perform set_config('test.uid', case when p_seat = 0 then '' else pg_temp.id(p_seat)::text end, true);
  execute 'set local role ' || quote_ident(p_role);
  begin
    if p_sql ilike 'select%' then execute 'select (' || substr(p_sql, 8) || ')::text' into v_txt; v_n := 1;
    else execute p_sql; get diagnostics v_n = row_count; end if;
    raise exception 'UNDO:%', v_n;
  exception when others then
    get stacked diagnostics v_msg = message_text, v_state = returned_sqlstate;
    reset role;
    if v_msg like 'UNDO:%' then
      return case when substring(v_msg from 6) = '0' then 'blocked' else 'OK' || coalesce(' ' || v_txt, '') end;
    end if;
    return 'refused ' || v_state;
  end;
end $$;

create or replace function pg_temp.cell(p_seat int, p_role text, p_op text) returns text language plpgsql as $$
begin
  return pg_temp.t(p_seat, p_role, case p_op
    when 'sel'  then 'select (select count(*) from public.facility_lease)'
    when 'rent' then 'select public.rent_slice_probe()'
    when 'ins'  then $q$insert into public.facility_lease(facility_id, status) values ('00000000-0000-0000-0000-00000000f003', 'pending')$q$
    when 'upd'  then $q$update public.facility_lease set notes = 'probe'$q$
    when 'del'  then 'delete from public.facility_lease' end);
end $$;

create or replace function pg_temp.who(p_seat int) returns text language sql as $$
  select case p_seat when 0 then 'anon (signed out)' else (select coalesce(fa.assigned_role, 'platform ' || up.role || ', no role')
         || coalesce(' + addl ' || fa.additional_roles::text, '') || case when up.is_active then '' else ' (INACTIVE)' end
       from public.user_profile up left join public.functional_assignment fa on fa.user_email = up.email where up.id = pg_temp.id(p_seat)) end $$;

-- seat class after the migration: W / R / N (anon = A)
create or replace function pg_temp.cls(p_seat int) returns text language sql as $$
  select case when p_seat = 0 then 'A' when p_seat in (1, 2, 3, 13) then 'W' when p_seat in (4, 5) then 'R' else 'N' end $$;

-- prints one MATRIX line per login and asserts it. p_gated: false = everyone signed in has full access (BEFORE), true = the role gate.
create or replace function pg_temp.matrix(p_stage text, p_gated boolean) returns void language plpgsql as $$
declare s int; r text; sel text; rent text; ins text; upd text; del text; c text;
begin
  for s in select * from generate_series(0, 18) loop
    r := case when s = 0 then 'anon' else 'authenticated' end;
    sel := pg_temp.cell(s, r, 'sel'); rent := pg_temp.cell(s, r, 'rent');
    ins := pg_temp.cell(s, r, 'ins'); upd := pg_temp.cell(s, r, 'upd'); del := pg_temp.cell(s, r, 'del');
    c := pg_temp.cls(s);
    raise notice 'MATRIX %', format('%s | %-2s | %-52s | sel=%-14s rent=%-14s ins=%-14s upd=%-8s del=%s', p_stage, c, pg_temp.who(s), sel, rent, ins, upd, del);
    if c = 'A' then
      perform pg_temp.ck((sel, rent, ins, upd, del) = ('refused 42501', 'refused 42501', 'refused 42501', 'refused 42501', 'refused 42501'),
        p_stage || ': anon is refused on read, rent probe, insert, update and delete (no table privilege at all)');
    elsif not p_gated or c = 'W' then
      perform pg_temp.ck((sel, rent, ins, upd, del) = ('OK 3', 'OK 3000.00', 'OK', 'OK', 'OK'),
        p_stage || ': ' || pg_temp.who(s) || ' can read and write');
    elsif c = 'R' then
      perform pg_temp.ck((sel, rent, ins, upd, del) = ('OK 3', 'OK 3000.00', 'refused 42501', 'blocked', 'blocked'),
        p_stage || ': ' || pg_temp.who(s) || ' reads 3 rows and sees rent; insert refused, update/delete match 0 rows');
    else
      perform pg_temp.ck((sel, rent, ins, upd, del) = ('OK 0', 'OK', 'refused 42501', 'blocked', 'blocked'),
        p_stage || ': ' || pg_temp.who(s) || ' reads 0 rows, sees NO rent (NULL), insert refused, update/delete match 0 rows');
    end if;
  end loop;
end $$;

-- everything that must NOT change with the policy swap (policies are compared separately)
create or replace function pg_temp.fp() returns text language sql as $$
  select md5(concat_ws('|',
    (select string_agg(attname || format_type(atttypid, atttypmod) || attnotnull::text || coalesce(pg_get_expr(d.adbin, d.adrelid), ''), ',' order by attnum)
       from pg_attribute a left join pg_attrdef d on d.adrelid = a.attrelid and d.adnum = a.attnum
      where a.attrelid = 'public.facility_lease'::regclass and a.attnum > 0 and not a.attisdropped),
    (select string_agg(pg_get_constraintdef(oid), ',' order by conname) from pg_constraint where conrelid = 'public.facility_lease'::regclass),
    (select string_agg(indexdef, ',' order by indexname) from pg_indexes where schemaname = 'public' and tablename = 'facility_lease'),
    (select string_agg(pg_get_triggerdef(oid), ',' order by tgname) from pg_trigger where tgrelid = 'public.facility_lease'::regclass and not tgisinternal),
    (select relacl::text || relrowsecurity::text || relforcerowsecurity::text from pg_class where oid = 'public.facility_lease'::regclass),
    (select count(*)::text || sum(monthly_rent)::text || string_agg(coalesce(portal_login_email,''), ',' order by id) from public.facility_lease),
    (select string_agg(proname || md5(prosrc) || prosecdef::text || coalesce(proconfig::text, ''), ',' order by proname)
       from pg_proc where pronamespace = 'public'::regnamespace and proname in ('can_run_payout', '_has_functional_role', 'normalize_role')))) $$;
create or replace function pg_temp.pol() returns text language sql as $$
  select md5(coalesce(string_agg(policyname || cmd || roles::text || coalesce(qual, '-') || coalesce(with_check, '-') || permissive, ',' order by policyname), 'none'))
    from pg_policies where schemaname = 'public' and tablename = 'facility_lease' $$;
create temp table fp as select pg_temp.fp() as before_all, pg_temp.pol() as pol_before;

-- 0. the gate functions are the REAL ones (md5 of the body equals what live returned) ------------------------------------------
select pg_temp.ck((select md5(prosrc) from pg_proc where proname = 'can_run_payout') = '89df9c8374026f5cf0fda7a3222867fc', 'fixture: can_run_payout() body md5 = live (89df9c83...)');
select pg_temp.ck((select md5(prosrc) from pg_proc where proname = '_has_functional_role') = '4285d2d96bb143ce8206fd46422a12a9', 'fixture: _has_functional_role() body md5 = live (4285d2d9...)');
select pg_temp.ck((select md5(prosrc) from pg_proc where proname = 'normalize_role') = '0814f50865b7ddc49f75285706001e9c', 'fixture: normalize_role() body md5 = live (0814f508..., CRLF reproduced)');
select pg_temp.ck((select count(*) from pg_policies where schemaname='public' and tablename='facility_lease') = 1
  and exists (select 1 from pg_policies where tablename='facility_lease' and policyname='facility_lease_authenticated_all' and cmd='ALL' and roles='{authenticated}' and qual='true' and with_check='true' and permissive='PERMISSIVE'),
  'fixture: exactly the live policy, authenticated_all, FOR ALL TO authenticated, true / true, PERMISSIVE');
select pg_temp.ck(not has_table_privilege('anon','public.facility_lease','select,insert,update,delete,truncate,references,trigger')
  and not has_any_column_privilege('anon','public.facility_lease','select')
  and (select count(*) from information_schema.role_table_grants where table_name='facility_lease' and grantee='PUBLIC') = 0,
  'fixture: anon and PUBLIC hold nothing on the table (as live)');
select pg_temp.ck(has_table_privilege('authenticated','public.facility_lease','select,insert,update,delete')
  and not has_table_privilege('authenticated','public.facility_lease','truncate')
  and not has_table_privilege('authenticated','public.facility_lease','references')
  and not has_table_privilege('authenticated','public.facility_lease','trigger'),
  'fixture: authenticated holds arwd only (no TRUNCATE / REFERENCES / TRIGGER), as live');
select pg_temp.ck(to_regprocedure('public.can_read_facility_lease()') is null and to_regprocedure('public.can_write_facility_lease()') is null,
  'fixture: the two new gate functions do not exist yet');

-- 1. BEFORE: the defect -----------------------------------------------------------------------------------------------------
select pg_temp.matrix('1 BEFORE', false);

-- 2. migration (the committed file) -----------------------------------------------------------------------------------------
\i :mig
select pg_temp.matrix('2 AFTER', true);
select pg_temp.ck(pg_temp.fp() = (select before_all from fp), 'AFTER: columns, constraints, indexes, trigger, grants, RLS flag, row data and the three existing gate functions are byte-identical to BEFORE');
select pg_temp.ck((select count(*) from pg_policies where schemaname='public' and tablename='facility_lease') = 4, 'AFTER: exactly four policies');
select pg_temp.ck(not exists (select 1 from pg_policies where tablename='facility_lease' and (qual='true' or with_check='true' or roles <> '{authenticated}')),
  'AFTER: no policy is literally true, and every policy is TO authenticated only');
select pg_temp.ck(not exists (select 1 from pg_policies where tablename='facility_lease' and policyname='facility_lease_authenticated_all'), 'AFTER: authenticated_all is gone');
select pg_temp.ck((select count(distinct cmd) from pg_policies where tablename='facility_lease') = 4
  and (select count(*) from pg_policies where tablename='facility_lease' and cmd in ('SELECT','INSERT','UPDATE','DELETE')) = 4, 'AFTER: one policy per command (SELECT, INSERT, UPDATE, DELETE)');
select pg_temp.ck(not exists (select 1 from pg_policies where tablename='facility_lease' and cmd = 'ALL'), 'AFTER: no FOR ALL policy');
select pg_temp.ck(exists (select 1 from pg_policies where tablename='facility_lease' and cmd='SELECT' and qual like '%can_read_facility_lease%' and qual not like '%can_write_facility_lease%'),
  'AFTER: the SELECT policy calls the READ gate only');
select pg_temp.ck((select count(*) from pg_policies where tablename='facility_lease' and cmd in ('INSERT','UPDATE','DELETE')
                    and coalesce(qual, with_check) like '%can_write_facility_lease%' and coalesce(qual, with_check) not like '%can_read_facility_lease%'
                    and (with_check is null or with_check like '%can_write_facility_lease%')) = 3,
  'AFTER: INSERT / UPDATE / DELETE policies call the WRITE gate only (USING and WITH CHECK where they have both)');
select pg_temp.ck((select relrowsecurity from pg_class where oid='public.facility_lease'::regclass), 'AFTER: row security is on');
-- the two new functions
select pg_temp.ck((select count(*) from pg_proc where pronamespace='public'::regnamespace and proname in ('can_read_facility_lease','can_write_facility_lease')
                    and prosecdef and provolatile = 's' and proconfig::text like '%search_path=public, pg_temp%') = 2,
  'AFTER: both gates are SECURITY DEFINER, STABLE, with a fixed search_path');
select pg_temp.ck(not has_function_privilege('anon','public.can_read_facility_lease()','execute') and not has_function_privilege('anon','public.can_write_facility_lease()','execute')
  and (select count(*) from pg_proc p, aclexplode(p.proacl) a where p.proname in ('can_read_facility_lease','can_write_facility_lease') and a.grantee = 0) = 0
  and has_function_privilege('authenticated','public.can_read_facility_lease()','execute') and has_function_privilege('authenticated','public.can_write_facility_lease()','execute')
  and has_function_privilege('service_role','public.can_read_facility_lease()','execute') and has_function_privilege('service_role','public.can_write_facility_lease()','execute'),
  'AFTER: PUBLIC and anon cannot execute either gate; authenticated and service_role can');
select pg_temp.ck(pg_temp.t(0, 'anon', 'select public.can_read_facility_lease()') = 'refused 42501' and pg_temp.t(0, 'anon', 'select public.can_write_facility_lease()') = 'refused 42501',
  'AFTER: a signed-out call of either gate is refused (42501)');
-- the gates answer per seat, directly
do $$
declare s int; w text; r text;
begin
  for s in select * from generate_series(1, 18) loop
    w := pg_temp.t(s, 'authenticated', 'select public.can_write_facility_lease()');
    r := pg_temp.t(s, 'authenticated', 'select public.can_read_facility_lease()');
    perform pg_temp.ck(w || ' / ' || r = case pg_temp.cls(s) when 'W' then 'OK true / OK true' when 'R' then 'OK false / OK true' else 'OK false / OK false' end,
      'AFTER: gate functions for ' || pg_temp.who(s) || ' -> write=' || w || ' read=' || r);
  end loop;
end $$;
-- documented behaviour, asserted so a change shows up
select pg_temp.ck(pg_temp.t(10, 'authenticated', 'select public.can_run_payout()') = 'OK true'
  and pg_temp.t(10, 'authenticated', 'select public.can_write_facility_lease()') = 'OK false',
  'DOCUMENTED: can_run_payout() does not check is_active (inactive office_manager = true); the new write gate does (= false)');
select pg_temp.ck(pg_temp.t(13, 'authenticated', 'select public.can_run_payout()') = 'OK true'
  and pg_temp.t(13, 'authenticated', 'select public.can_write_facility_lease()') = 'OK true',
  'DOCUMENTED: a caregiver with additional_roles office_manager passes the write gate (can_run_payout() counts additional_roles)');
select pg_temp.ck(pg_temp.t(17, 'authenticated', 'select public.can_run_payout()') = 'OK true'
  and pg_temp.t(17, 'authenticated', 'select public.can_write_facility_lease()') = 'OK false'
  and pg_temp.t(17, 'authenticated', 'select public.can_read_facility_lease()') = 'OK false',
  'DESIGN: an office_manager whose is_active is NULL passes can_run_payout() but is refused by both new gates (NULL is not active)');
select pg_temp.ck(pg_temp.t(18, 'authenticated', 'select public.can_read_facility_lease()') = 'OK false',
  'DOCUMENTED: the join is on the exact email, like _has_functional_role(): an accounting_manager whose assignment email differs only in case is refused');
select pg_temp.ck(pg_temp.t(14, 'authenticated', 'select public.can_read_facility_lease()') = 'OK false'
  and pg_temp.t(16, 'authenticated', 'select public.can_read_facility_lease()') = 'OK false',
  'DESIGN: an additional_roles entry of accounting_manager / resident_services_coordinator grants NO read (read-only seats are PRIMARY role only)');
-- service_role and the owner are unaffected
select pg_temp.ck(pg_temp.t(0, 'service_role', 'select (select count(*) from public.facility_lease)') = 'OK 3'
  and pg_temp.t(0, 'service_role', $q$insert into public.facility_lease(facility_id, status) values ('00000000-0000-0000-0000-00000000f003', 'pending')$q$) = 'OK'
  and (select count(*) from public.facility_lease) = 3,
  'AFTER: service_role (BYPASSRLS) still reads and writes; the table owner still reads');
-- a write seat cannot be used to smuggle a row past WITH CHECK: update stays allowed for the seat itself
select pg_temp.ck(pg_temp.t(1, 'authenticated', $q$update public.facility_lease set monthly_rent = 1234 where id = '00000000-0000-0000-0000-00000000fa01'$q$) = 'OK',
  'AFTER: a write seat updating one lease works (USING and WITH CHECK both pass)');
-- the delete cascade into the parent is NOT changed by this migration (named follow-up)
select pg_temp.ck((select confdeltype from pg_constraint where conname = 'facility_lease_facility_id_fkey') = 'c', 'AFTER: the facility -> facility_lease ON DELETE CASCADE is unchanged (named follow-up)');

-- 3. migration again (idempotent) -------------------------------------------------------------------------------------------
create temp table pol_after as select pg_temp.pol() as p;
\i :mig
select pg_temp.ck(pg_temp.pol() = (select p from pol_after), 'idempotent: applying the migration twice leaves byte-identical policies');
select pg_temp.ck(pg_temp.fp() = (select before_all from fp), 'idempotent: nothing else changed');
select pg_temp.matrix('3 AFTER x2', true);

-- 4. the rollback (the committed file) --------------------------------------------------------------------------------------
\i :rb
select pg_temp.ck(pg_temp.pol() = (select pol_before from fp), 'ROLLBACK: the policy set is byte-identical to the one read from live (name, command, roles, USING, WITH CHECK, permissive)');
select pg_temp.ck(pg_temp.fp() = (select before_all from fp), 'ROLLBACK: nothing else changed (columns, indexes, trigger, grants, rows, the three existing gate functions)');
select pg_temp.ck(to_regprocedure('public.can_read_facility_lease()') is null and to_regprocedure('public.can_write_facility_lease()') is null, 'ROLLBACK: the two new gate functions are gone');
select pg_temp.matrix('4 ROLLED BACK', false);

-- 5. rollback again (idempotent)
\i :rb
select pg_temp.ck(pg_temp.pol() = (select pol_before from fp), 'idempotent: running the rollback twice still leaves the original policy only');

-- 6. re-apply after rollback ------------------------------------------------------------------------------------------------
\i :mig
select pg_temp.ck(pg_temp.pol() = (select p from pol_after), 'RE-APPLY: policies after rollback + re-apply are byte-identical to the first apply');
select pg_temp.ck(pg_temp.fp() = (select before_all from fp), 'RE-APPLY: nothing else changed');
select pg_temp.matrix('6 RE-APPLIED', true);

select 'PROOF COMPLETE' as result;
rollback;
