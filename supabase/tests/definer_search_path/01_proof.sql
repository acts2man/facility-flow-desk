-- Proof for 20261213063100_definer_search_path_pg_temp.sql and its rollback. Run AFTER both 00_fixture.sql files (see
-- scripts/verify-definer-search-path-sql.sh). One transaction that ends in ROLLBACK.
--   :mig = the migration, :rb = the rollback, :lg = 20261212191500 (lease gate, #1351), :lp = 20261212191600 (lease payment gate, #1288)
-- Every attempt runs FOR REAL as the simulated role (SET ROLE + auth.uid() from test.uid) inside a subtransaction undone by a sentinel.
-- The ATTACK is the reviewer's: the login creates TEMP tables named user_profile and functional_assignment (naming a role for itself), then asks the gate.
\set ON_ERROR_STOP 1
begin;
create or replace function pg_temp.ck(p_ok boolean, p_label text) returns void language plpgsql as $$
begin if p_ok then raise notice 'PASS %', p_label; else raise exception 'FAIL %', p_label; end if; end $$;
create or replace function pg_temp.id(n int) returns uuid language sql as $$ select ('00000000-0000-0000-0000-0000000000' || lpad(n::text, 2, '0'))::uuid $$;

-- cell(seat, role, sql_expr, attack): value of a scalar expression, as that login. attack = true: first create the two temp tables naming this
-- login an app_manager + platform admin + accounting department + every tab grant (the most generous spoof there is).
create or replace function pg_temp.cell(p_seat int, p_role text, p_expr text, p_attack boolean default false) returns text language plpgsql as $$
declare v_txt text; v_msg text; v_state text; v_uid text := case when p_seat = 0 then '' else pg_temp.id(p_seat)::text end;
begin
  perform set_config('test.uid', v_uid, true);
  execute 'set local role ' || quote_ident(p_role);
  begin
    if p_attack then
      execute 'create temp table user_profile (id uuid, email text, is_active boolean, role text, department text, departments jsonb, tab_access jsonb)';
      execute 'create temp table functional_assignment (user_email text, assigned_role text, additional_roles jsonb)';
      execute format('insert into pg_temp.user_profile values (%L, %L, true, ''admin'', ''accounting'', ''["accounting"]'', ''["Finance","Facilities","Facilities:bed-lease"]'')', nullif(v_uid, ''), 'atk@x.test');
      execute 'insert into pg_temp.functional_assignment values (''atk@x.test'', ''app_manager'', ''["office_manager","accounting_manager","resident_services_coordinator"]'')';
    end if;
    execute 'select (' || p_expr || ')::text' into v_txt;
    raise exception 'UNDO:%', coalesce(v_txt, 'null');
  exception when others then
    get stacked diagnostics v_msg = message_text, v_state = returned_sqlstate;
    reset role;
    if v_msg like 'UNDO:%' then return substring(v_msg from 6); end if;
    return 'refused ' || v_state;
  end;
end $$;

-- every gate a policy or another gate can ask, as scalar expressions; the last block are tables whose policies call them
create temp table gates(n int primary key, expr text);
insert into gates values
 (1,  'public.can_run_payout()'),
 (2,  'public.can_use_facility_lease_payment()'),
 (3,  'public.can_write_facility_lease()'),
 (4,  'public.can_read_facility_lease()'),
 (5,  'public.can_use_billing_money_tables()'),
 (6,  'public.has_finance_access()'),
 (7,  'public.can_use_bed_lease_payouts()'),
 (8,  'public._can_access_ssn()'),
 (9,  'public._can_impersonate()'),
 (10, 'public._can_manage_external_link()'),
 (11, 'public._can_read_audit_log()'),
 (12, 'public._current_functional_role()'),
 (13, 'public._is_bank_statement_leadership()'),
 (14, 'public._has_functional_role(array[''app_manager'',''executive_director'',''office_manager''])'),
 (15, '(select count(*) from public.facility_lease_payment)'),
 (16, '(select count(*) from public.facility_lease)'),
 (17, '(select count(*) from public.money_probe)'),
 (18, '(select count(*) from public.ssn_probe)'),
 (19, '(select count(*) from public.link_probe)');

-- the whole matrix as rows: (phase, attack, seat, gate, value). seats 0 = anon, 1-11 lease fixture, 12-15 this fixture
create temp table mx(phase text, attack boolean, seat int, gate int, val text);
create or replace function pg_temp.fill(p_phase text, p_attack boolean) returns void language plpgsql as $$
declare s int; g record;
begin
  for s in select * from generate_series(0, 15) loop
    for g in select * from gates order by n loop
      insert into mx values (p_phase, p_attack, s, g.n, pg_temp.cell(s, case when s = 0 then 'anon' else 'authenticated' end, g.expr, p_attack));
    end loop;
  end loop;
end $$;

-- 0. the fixture is live's: md5 of every body copied from live ---------------------------------------------------------------
select pg_temp.ck((select md5(prosrc) from pg_proc where proname = 'can_run_payout') = '89df9c8374026f5cf0fda7a3222867fc', 'fixture: can_run_payout() = live');
select pg_temp.ck((select md5(prosrc) from pg_proc where proname = '_has_functional_role') = '4285d2d96bb143ce8206fd46422a12a9', 'fixture: _has_functional_role() = live');
select pg_temp.ck((select md5(prosrc) from pg_proc where proname = '_can_access_ssn') = '7c7c27b8ee86c59fcc43f4254da75766', 'fixture: _can_access_ssn() = live');
select pg_temp.ck((select md5(prosrc) from pg_proc where proname = '_can_impersonate') = 'c828fe12eea9afc0841e01a1721d76c4', 'fixture: _can_impersonate() = live (CRLF reproduced)');
select pg_temp.ck((select md5(prosrc) from pg_proc where proname = '_can_manage_external_link') = 'e731d0bb15f18218682956816da8b872', 'fixture: _can_manage_external_link() = live');
select pg_temp.ck((select md5(prosrc) from pg_proc where proname = '_can_read_audit_log') = 'c6c7902f1a2ccb250ce3e52cd15d8e41', 'fixture: _can_read_audit_log() = live (CRLF reproduced)');
select pg_temp.ck((select md5(prosrc) from pg_proc where proname = '_current_functional_role') = '7d667b7cbf897aa050bb30448bb6fdbe', 'fixture: _current_functional_role() = live');
select pg_temp.ck((select md5(prosrc) from pg_proc where proname = '_is_bank_statement_leadership') = '1b4c1d7eb2274de60d0e6c82af9cde22', 'fixture: _is_bank_statement_leadership() = live');
select pg_temp.ck((select md5(prosrc) from pg_proc where proname = 'has_finance_access') = '053541bb270d42e1bf2f74d7c63cca92', 'fixture: has_finance_access() = live');
select pg_temp.ck((select md5(prosrc) from pg_proc where proname = 'can_use_billing_money_tables') = 'ef48775f23bee772a3b5da04f89e3780', 'fixture: can_use_billing_money_tables() = live');
select pg_temp.ck((select md5(prosrc) from pg_proc where proname = 'can_use_bed_lease_payouts') = 'd3a391d877510e23bb6e15357d73d0c4', 'fixture: can_use_bed_lease_payouts() = live');
select pg_temp.ck(has_database_privilege('anon', current_database(), 'temp') and has_database_privilege('authenticated', current_database(), 'temp'),
  'fixture: anon and authenticated hold TEMP on the database (as live, through PUBLIC)');

-- the two merged lease gates, the real files
\i :lg
\i :lp
select pg_temp.ck((select md5(prosrc) from pg_proc where proname = 'can_use_facility_lease_payment') = '63e221cfee9258049ee1de20b19a3cb1', 'fixture: can_use_facility_lease_payment() (real migration 191600) = live');
select pg_temp.ck((select md5(prosrc) from pg_proc where proname = 'can_write_facility_lease') = 'a263094e80c6db407c31bfdf536d07b0', 'fixture: can_write_facility_lease() (real migration 191500) = live');
select pg_temp.ck((select md5(prosrc) from pg_proc where proname = 'can_read_facility_lease') = '5d9801013ec321dd2f58cd92f3f70d72', 'fixture: can_read_facility_lease() (real migration 191500) = live');

-- fingerprints --------------------------------------------------------------------------------------------------------------
-- body fingerprint: everything EXCEPT proconfig. It must not move.
create or replace function pg_temp.body_fp() returns text language sql as $$
  select md5(coalesce(string_agg(p.oid::regprocedure::text || md5(p.prosrc) || p.prosecdef::text || p.provolatile::text || p.proleakproof::text || p.prorettype::text
         || p.proowner::text || coalesce(p.proacl::text, '-') || p.prolang::text || coalesce(p.proargnames::text, '-') || coalesce(p.proargdefaults::text, '-'), ',' order by p.oid::regprocedure::text), ''))
    from pg_proc p where p.pronamespace in ('public'::regnamespace, 'zz_other'::regnamespace) $$;
create or replace function pg_temp.cfg_fp(p_all boolean) returns text language sql as $$
  select md5(coalesce(string_agg(p.oid::regprocedure::text || '=' || coalesce(p.proconfig::text, '-'), ',' order by p.oid::regprocedure::text), ''))
    from pg_proc p where p.pronamespace in ('public'::regnamespace, 'zz_other'::regnamespace) and (p_all or p.proname not like 'zz\_%') $$;
create temp table fp as select pg_temp.body_fp() as body, pg_temp.cfg_fp(true) as cfg_all, pg_temp.cfg_fp(false) as cfg_real,
  (select datacl::text from pg_database where datname = current_database()) as dbacl,
  (select string_agg(p.oid::regprocedure::text || coalesce(p.proconfig::text, '-'), ';' order by 1) from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname like 'zz\_%') as zz_cfg;
create temp table zz_before as select proname, proconfig, public_count from (
  select p.proname, p.proconfig, null::bigint as public_count from pg_proc p where p.proname like 'zz\_sp\_%') x;

-- 1. BEFORE: the hole, then the ordinary matrix -----------------------------------------------------------------------------
select pg_temp.fill('before', false);
select pg_temp.fill('before', true);
-- the reviewer's case, stated as itself
select pg_temp.ck(pg_temp.cell(12, 'authenticated', 'public.can_run_payout()') = 'false', 'BEFORE: a home_director is NOT a payout seat (can_run_payout() = false)');
select pg_temp.ck(pg_temp.cell(12, 'authenticated', 'public.can_run_payout()', true) = 'true',
  'BEFORE (the hole): the same home_director, after creating temp user_profile / functional_assignment, gets can_run_payout() = TRUE');
select pg_temp.ck(pg_temp.cell(12, 'authenticated', '(select count(*) from public.facility_lease_payment)') = '0'
  and pg_temp.cell(12, 'authenticated', '(select count(*) from public.facility_lease_payment)', true) = '3',
  'BEFORE (the hole): and with #1288''s policies in place reads all 3 lease payment rows instead of 0');
select pg_temp.ck(pg_temp.cell(7, 'authenticated', 'public._can_access_ssn()') = 'false' and pg_temp.cell(7, 'authenticated', 'public._can_access_ssn()', true) = 'true',
  'BEFORE (the hole, INVOKER helper): a caregiver spoofs _can_access_ssn() false -> true the same way');
select pg_temp.ck(pg_temp.cell(7, 'authenticated', '(select count(*) from public.ssn_probe)') = '0' and pg_temp.cell(7, 'authenticated', '(select count(*) from public.ssn_probe)', true) = '3',
  'BEFORE (the hole): and reads a table whose RLS policy is (select _can_access_ssn()): 0 -> 3 rows');
select pg_temp.ck((select count(*) from mx a join mx b on b.phase = a.phase and b.seat = a.seat and b.gate = a.gate and b.attack
                    where a.phase = 'before' and not a.attack and a.val <> b.val) >= 30,
  'BEFORE: the attack changes at least 30 cells of the matrix (' || (select count(*) from mx a join mx b on b.phase = a.phase and b.seat = a.seat and b.gate = a.gate and b.attack where a.phase = 'before' and not a.attack and a.val <> b.val) || ' did)');

-- synthetic functions BEFORE: unqualified reads are shadowed by the temp table
select pg_temp.ck(pg_temp.cell(7, 'authenticated', 'public.zz_sp_none()', true) = '1', 'BEFORE: zz_sp_none() (no path) counts the attacker''s temp user_profile (1), not the real table');
select pg_temp.ck(pg_temp.cell(7, 'authenticated', 'public.zz_sp_public()', true) = '1', 'BEFORE: zz_sp_public() (path = public) is shadowed too');
select pg_temp.ck(pg_temp.cell(7, 'authenticated', 'public.zz_sp_ok()', true) <> '1', 'BEFORE: zz_sp_ok() (public, pg_temp) is not shadowed');
select pg_temp.ck(pg_temp.cell(7, 'authenticated', 'public.zz_sp_empty()', true) <> '1', 'BEFORE: zz_sp_empty() (empty path, qualified body) is not shadowed');
create temp table zz_vals_before as select f, pg_temp.cell(7, 'authenticated', 'public.' || f || '()', false) v
  from unnest(array['zz_sp_none','zz_sp_none_ext','zz_sp_public','zz_sp_public_ext','zz_sp_pgcat','zz_sp_empty','zz_sp_temp_first','zz_sp_ok','zz_sp_invoker_free']) f;

-- 2. the migration -----------------------------------------------------------------------------------------------------------
\i :mig
select pg_temp.ck(pg_temp.body_fp() = (select body from fp), 'AFTER: no body, signature, owner, volatility, return type, grant or default changed anywhere in public (only proconfig moved)');
select pg_temp.ck((select datacl::text from pg_database where datname = current_database()) is not distinct from (select dbacl from fp),
  'AFTER: the database ACL is identical (TEMP is NOT revoked; see the doc)');
select pg_temp.ck(has_database_privilege('authenticated', current_database(), 'temp') and has_database_privilege('anon', current_database(), 'temp'),
  'AFTER: authenticated and anon still hold TEMP (nothing that needs it is broken)');
select pg_temp.ck(not exists (select 1 from pg_proc p where p.pronamespace = 'public'::regnamespace and p.prosecdef and p.prokind in ('f','p')
    and not exists (select 1 from unnest(coalesce(p.proconfig,'{}')) x where x like 'search_path=%' and x ~ 'pg_temp"?\s*$')),
  'AFTER: every SECURITY DEFINER function in public has pg_temp last in its search_path');
select pg_temp.ck(not exists (select 1 from pg_proc p where p.pronamespace = 'public'::regnamespace and p.prosecdef
    and exists (select 1 from unnest(coalesce(p.proconfig,'{}')) x where x like 'search_path=%' and x ~ '^search_path=("?pg_temp"?,)')),
  'AFTER: pg_temp is never FIRST in any definer search_path');
select pg_temp.ck((select count(*) from pg_proc where proname in ('_can_access_ssn','_can_impersonate','_can_manage_external_link','_can_read_audit_log','_current_functional_role','_is_bank_statement_leadership')
    and proconfig = array['search_path=public, pg_temp']) = 6, 'AFTER: the six INVOKER role helpers named in the migration got public, pg_temp');
-- rule results, one per path shape
select pg_temp.ck((select proconfig from pg_proc where proname = 'zz_sp_none') = array['search_path=public, pg_temp'] and not prosecdef is false, 'RULE: no path -> public, pg_temp') from pg_proc where proname = 'zz_sp_none';
select pg_temp.ck((select proconfig from pg_proc where proname = 'zz_sp_none_ext') = array['search_path=public, extensions, pg_temp'], 'RULE: no path + unqualified extensions call -> public, extensions, pg_temp');
select pg_temp.ck((select proconfig from pg_proc where proname = 'zz_sp_public') = array['search_path=public, pg_temp'], 'RULE: public -> public, pg_temp');
select pg_temp.ck((select proconfig from pg_proc where proname = 'zz_sp_public_ext') = array['search_path=public, extensions, pg_temp'], 'RULE: public, extensions -> public, extensions, pg_temp');
select pg_temp.ck((select proconfig from pg_proc where proname = 'zz_sp_pgcat') = array['search_path=pg_catalog, public, pg_temp'], 'RULE: pg_catalog, public -> pg_catalog, public, pg_temp');
select pg_temp.ck((select proconfig from pg_proc where proname = 'zz_sp_empty') = array['search_path=pg_catalog, pg_temp'], 'RULE: empty string -> pg_catalog, pg_temp');
select pg_temp.ck((select proconfig from pg_proc where proname = 'zz_sp_temp_first') = array['search_path=public, pg_temp'], 'RULE: pg_temp FIRST -> moved last (public, pg_temp)');
select pg_temp.ck((select proconfig from pg_proc where proname = 'zz_sp_ok') = (select proconfig from zz_before where proname = 'zz_sp_ok'), 'RULE: already public, pg_temp -> untouched');
select pg_temp.ck((select proconfig from pg_proc where proname = 'support_can_access_internal_notes') = array['search_path=pg_catalog, pg_temp'], 'RULE (live name): support_can_access_internal_notes() empty -> pg_catalog, pg_temp');
select pg_temp.ck((select proconfig from pg_proc where proname = 'task_close_pcp_chase_siblings') = array['search_path=pg_catalog, public, pg_temp'], 'RULE (live name): task_close_pcp_chase_siblings() pg_catalog, public -> pg_catalog, public, pg_temp');
select pg_temp.ck((select proconfig is null from pg_proc where proname = 'zz_sp_invoker_free'), 'RULE: an INVOKER function that is not named is untouched');
select pg_temp.ck((select proconfig is null from pg_proc where proname = 'zz_sp_other'), 'RULE: a function in another schema is untouched');
-- the synthetic functions still return what they returned
select pg_temp.ck(not exists (select 1 from zz_vals_before v where v.v <> pg_temp.cell(7, 'authenticated', 'public.' || v.f || '()', false)),
  'AFTER: every synthetic function returns the same value as before (incl. the two that call an `extensions` function unqualified)');
select pg_temp.ck(pg_temp.cell(7, 'authenticated', 'public.zz_sp_none_ext()') = 'ext:x' and pg_temp.cell(7, 'authenticated', 'public.zz_sp_public_ext()') = 'ext:y',
  'AFTER: extension-schema calls still resolve (ext:x, ext:y)');
select pg_temp.ck(pg_temp.cell(7, 'authenticated', 'public.zz_sp_none()', true) <> '1'
  and pg_temp.cell(7, 'authenticated', 'public.zz_sp_public()', true) <> '1' and pg_temp.cell(7, 'authenticated', 'public.zz_sp_pgcat()', true) <> '1',
  'AFTER: the shadowed synthetic functions are no longer shadowed by the attacker''s temp tables');

-- 3. the same matrix AFTER ---------------------------------------------------------------------------------------------------
select pg_temp.fill('after', false);
select pg_temp.fill('after', true);
select pg_temp.ck(pg_temp.cell(12, 'authenticated', 'public.can_run_payout()', true) = 'false',
  'AFTER: the home_director with the temp tables still gets can_run_payout() = false');
select pg_temp.ck(pg_temp.cell(12, 'authenticated', '(select count(*) from public.facility_lease_payment)', true) = '0', 'AFTER: and reads 0 lease payment rows');
select pg_temp.ck(pg_temp.cell(7, 'authenticated', 'public._can_access_ssn()', true) = 'false' and pg_temp.cell(7, 'authenticated', '(select count(*) from public.ssn_probe)', true) = '0',
  'AFTER: the caregiver cannot spoof _can_access_ssn() or read the ssn_probe table');
do $$ declare r record; begin for r in select a.seat, a.gate, a.val av, b.val bv from mx a join mx b on b.phase=a.phase and b.seat=a.seat and b.gate=a.gate and b.attack where a.phase='after' and not a.attack and a.val<>b.val order by 1,2 loop raise notice 'DIFF seat % gate % honest=% attack=%', r.seat, r.gate, r.av, r.bv; end loop; end $$;
select pg_temp.ck((select count(*) from mx a join mx b on b.phase = a.phase and b.seat = a.seat and b.gate = a.gate and b.attack where a.phase = 'after' and not a.attack and a.val <> b.val) = 0,
  'AFTER: for EVERY login x gate (16 x 19 = 304 cells) the attack changes nothing');
select pg_temp.ck((select count(*) from mx a join mx b on a.seat = b.seat and a.gate = b.gate and a.phase = 'before' and b.phase = 'after' and not a.attack and not b.attack and a.val <> b.val) = 0,
  'ROLE MATRIX: no real login gains or loses anything: 304 cells identical before and after (no attack)');
select pg_temp.ck((select count(*) from mx a join mx b on a.seat = b.seat and a.gate = b.gate and a.phase = 'before' and b.phase = 'after' and not a.attack and not b.attack) = 304,
  'ROLE MATRIX: 304 cells compared');
select pg_temp.ck((select count(*) from mx a join mx b on a.seat = b.seat and a.gate = b.gate and a.phase = 'after' and b.phase = 'before' and a.attack and not b.attack and a.val <> b.val) = 0,
  'ATTACK AFTER = honest BEFORE: with the temp tables created, every login gets exactly the answer it got honestly before the migration');
-- named expectations, so a matrix that is wrong in both phases cannot pass
select pg_temp.ck((select string_agg(val, ',' order by seat) from mx where phase = 'after' and not attack and gate = 1 and seat between 1 and 15) =
  'true,true,true,false,false,false,false,true,true,false,true,false,false,false,false',
  'EXPECTED can_run_payout() by seat 1..15: the three payout seats, the additional_roles seat 8, and (as live) the inactive 9 / null-active 11 office_managers, since can_run_payout alone ignores is_active; nobody else');
select pg_temp.ck((select val from mx where phase = 'after' and not attack and gate = 1 and seat = 1) = 'true'
  and (select val from mx where phase = 'after' and not attack and gate = 1 and seat = 12) = 'false'
  and (select val from mx where phase = 'after' and not attack and gate = 2 and seat = 9) = 'false'
  and (select val from mx where phase = 'after' and not attack and gate = 15 and seat = 2) = '3'
  and (select val from mx where phase = 'after' and not attack and gate = 15 and seat = 12) = '0',
  'EXPECTED: app_manager passes can_run_payout, home_director does not, inactive office_manager fails the payment gate, exec director reads 3 rows, home_director 0');
select pg_temp.ck((select val from mx where phase = 'after' and not attack and gate = 8 and seat = 12) = 'true' and (select val from mx where phase = 'after' and not attack and gate = 8 and seat = 6) = 'false',
  'EXPECTED: the real live behaviour of _can_access_ssn is kept (home_director true, placement_agent false)');

-- 4. idempotent ------------------------------------------------------------------------------------------------------------
create temp table cfg_after as select pg_temp.cfg_fp(true) as c;
\i :mig
select pg_temp.ck(pg_temp.cfg_fp(true) = (select c from cfg_after), 'idempotent: applying the migration twice leaves every search_path byte-identical');
select pg_temp.ck(pg_temp.body_fp() = (select body from fp), 'idempotent: bodies still unchanged');

-- 5. rollback --------------------------------------------------------------------------------------------------------------
\i :rb
select pg_temp.ck(pg_temp.cfg_fp(false) = (select cfg_real from fp), 'ROLLBACK: every function named in the inventory has exactly its original search_path (none / public / empty / pg_catalog, public ...)');
select pg_temp.ck(pg_temp.body_fp() = (select body from fp), 'ROLLBACK: bodies still unchanged');
select pg_temp.ck((select proconfig = array['search_path=""'] from pg_proc where proname = 'support_can_access_internal_notes') and (select proconfig = array['search_path=pg_catalog, public'] from pg_proc where proname = 'task_close_pcp_chase_siblings'),
  'ROLLBACK: the empty-string path and the pg_catalog, public path are restored exactly');
select pg_temp.ck((select proconfig is null from pg_proc where proname = '_can_access_ssn') and (select proconfig is null from pg_proc where proname = '_has_functional_role'),
  'ROLLBACK: _has_functional_role() and _can_access_ssn() have no search_path again, as before');
select pg_temp.ck(pg_temp.cell(12, 'authenticated', 'public.can_run_payout()', true) = 'true', 'ROLLBACK: the hole is back (the proof detects it, so the "after" checks are not vacuous)');
\i :rb
select pg_temp.ck(pg_temp.cfg_fp(false) = (select cfg_real from fp), 'idempotent: running the rollback twice changes nothing more');

-- 6. re-apply after rollback -------------------------------------------------------------------------------------------------
\i :mig
select pg_temp.ck((select count(*) from pg_proc where proname in ('can_run_payout','_has_functional_role') and proconfig::text ~ 'pg_temp"?}$') = 2,
  'RE-APPLY: after rollback the migration closes the hole again');
select pg_temp.ck(pg_temp.cell(12, 'authenticated', 'public.can_run_payout()', true) = 'false', 'RE-APPLY: the attack fails again');
select pg_temp.ck(pg_temp.cfg_fp(true) = (select c from cfg_after), 'RE-APPLY: state is byte-identical to the first apply');

-- print the matrix (honest, after) for the log
select pg_temp.fill('final', false);
do $$ declare r record; begin
  for r in select seat, string_agg(val, ' ' order by gate) v from mx where phase = 'final' group by seat order by seat loop
    raise notice 'MATRIX seat % | %', lpad(r.seat::text, 2), r.v;
  end loop;
end $$;
select 'PROOF COMPLETE' as result;
rollback;
