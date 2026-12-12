-- Proof for 20261212191400_facility_lease_payment_payout_seats_only.sql and its rollback. Run AFTER 00_fixture.sql.
-- One transaction that ends in ROLLBACK. Every attempt runs FOR REAL as the simulated role (SET ROLE + auth.uid() from test.uid) inside a
-- subtransaction undone by a sentinel: 'OK' = permitted, 'OK n' = a read returned n rows, 'refused <sqlstate>' = the real error,
-- 'blocked' = ran and matched 0 rows (how row security refuses an UPDATE / DELETE).
--   :mig = the migration, :rb = the rollback (passed by scripts/verify-facility-lease-payment-gate-sql.sh)
-- Stages: 1 BEFORE (open)  ->  2 migration applied (gated)  ->  3 migration applied AGAIN (idempotent)  ->  4 rollback (open again)
--         ->  5 rollback AGAIN  ->  6 migration re-applied after rollback (gated)
\set ON_ERROR_STOP 1
begin;
create or replace function pg_temp.ck(p_ok boolean, p_label text) returns void language plpgsql as $$
begin if p_ok then raise notice 'PASS %', p_label; else raise exception 'FAIL %', p_label; end if; end $$;
create or replace function pg_temp.id(n int) returns uuid language sql as $$ select ('00000000-0000-0000-0000-0000000000' || lpad(n::text, 2, '0'))::uuid $$;

-- t(seat, role, sql): seat 0 = nobody signed in. Restores the superuser role afterwards.
create or replace function pg_temp.t(p_seat int, p_role text, p_sql text) returns text language plpgsql as $$
declare v_n int; v_txt text; v_msg text; v_state text; v_email text;
begin
  select email into v_email from public.user_profile where id = pg_temp.id(p_seat);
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

-- the four commands, as one cell each
create or replace function pg_temp.cell(p_seat int, p_role text, p_op text) returns text language plpgsql as $$
begin
  return pg_temp.t(p_seat, p_role, case p_op
    when 'sel' then 'select (select count(*) from public.facility_lease_payment)'
    when 'ins' then $q$insert into public.facility_lease_payment(lease_id, amount) values ('00000000-0000-0000-0000-00000000fa01', 1.00)$q$
    when 'upd' then $q$update public.facility_lease_payment set notes = 'probe'$q$
    when 'del' then 'delete from public.facility_lease_payment' end);
end $$;

create or replace function pg_temp.who(p_seat int) returns text language sql as $$
  select case p_seat when 0 then 'anon (signed out)' else (select coalesce(fa.assigned_role, 'platform admin, no role')
         || coalesce(' + addl ' || fa.additional_roles::text, '') || case when up.is_active then '' else ' (INACTIVE)' end
       from public.user_profile up left join public.functional_assignment fa on fa.user_email = up.email where up.id = pg_temp.id(p_seat)) end $$;

-- prints one MATRIX line per login and asserts it. p_gated: false = everyone signed in has full access, true = only the payout seats.
create or replace function pg_temp.matrix(p_stage text, p_gated boolean) returns void language plpgsql as $$
declare s int; r text; sel text; ins text; upd text; del text; allowed boolean;
begin
  for s in select * from generate_series(0, 11) loop
    r := case when s = 0 then 'anon' else 'authenticated' end;
    sel := pg_temp.cell(s, r, 'sel'); ins := pg_temp.cell(s, r, 'ins'); upd := pg_temp.cell(s, r, 'upd'); del := pg_temp.cell(s, r, 'del');
    raise notice 'MATRIX %', format('%s | %-34s | sel=%-14s ins=%-14s upd=%-14s del=%s', p_stage, pg_temp.who(s), sel, ins, upd, del);
    allowed := s in (1, 2, 3, 8);   -- the three seats + the additional_roles edge case; an INACTIVE (9) or NULL-is_active (11) login is refused
    if s = 0 then
      perform pg_temp.ck((sel, ins, upd, del) = ('refused 42501', 'refused 42501', 'refused 42501', 'refused 42501'),
        p_stage || ': anon is refused on all four commands (no table privilege at all)');
    elsif not p_gated or allowed then
      perform pg_temp.ck((sel, ins, upd, del) = ('OK 3', 'OK', 'OK', 'OK'),
        p_stage || ': ' || pg_temp.who(s) || ' can read and write');
    else
      perform pg_temp.ck((sel, ins, upd, del) = ('OK 0', 'refused 42501', 'blocked', 'blocked'),
        p_stage || ': ' || pg_temp.who(s) || ' reads 0 rows, insert refused, update/delete match 0 rows');
    end if;
  end loop;
end $$;

-- everything that must NOT change with the policy swap (policies are compared separately)
create or replace function pg_temp.fp() returns text language sql as $$
  select md5(concat_ws('|',
    (select string_agg(attname || format_type(atttypid, atttypmod) || attnotnull::text || coalesce(pg_get_expr(d.adbin, d.adrelid), ''), ',' order by attnum)
       from pg_attribute a left join pg_attrdef d on d.adrelid = a.attrelid and d.adnum = a.attnum
      where a.attrelid = 'public.facility_lease_payment'::regclass and a.attnum > 0 and not a.attisdropped),
    (select string_agg(pg_get_constraintdef(oid), ',' order by conname) from pg_constraint where conrelid = 'public.facility_lease_payment'::regclass),
    (select string_agg(indexdef, ',' order by indexname) from pg_indexes where schemaname = 'public' and tablename = 'facility_lease_payment'),
    (select string_agg(pg_get_triggerdef(oid), ',' order by tgname) from pg_trigger where tgrelid = 'public.facility_lease_payment'::regclass and not tgisinternal),
    (select relacl::text || relrowsecurity::text || relforcerowsecurity::text from pg_class where oid = 'public.facility_lease_payment'::regclass),
    (select count(*)::text || sum(amount)::text from public.facility_lease_payment),
    (select string_agg(proname || md5(prosrc) || prosecdef::text || coalesce(proconfig::text, ''), ',' order by proname)
       from pg_proc where pronamespace = 'public'::regnamespace and proname in ('can_run_payout', '_has_functional_role', 'normalize_role')))) $$;
create or replace function pg_temp.pol() returns text language sql as $$
  select md5(coalesce(string_agg(policyname || cmd || roles::text || coalesce(qual, '-') || coalesce(with_check, '-') || permissive, ',' order by policyname), 'none'))
    from pg_policies where schemaname = 'public' and tablename = 'facility_lease_payment' $$;
create temp table fp as select pg_temp.fp() as before_all, pg_temp.pol() as pol_before;

-- 0. the gate functions are the REAL ones (md5 of the body equals what live returned) ------------------------------------------
select pg_temp.ck((select md5(prosrc) from pg_proc where proname = 'can_run_payout') = '89df9c8374026f5cf0fda7a3222867fc', 'fixture: can_run_payout() body md5 = live (89df9c83...)');
select pg_temp.ck((select md5(prosrc) from pg_proc where proname = '_has_functional_role') = '4285d2d96bb143ce8206fd46422a12a9', 'fixture: _has_functional_role() body md5 = live (4285d2d9...)');
select pg_temp.ck((select md5(prosrc) from pg_proc where proname = 'normalize_role') = '0814f50865b7ddc49f75285706001e9c', 'fixture: normalize_role() body md5 = live (0814f508..., CRLF reproduced)');
select pg_temp.ck((select count(*) from pg_policies where schemaname='public' and tablename='facility_lease_payment') = 1
  and exists (select 1 from pg_policies where tablename='facility_lease_payment' and policyname='facility_lease_payment_authenticated_all' and cmd='ALL' and roles='{authenticated}' and qual='true' and with_check='true'),
  'fixture: exactly the live policy, authenticated_all, FOR ALL TO authenticated, true / true');
select pg_temp.ck(not has_table_privilege('anon','public.facility_lease_payment','select,insert,update,delete,truncate,references,trigger')
  and not has_any_column_privilege('anon','public.facility_lease_payment','select')
  and (select count(*) from information_schema.role_table_grants where table_name='facility_lease_payment' and grantee='PUBLIC') = 0,
  'fixture: anon and PUBLIC hold nothing on the table (as live)');
select pg_temp.ck(has_table_privilege('authenticated','public.facility_lease_payment','select,insert,update,delete')
  and not has_table_privilege('authenticated','public.facility_lease_payment','truncate')
  and not has_table_privilege('authenticated','public.facility_lease_payment','references')
  and not has_table_privilege('authenticated','public.facility_lease_payment','trigger'),
  'fixture: authenticated holds arwd only (no TRUNCATE / REFERENCES / TRIGGER), as live');

-- 1. BEFORE: the defect -----------------------------------------------------------------------------------------------------
select pg_temp.matrix('1 BEFORE', false);

-- 2. migration (the committed file) -----------------------------------------------------------------------------------------
\i :mig
select pg_temp.matrix('2 AFTER', true);
select pg_temp.ck(pg_temp.fp() = (select before_all from fp), 'AFTER: columns, constraints, indexes, trigger, grants, RLS flag, row data and all three gate functions are byte-identical to BEFORE');
select pg_temp.ck((select count(*) from pg_policies where schemaname='public' and tablename='facility_lease_payment') = 4, 'AFTER: exactly four policies');
select pg_temp.ck(not exists (select 1 from pg_policies where tablename='facility_lease_payment' and (qual='true' or with_check='true' or roles <> '{authenticated}')),
  'AFTER: no policy is literally true, and every policy is TO authenticated only');
select pg_temp.ck(not exists (select 1 from pg_policies where tablename='facility_lease_payment' and policyname='facility_lease_payment_authenticated_all'), 'AFTER: authenticated_all is gone');
select pg_temp.ck((select count(distinct cmd) from pg_policies where tablename='facility_lease_payment') = 4
  and (select count(*) from pg_policies where tablename='facility_lease_payment' and cmd in ('SELECT','INSERT','UPDATE','DELETE')) = 4, 'AFTER: one policy per command (SELECT, INSERT, UPDATE, DELETE)');
select pg_temp.ck(not exists (select 1 from pg_policies where tablename='facility_lease_payment'
  and coalesce(qual, with_check) not like '%can_use_facility_lease_payment%'), 'AFTER: every policy is gated on can_use_facility_lease_payment() (payout seat AND active login) and nothing else');
select pg_temp.ck(not has_function_privilege('anon', 'public.can_use_facility_lease_payment()', 'execute')
  and has_function_privilege('authenticated', 'public.can_use_facility_lease_payment()', 'execute')
  and (select count(*) from information_schema.routine_privileges where routine_name = 'can_use_facility_lease_payment' and grantee = 'PUBLIC') = 0,
  'AFTER: the gate function is not executable by anon or PUBLIC, only by authenticated / service_role');
select pg_temp.ck((select prosecdef and proconfig = array['search_path=public'] from pg_proc where proname = 'can_use_facility_lease_payment'), 'AFTER: the gate function is SECURITY DEFINER with a pinned search_path');
select pg_temp.ck(not has_table_privilege('anon','public.facility_lease_payment','select,insert,update,delete')
  and has_table_privilege('authenticated','public.facility_lease_payment','select,insert,update,delete')
  and not has_table_privilege('authenticated','public.facility_lease_payment','truncate'), 'AFTER: grants unchanged (the migration changes policies only)');
select pg_temp.ck(pg_temp.t(0,'service_role','select (select count(*) from public.facility_lease_payment)') = 'OK 3', 'AFTER: service_role (BYPASSRLS) still reads every row');
select pg_temp.ck(pg_temp.t(0,'service_role',$q$update public.facility_lease_payment set notes = 'svc'$q$) = 'OK', 'AFTER: service_role still writes');
select pg_temp.ck(pg_temp.t(0,'postgres','delete from public.facility_lease_payment') = 'OK', 'AFTER: postgres (owner / migrations / SQL editor) still deletes');
-- the note: additional_roles and is_active, recorded as behaviour of can_run_payout(), not changed here
select pg_temp.ck(pg_temp.t(8,'authenticated','select (select count(*) from public.facility_lease_payment)') = 'OK 3',
  'NOTE: a caregiver with additional_roles = [office_manager] PASSES (can_run_payout counts additional_roles)');
select pg_temp.ck(pg_temp.t(9,'authenticated','select (select count(*) from public.facility_lease_payment)') = 'OK 0',
  'ACTIVE CHECK: an INACTIVE office_manager reads 0 rows (can_run_payout alone would let them in; this table also requires is_active)');
select pg_temp.ck(pg_temp.t(11,'authenticated','select (select count(*) from public.facility_lease_payment)') = 'OK 0',
  'ACTIVE CHECK: an office_manager with is_active NULL reads 0 rows (NULL is not active)');
select pg_temp.ck(pg_temp.t(9,'authenticated',$q$update public.facility_lease_payment set notes = 'x'$q$) = 'blocked'
  and pg_temp.t(9,'authenticated',$q$insert into public.facility_lease_payment(lease_id, amount) values ('00000000-0000-0000-0000-00000000fa01', 1.00)$q$) = 'refused 42501'
  and pg_temp.t(9,'authenticated','delete from public.facility_lease_payment') = 'blocked',
  'ACTIVE CHECK: an INACTIVE office_manager cannot write either (insert refused, update / delete match 0)');
select pg_temp.ck(pg_temp.t(10,'authenticated','select (select count(*) from public.facility_lease_payment)') = 'OK 0',
  'NOTE: a platform admin with no functional role does NOT pass');
-- a write cannot be used to smuggle a row past the gate: a denied seat cannot even update into visibility
select pg_temp.ck(pg_temp.t(4,'authenticated',$q$update public.facility_lease_payment set amount = 0 where id is not null$q$) = 'blocked', 'AFTER: accounting_manager cannot zero out an installment amount');
select pg_temp.ck(pg_temp.t(5,'authenticated',$q$update public.facility_lease_payment set active = false$q$) = 'blocked', 'AFTER: compliance_manager (Team Lead) cannot deactivate installments');

-- 3. apply AGAIN (idempotent) -----------------------------------------------------------------------------------------------
create temp table pol_after as select pg_temp.pol() as p;
\i :mig
select pg_temp.ck(pg_temp.pol() = (select p from pol_after), 'idempotent: applying the migration twice leaves byte-identical policies');
select pg_temp.matrix('3 AFTER x2', true);

-- 4. the rollback (the committed file) --------------------------------------------------------------------------------------
\i :rb
select pg_temp.ck(pg_temp.pol() = (select pol_before from fp), 'ROLLBACK: the policy set is byte-identical to the one read from live (name, command, roles, USING, WITH CHECK)');
select pg_temp.ck(to_regprocedure('public.can_use_facility_lease_payment()') is null, 'ROLLBACK: the gate function is dropped again');
select pg_temp.ck(pg_temp.fp() = (select before_all from fp), 'ROLLBACK: nothing else changed (columns, indexes, trigger, grants, rows, gate functions)');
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
