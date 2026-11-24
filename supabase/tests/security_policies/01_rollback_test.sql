-- ─────────────────────────────────────────────────────────────────────────────
-- Proof for 20261124004900_security_policies.sql. ALWAYS ROLLED BACK.
--
-- HOW TO RUN ON LIVE: paste the migration file's full text, then THIS file, into
-- ONE Supabase MCP execute_sql call (one implicit transaction). The final DO
-- block ends in RAISE EXCEPTION, so the migration, the fixture policy and every
-- history row are rolled back and the report comes back as the error text.
-- Afterwards confirm nothing persisted:
--   select to_regclass('public.security_policy');                       -- null
--   select count(*) from pg_proc where proname like 'security\_policy%'; -- 0
--
-- Seats (read from live 2026-11-24):
--   Nina Johnson       7c46209b-2489-4f63-a2eb-8dacb8e0f1a0  executive_director
--   csrreps (exec)     d3010beb-6d93-410c-a540-d596848d8e50  executive_director
--   Troy Johnson       41e48971-5109-4b7f-b81c-02177f6cf06a  app_manager (maps to Nina)
--   Una (home dir)     56e8c703-491b-4d22-98b5-cb982d92dd1a  home_director
--   Team Lead          89ee67c1-c54a-499b-856b-17b54e37dea9  compliance_manager
--   Accounting         115f6bc1-ba33-400d-9dc2-c4a0e1c842e0  accounting_manager
--   Caregiver          0591e9bb-18d4-41e9-857d-5457b8c0260f  caregiver
--   Office manager     4e2c7f9b-da59-41a4-80e8-711fcaf3c0de  office_manager
--   IT                 5a778935-69e0-4545-b5bb-112dea730ab9  it_department
--   Res. services      2d118e7e-a3c5-43d1-930e-699a13c570e0  resident_services_coordinator
--   Placement          cef8117f-9b42-4dd4-80c3-cfc6fe3efa4b  placement_agent
-- ─────────────────────────────────────────────────────────────────────────────

create temp table zz_r(seq serial, test text, expected text, actual text) on commit drop;
grant all on zz_r to authenticated, anon;
grant usage on sequence zz_r_seq_seq to authenticated, anon;

-- Run one statement AS a seat (or anon): record the sqlstate or the value.
-- The inner BEGIN/EXCEPTION is a subtransaction, so a refusal does not abort the run.
create function pg_temp.t(p_test text, p_expect text, p_role text, p_uid text, p_sql text) returns void language plpgsql as $f$
declare v text; r text;
begin
  perform set_config('request.jwt.claims',
    case when p_uid is null then '' else json_build_object('sub', p_uid, 'role', p_role)::text end, true);
  execute 'set local role ' || p_role;
  begin
    execute p_sql into v;
    r := 'OK ' || coalesce(left(v, 140), '');
  exception when others then
    r := sqlstate || ' ' || left(sqlerrm, 80);
  end;
  execute 'reset role';
  perform set_config('request.jwt.claims', '', true);   -- the next owner-level step is NOT signed in
  insert into zz_r(test, expected, actual) values (p_test, p_expect, r);
end $f$;

-- Same, as the table owner (postgres / service level): for integrity checks.
create function pg_temp.o(p_test text, p_expect text, p_sql text) returns void language plpgsql as $f$
declare v text; r text;
begin
  begin
    execute p_sql into v;
    r := 'OK ' || coalesce(left(v, 140), '');
  exception when others then
    r := sqlstate || ' ' || left(sqlerrm, 80);
  end;
  insert into zz_r(test, expected, actual) values (p_test, p_expect, r);
end $f$;

-- ── fixture: one policy, loaded the way the owner will (as owner, no login) ─
insert into public.security_policy (id, slug, title, body, effective_date, owner_name)
values ('11111111-1111-1111-1111-111111111111', 'zz-test-policy', 'ZZ Test Policy',
        E'1. First line\n2. Second line', date '2026-11-01', 'Test Owner');

-- ── structure ───────────────────────────────────────────────────────────────
insert into zz_r(test, expected, actual)
select 'S01 ' || t || ': rls on / policies / anon+PUBLIC grants / write grants to authenticated',
       'rls=true policies=1 anon=0 write=0',
       'rls=' || c.relrowsecurity::text
       || ' policies=' || (select count(*) from pg_policies p where p.schemaname = 'public' and p.tablename = t)::text
       || ' anon=' || (select count(*) from information_schema.role_table_grants g
                        where g.table_schema = 'public' and g.table_name = t and g.grantee in ('anon', 'PUBLIC'))::text
       || ' write=' || (select count(*) from information_schema.role_table_grants g
                         where g.table_schema = 'public' and g.table_name = t and g.grantee = 'authenticated'
                           and g.privilege_type <> 'SELECT')::text
from (values ('security_policy'), ('security_policy_version')) x(t)
join pg_class c on c.relname = x.t
join pg_namespace n on n.oid = c.relnamespace and n.nspname = 'public';

insert into zz_r(test, expected, actual)
select 'S02 ' || p.proname || ': no EXECUTE for anon / PUBLIC', 'false',
       (has_function_privilege('anon', p.oid, 'execute')
        or has_function_privilege('public', p.oid, 'execute'))::text
from pg_proc p where p.pronamespace = 'public'::regnamespace
  and p.proname in ('is_security_policy_exec', 'security_policy_save');

-- ── READ: one line per seat ─────────────────────────────────────────────────
select pg_temp.t('R01 Executive Director (Nina) reads', '1', 'authenticated', '7c46209b-2489-4f63-a2eb-8dacb8e0f1a0', 'select count(*)::text from public.security_policy');
select pg_temp.t('R02 Executive Director (2nd login) reads', '1', 'authenticated', 'd3010beb-6d93-410c-a540-d596848d8e50', 'select count(*)::text from public.security_policy');
select pg_temp.t('R03 Troy (app_manager) reads', '1', 'authenticated', '41e48971-5109-4b7f-b81c-02177f6cf06a', 'select count(*)::text from public.security_policy');
select pg_temp.t('R04 Home Director reads', '0', 'authenticated', '56e8c703-491b-4d22-98b5-cb982d92dd1a', 'select count(*)::text from public.security_policy');
select pg_temp.t('R05 Team Lead reads', '0', 'authenticated', '89ee67c1-c54a-499b-856b-17b54e37dea9', 'select count(*)::text from public.security_policy');
select pg_temp.t('R06 Accounting reads', '0', 'authenticated', '115f6bc1-ba33-400d-9dc2-c4a0e1c842e0', 'select count(*)::text from public.security_policy');
select pg_temp.t('R07 Caregiver reads', '0', 'authenticated', '0591e9bb-18d4-41e9-857d-5457b8c0260f', 'select count(*)::text from public.security_policy');
select pg_temp.t('R08 Office Manager reads', '0', 'authenticated', '4e2c7f9b-da59-41a4-80e8-711fcaf3c0de', 'select count(*)::text from public.security_policy');
select pg_temp.t('R09 IT department reads', '0', 'authenticated', '5a778935-69e0-4545-b5bb-112dea730ab9', 'select count(*)::text from public.security_policy');
select pg_temp.t('R10 Resident services reads', '0', 'authenticated', '2d118e7e-a3c5-43d1-930e-699a13c570e0', 'select count(*)::text from public.security_policy');
select pg_temp.t('R11 Placement agent reads', '0', 'authenticated', 'cef8117f-9b42-4dd4-80c3-cfc6fe3efa4b', 'select count(*)::text from public.security_policy');
select pg_temp.t('R12 Signed in, no seat at all (random id) reads', '0', 'authenticated', gen_random_uuid()::text, 'select count(*)::text from public.security_policy');
select pg_temp.t('R13 No login (anon) reads', '42501', 'anon', null, 'select count(*)::text from public.security_policy');
select pg_temp.t('R14 No login (anon) reads history', '42501', 'anon', null, 'select count(*)::text from public.security_policy_version');
select pg_temp.t('R15 Home Director reads history', '0', 'authenticated', '56e8c703-491b-4d22-98b5-cb982d92dd1a', 'select count(*)::text from public.security_policy_version');

-- ── WRITE directly to the tables: refused for EVERY seat, executives included ─
-- (the only write path is the save function, tested below)
select pg_temp.t('W-' || s.n || ' direct INSERT', '42501', s.r, s.u,
  $q$insert into public.security_policy (slug,title,body) values ('zz-direct','x','y')$q$)
from (values
  ('Executive Director','authenticated','7c46209b-2489-4f63-a2eb-8dacb8e0f1a0'),
  ('Troy','authenticated','41e48971-5109-4b7f-b81c-02177f6cf06a'),
  ('Home Director','authenticated','56e8c703-491b-4d22-98b5-cb982d92dd1a'),
  ('Team Lead','authenticated','89ee67c1-c54a-499b-856b-17b54e37dea9'),
  ('Accounting','authenticated','115f6bc1-ba33-400d-9dc2-c4a0e1c842e0'),
  ('Caregiver','authenticated','0591e9bb-18d4-41e9-857d-5457b8c0260f'),
  ('anon','anon',null)) s(n, r, u);
select pg_temp.t('W-' || s.n || ' direct UPDATE', '42501', s.r, s.u,
  $q$update public.security_policy set body = 'hacked' where slug = 'zz-test-policy'$q$)
from (values
  ('Executive Director','authenticated','7c46209b-2489-4f63-a2eb-8dacb8e0f1a0'),
  ('Troy','authenticated','41e48971-5109-4b7f-b81c-02177f6cf06a'),
  ('Home Director','authenticated','56e8c703-491b-4d22-98b5-cb982d92dd1a'),
  ('Team Lead','authenticated','89ee67c1-c54a-499b-856b-17b54e37dea9'),
  ('Accounting','authenticated','115f6bc1-ba33-400d-9dc2-c4a0e1c842e0'),
  ('Caregiver','authenticated','0591e9bb-18d4-41e9-857d-5457b8c0260f'),
  ('anon','anon',null)) s(n, r, u);
select pg_temp.t('W-' || s.n || ' direct DELETE', '42501', s.r, s.u,
  $q$delete from public.security_policy where slug = 'zz-test-policy'$q$)
from (values
  ('Executive Director','authenticated','7c46209b-2489-4f63-a2eb-8dacb8e0f1a0'),
  ('Troy','authenticated','41e48971-5109-4b7f-b81c-02177f6cf06a'),
  ('Home Director','authenticated','56e8c703-491b-4d22-98b5-cb982d92dd1a'),
  ('anon','anon',null)) s(n, r, u);
select pg_temp.t('W-' || s.n || ' direct INSERT into history', '42501', s.r, s.u,
  $q$insert into public.security_policy_version (policy_id,version,title,body) values ('11111111-1111-1111-1111-111111111111',99,'x','y')$q$)
from (values
  ('Executive Director','authenticated','7c46209b-2489-4f63-a2eb-8dacb8e0f1a0'),
  ('Troy','authenticated','41e48971-5109-4b7f-b81c-02177f6cf06a'),
  ('Home Director','authenticated','56e8c703-491b-4d22-98b5-cb982d92dd1a'),
  ('anon','anon',null)) s(n, r, u);

-- ── WRITE through the save function ─────────────────────────────────────────
-- Refused (42501) for everyone who is not an executive seat, and for anon.
select pg_temp.t('F-' || s.n || ' save function', '42501', s.r, s.u,
  $q$select (public.security_policy_save('11111111-1111-1111-1111-111111111111','x','y',null,'n',1)).version::text$q$)
from (values
  ('Home Director','authenticated','56e8c703-491b-4d22-98b5-cb982d92dd1a'),
  ('Team Lead','authenticated','89ee67c1-c54a-499b-856b-17b54e37dea9'),
  ('Accounting','authenticated','115f6bc1-ba33-400d-9dc2-c4a0e1c842e0'),
  ('Caregiver','authenticated','0591e9bb-18d4-41e9-857d-5457b8c0260f'),
  ('Office Manager','authenticated','4e2c7f9b-da59-41a4-80e8-711fcaf3c0de'),
  ('IT','authenticated','5a778935-69e0-4545-b5bb-112dea730ab9'),
  ('Resident services','authenticated','2d118e7e-a3c5-43d1-930e-699a13c570e0'),
  ('Placement','authenticated','cef8117f-9b42-4dd4-80c3-cfc6fe3efa4b'),
  ('no seat','authenticated', gen_random_uuid()::text),
  ('anon','anon',null)) s(n, r, u);

-- Nothing changed so far: still version 1, no history.
insert into zz_r(test, expected, actual)
select 'F90 refused saves changed nothing', 'v1 history=0',
       'v' || p.version || ' history=' || (select count(*) from public.security_policy_version)::text
from public.security_policy p where p.slug = 'zz-test-policy';

-- Executive saves. Required fields and the stale-version check first.
select pg_temp.t('E01 Executive: blank "what changed" refused', '22023', 'authenticated', '7c46209b-2489-4f63-a2eb-8dacb8e0f1a0',
  $q$select (public.security_policy_save('11111111-1111-1111-1111-111111111111','T','B',null,'   ',1)).version::text$q$);
select pg_temp.t('E02 Executive: blank title refused', '22023', 'authenticated', '7c46209b-2489-4f63-a2eb-8dacb8e0f1a0',
  $q$select (public.security_policy_save('11111111-1111-1111-1111-111111111111','  ','B',null,'why',1)).version::text$q$);
select pg_temp.t('E03 Executive: blank text refused', '22023', 'authenticated', '7c46209b-2489-4f63-a2eb-8dacb8e0f1a0',
  $q$select (public.security_policy_save('11111111-1111-1111-1111-111111111111','T','',null,'why',1)).version::text$q$);
select pg_temp.t('E04 Executive: stale version refused', '40001', 'authenticated', '7c46209b-2489-4f63-a2eb-8dacb8e0f1a0',
  $q$select (public.security_policy_save('11111111-1111-1111-1111-111111111111','T','B',null,'why',7)).version::text$q$);
select pg_temp.t('E05 Executive: unknown policy refused', 'P0002', 'authenticated', '7c46209b-2489-4f63-a2eb-8dacb8e0f1a0',
  $q$select (public.security_policy_save(gen_random_uuid(),'T','B',null,'why',1)).version::text$q$);

-- Real saves: Nina (v1 -> v2), then Troy (v2 -> v3).
select pg_temp.t('E10 Executive Director (Nina) saves v1 -> v2', 'OK 2', 'authenticated', '7c46209b-2489-4f63-a2eb-8dacb8e0f1a0',
  $q$select (public.security_policy_save('11111111-1111-1111-1111-111111111111','ZZ Test Policy v2',E'1. First line (edited)\n2. Second line',date '2026-12-01','Tightened line 1',1)).version::text$q$);
select pg_temp.t('E11 Troy saves v2 -> v3', 'OK 3', 'authenticated', '41e48971-5109-4b7f-b81c-02177f6cf06a',
  $q$select (public.security_policy_save('11111111-1111-1111-1111-111111111111','ZZ Test Policy v3',E'1. First line (edited)\n2. Second line\n3. Third',date '2026-12-15','Added line 3',2)).version::text$q$);

insert into zz_r(test, expected, actual)
select 'E20 current row: version / title / note', 'v3 | ZZ Test Policy v3 | Added line 3',
       'v' || version || ' | ' || title || ' | ' || change_note
from public.security_policy where slug = 'zz-test-policy';

insert into zz_r(test, expected, actual)
select 'E21 history kept both older versions (v1, v2)', '1,2 history=2',
       string_agg(version::text, ',' order by version) || ' history=' || count(*)::text
from public.security_policy_version where policy_id = '11111111-1111-1111-1111-111111111111';

insert into zz_r(test, expected, actual)
select 'E22 v1 text kept byte for byte', 'true',
       (title = 'ZZ Test Policy' and body = E'1. First line\n2. Second line' and effective_date = date '2026-11-01' and change_note is null)::text
from public.security_policy_version where policy_id = '11111111-1111-1111-1111-111111111111' and version = 1;

insert into zz_r(test, expected, actual)
select 'E23 v2 kept with the note that made it', 'Tightened line 1',
       change_note
from public.security_policy_version where policy_id = '11111111-1111-1111-1111-111111111111' and version = 2;

-- Attribution: Troy's save is stamped as the Executive Director seat (Nina), never Troy.
insert into zz_r(test, expected, actual)
select 'E30 Troy-saved v3: updated_by is Nina, not Troy', '7c46209b-2489-4f63-a2eb-8dacb8e0f1a0',
       updated_by::text from public.security_policy where slug = 'zz-test-policy';
insert into zz_r(test, expected, actual)
select 'E31 Nina-saved v2 archived row: saved_by is the loader (owner = none)', 'null',
       coalesce(saved_by::text, 'null')
from public.security_policy_version where policy_id = '11111111-1111-1111-1111-111111111111' and version = 1;
insert into zz_r(test, expected, actual)
select 'E32 v2 archived row: saved_by is Nina', '7c46209b-2489-4f63-a2eb-8dacb8e0f1a0',
       saved_by::text
from public.security_policy_version where policy_id = '11111111-1111-1111-1111-111111111111' and version = 2;

-- After the saves, an executive can read the history; a Home Director still cannot.
select pg_temp.t('E40 Executive reads history rows', '2', 'authenticated', '7c46209b-2489-4f63-a2eb-8dacb8e0f1a0', 'select count(*)::text from public.security_policy_version');
select pg_temp.t('E41 Home Director reads history rows', '0', 'authenticated', '56e8c703-491b-4d22-98b5-cb982d92dd1a', 'select count(*)::text from public.security_policy_version');

-- ── integrity, as the owner (nobody can lose a version, even with full rights) ─
select pg_temp.o('I01 history UPDATE refused', '42501', $q$update public.security_policy_version set body = 'x' where version = 1$q$);
select pg_temp.o('I02 history DELETE refused', '42501', $q$delete from public.security_policy_version where version = 1$q$);
select pg_temp.o('I03 edited policy cannot be deleted (history exists)', '23503', $q$delete from public.security_policy where slug = 'zz-test-policy'$q$);
select pg_temp.o('I04 direct text change without save function refused', '42501', $q$update public.security_policy set body = 'x' where slug = 'zz-test-policy'$q$);
create temp table zz_before on commit drop as select updated_at, updated_by from public.security_policy where slug = 'zz-test-policy';
select pg_temp.o('I05 owner may still fix the owner name', 'OK ', $q$update public.security_policy set owner_name = 'New Owner' where slug = 'zz-test-policy' returning ''$q$);
select pg_temp.o('I05b owner-name fix leaves updated_at / updated_by untouched', 'OK true',
  $q$select (p.updated_at = b.updated_at and p.updated_by = b.updated_by)::text from public.security_policy p, zz_before b where p.slug = 'zz-test-policy'$q$);
select pg_temp.o('I06 bad slug refused', '23514', $q$insert into public.security_policy (slug,title,body) values ('Bad Slug','t','b')$q$);
select pg_temp.o('I07 duplicate slug refused', '23505', $q$insert into public.security_policy (slug,title,body) values ('zz-test-policy','t','b')$q$);
select pg_temp.o('I08 never-edited policy loads with version 1, updated_by null', 'OK 1 null',
  $q$insert into public.security_policy (slug,title,body) values ('zz-second','t','b') returning version::text || ' ' || coalesce(updated_by::text,'null')$q$);

-- ── report ──────────────────────────────────────────────────────────────────
create function pg_temp.verdict(p_expected text, p_actual text) returns text language sql immutable as $f$
  select case
    -- a 5-character sqlstate: the error must carry exactly that code
    when p_expected ~ '^[0-9A-Z]{5}$' then case when left(p_actual, 5) = p_expected then 'PASS' else 'FAIL' end
    -- "any success"
    when p_expected = 'OK ' then case when p_actual like 'OK%' then 'PASS' else 'FAIL' end
    -- a plain value: a success is recorded as 'OK <value>', so compare the value
    else case when btrim(case when p_expected ~ '^OK' then coalesce(p_actual, '')
                              else regexp_replace(coalesce(p_actual, ''), '^OK ', '') end) = btrim(coalesce(p_expected, ''))
              then 'PASS' else 'FAIL' end
  end;
$f$;

do $$
declare v text; v_pass int; v_fail int;
begin
  select count(*) filter (where pg_temp.verdict(expected, actual) = 'PASS'),
         count(*) filter (where pg_temp.verdict(expected, actual) = 'FAIL')
    into v_pass, v_fail from zz_r;
  select string_agg(
           lpad(seq::text, 3, ' ') || ' ' || pg_temp.verdict(expected, actual) || ' '
           || rpad(left(test, 62), 62) || ' | ' || left(coalesce(actual, '(null)'), 60),
           E'\n' order by seq)
    into v from zz_r;
  raise exception E'\n===== SECURITY POLICIES PROOF (always rolled back) — % PASS, % FAIL =====\n%\n===== end of report =====',
    v_pass, v_fail, v;
end $$;
