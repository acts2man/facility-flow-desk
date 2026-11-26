-- ─────────────────────────────────────────────────────────────────────────────
-- Proof for 20261124032000_security_policies.sql. ALWAYS ROLLED BACK.
-- Includes a test of the owner's load statement (02_load_policy_template.sql) and of
-- the three identities recorded on every save (attributed-to, real login, view-as).
--
-- HOW TO RUN ON LIVE: paste the migration file's full text, then THIS file, into
-- ONE Supabase MCP execute_sql call (one implicit transaction). The final DO
-- block ends in RAISE EXCEPTION, so the migration, the fixture documents and
-- every history row are rolled back and the report comes back as the error text.
-- Afterwards confirm nothing persisted:
--   select to_regclass('public.security_policy'),
--          to_regclass('public.security_policy_technical_viewer');          -- null, null
--   select count(*) from pg_proc where proname like 'security\_policy%'
--                                    or proname = 'is_security_policy_exec'; -- 0
--
-- Seats (read from live 2026-11-24; first/last name from user_profile):
--   Troy Johnson   41e48971-5109-4b7f-b81c-02177f6cf06a  app_manager (maps to Nina)
--   Nina Johnson   7c46209b-2489-4f63-a2eb-8dacb8e0f1a0  executive_director
--   Mark Labella   d3010beb-6d93-410c-a540-d596848d8e50  executive_director
--   Javier Castro  1648296e-5654-48ce-b713-6ebe983aa84a  executive_director
--   Una (home dir) 56e8c703-491b-4d22-98b5-cb982d92dd1a  home_director
--   Team Lead      89ee67c1-c54a-499b-856b-17b54e37dea9  compliance_manager
--   Accounting     115f6bc1-ba33-400d-9dc2-c4a0e1c842e0  accounting_manager
--   Caregiver      0591e9bb-18d4-41e9-857d-5457b8c0260f  caregiver
--   Office manager 4e2c7f9b-da59-41a4-80e8-711fcaf3c0de  office_manager
--   IT             5a778935-69e0-4545-b5bb-112dea730ab9  it_department
-- ─────────────────────────────────────────────────────────────────────────────

create temp table zz_r(seq serial, test text, expected text, actual text) on commit drop;
grant all on zz_r to authenticated, anon;
grant usage on sequence zz_r_seq_seq to authenticated, anon;

create temp table zz_seat(ord int, label text, role text, uid text) on commit drop;
insert into zz_seat values
  (1,  'Troy',          'authenticated', '41e48971-5109-4b7f-b81c-02177f6cf06a'),
  (2,  'Nina',          'authenticated', '7c46209b-2489-4f63-a2eb-8dacb8e0f1a0'),
  (3,  'Mark',          'authenticated', 'd3010beb-6d93-410c-a540-d596848d8e50'),
  (4,  'Javier',        'authenticated', '1648296e-5654-48ce-b713-6ebe983aa84a'),
  (5,  'HomeDirector',  'authenticated', '56e8c703-491b-4d22-98b5-cb982d92dd1a'),
  (6,  'TeamLead',      'authenticated', '89ee67c1-c54a-499b-856b-17b54e37dea9'),
  (7,  'Accounting',    'authenticated', '115f6bc1-ba33-400d-9dc2-c4a0e1c842e0'),
  (8,  'Caregiver',     'authenticated', '0591e9bb-18d4-41e9-857d-5457b8c0260f'),
  (9,  'OfficeManager', 'authenticated', '4e2c7f9b-da59-41a4-80e8-711fcaf3c0de'),
  (10, 'IT',            'authenticated', '5a778935-69e0-4545-b5bb-112dea730ab9'),
  (11, 'NoSeat',        'authenticated', gen_random_uuid()::text),
  (12, 'NoLogin',       'anon',          null);

-- Run one statement AS a seat (or anon): record the sqlstate or the value.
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

-- One stage of the grid: every seat counts the documents and the archived
-- versions it can read. p_exp = {"Troy":[docs,versions], ..., "others":[0,0]}.
create function pg_temp.grid(p_stage text, p_exp jsonb) returns void language plpgsql as $f$
declare s record; e text;
begin
  for s in select * from zz_seat order by ord loop
    e := coalesce(p_exp -> s.label ->> 0, p_exp -> 'others' ->> 0);
    perform pg_temp.t(p_stage || ' ' || s.label || ' documents', case when s.role = 'anon' then '42501' else e end,
                      s.role, s.uid, 'select count(*)::text from public.security_policy');
    e := coalesce(p_exp -> s.label ->> 1, p_exp -> 'others' ->> 1);
    perform pg_temp.t(p_stage || ' ' || s.label || ' versions', case when s.role = 'anon' then '42501' else e end,
                      s.role, s.uid, 'select count(*)::text from public.security_policy_version');
  end loop;
end $f$;

-- The menu / screen question, per seat. p_exp = {"Troy":"<jsonb text>", "others":"<jsonb text>"}.
create function pg_temp.access_grid(p_stage text, p_exp jsonb) returns void language plpgsql as $f$
declare s record; e text;
begin
  for s in select * from zz_seat order by ord loop
    e := coalesce(p_exp ->> s.label, p_exp ->> 'others');
    perform pg_temp.t(p_stage || ' ' || s.label || ' my_access', case when s.role = 'anon' then '42501' else e end,
                      s.role, s.uid, 'select public.security_policy_my_access()::text');
  end loop;
end $f$;

-- ── fixture: three documents, loaded the way the owner will (as owner, no login)
--   A = executives, B = technical, C = loaded with NO visibility (must default to technical)
insert into public.security_policy (id, slug, title, body, effective_date, owner_name, visibility)
values ('11111111-1111-1111-1111-111111111111', 'zz-generic', 'ZZ Generic Policy',
        E'1. First line\n2. Second line', date '2026-11-01', 'Test Owner', 'executives'),
       ('22222222-2222-2222-2222-222222222222', 'zz-technical', 'ZZ Technical Policy',
        E'1. GitHub access\n2. Supabase access', date '2026-11-01', 'Test Owner', 'technical');
insert into public.security_policy (id, slug, title, body)
values ('33333333-3333-3333-3333-333333333333', 'zz-no-visibility', 'ZZ Loaded Without Visibility', 'text');

-- ── structure ───────────────────────────────────────────────────────────────
insert into zz_r(test, expected, actual)
select 'S01 ' || t || ': rls on / policies / anon+PUBLIC grants / write grants to authenticated', e,
       'rls=' || c.relrowsecurity::text
       || ' policies=' || (select count(*) from pg_policies p where p.schemaname = 'public' and p.tablename = t)::text
       || ' anon=' || (select count(*) from information_schema.role_table_grants g
                        where g.table_schema = 'public' and g.table_name = t and g.grantee in ('anon', 'PUBLIC'))::text
       || ' authenticated=' || (select count(*) from information_schema.role_table_grants g
                         where g.table_schema = 'public' and g.table_name = t and g.grantee = 'authenticated')::text
from (values ('security_policy', 'rls=true policies=1 anon=0 authenticated=1'),
             ('security_policy_version', 'rls=true policies=1 anon=0 authenticated=1'),
             ('security_policy_technical_viewer', 'rls=true policies=0 anon=0 authenticated=0')) x(t, e)
join pg_class c on c.relname = x.t
join pg_namespace n on n.oid = c.relnamespace and n.nspname = 'public';

insert into zz_r(test, expected, actual)
select 'S02 authenticated holds only SELECT on ' || t, 'SELECT', coalesce(string_agg(g.privilege_type, ',' order by g.privilege_type), 'none')
from (values ('security_policy'), ('security_policy_version')) x(t)
left join information_schema.role_table_grants g
  on g.table_schema = 'public' and g.table_name = x.t and g.grantee = 'authenticated'
group by t;

insert into zz_r(test, expected, actual)
select 'S03 ' || p.proname || ': no EXECUTE for anon / PUBLIC', 'false',
       (has_function_privilege('anon', p.oid, 'execute') or has_function_privilege('public', p.oid, 'execute'))::text
from pg_proc p where p.pronamespace = 'public'::regnamespace
  and p.proname in ('is_security_policy_exec', 'is_security_policy_technical', 'security_policy_is_exec_visible',
                    'security_policy_save', 'security_policy_my_access');

-- The technical allow-list is exactly the two logins.
insert into zz_r(test, expected, actual)
select 'S04 technical allow-list is exactly Troy and Nina', '41e48971-5109-4b7f-b81c-02177f6cf06a,7c46209b-2489-4f63-a2eb-8dacb8e0f1a0',
       string_agg(user_id::text, ',' order by user_id::text) from public.security_policy_technical_viewer;

insert into zz_r(test, expected, actual)
select 'S05 hand-loaded row with no visibility defaults to technical', 'technical', visibility
from public.security_policy where slug = 'zz-no-visibility';

-- The allow-list table itself is unreadable to every client role, Troy included.
select pg_temp.t('S06 ' || s.label || ' reads the allow-list table', '42501', s.role, s.uid,
  'select count(*)::text from public.security_policy_technical_viewer')
from zz_seat s where s.label in ('Troy', 'Nina', 'Mark', 'NoLogin');

-- ── GRID 0: before anything is saved ────────────────────────────────────────
-- Troy/Nina: A + B + C = 3. Mark/Javier: A only = 1. Everyone else 0. No versions yet.
select pg_temp.grid('G0', '{"Troy":[3,0],"Nina":[3,0],"Mark":[1,0],"Javier":[1,0],"others":[0,0]}');

-- The technical document, asked for BY ID (the strongest attempt a direct caller can make).
select pg_temp.t('B0 ' || s.label || ' asks for the technical document by id',
  case when s.label in ('Troy', 'Nina') then '1' when s.role = 'anon' then '42501' else '0' end,
  s.role, s.uid,
  $q$select count(*)::text from public.security_policy where id = '22222222-2222-2222-2222-222222222222'$q$)
from zz_seat s;
select pg_temp.t('B0 ' || s.label || ' asks for the document that defaulted to technical by slug',
  case when s.label in ('Troy', 'Nina') then '1' when s.role = 'anon' then '42501' else '0' end,
  s.role, s.uid,
  $q$select count(*)::text from public.security_policy where slug = 'zz-no-visibility'$q$)
from zz_seat s;
select pg_temp.t('B0 ' || s.label || ' asks for the generic document by id',
  case when s.label in ('Troy', 'Nina', 'Mark', 'Javier') then '1' when s.role = 'anon' then '42501' else '0' end,
  s.role, s.uid,
  $q$select count(*)::text from public.security_policy where id = '11111111-1111-1111-1111-111111111111'$q$)
from zz_seat s;
-- "SELECT *" with a filter on the text itself, as a person probing for it would.
select pg_temp.t('B0 ' || s.label || ' searches the text for "Supabase"',
  case when s.label in ('Troy', 'Nina') then '1' when s.role = 'anon' then '42501' else '0' end,
  s.role, s.uid,
  $q$select count(*)::text from public.security_policy where body ilike '%supabase%'$q$)
from zz_seat s;

-- What the menu / screen are told.
select pg_temp.access_grid('M0',
  '{"Troy":"{\"editor\": true, \"visible\": 3, \"executive\": true}",
    "Nina":"{\"editor\": true, \"visible\": 3, \"executive\": true}",
    "Mark":"{\"editor\": false, \"visible\": 1, \"executive\": true}",
    "Javier":"{\"editor\": false, \"visible\": 1, \"executive\": true}",
    "others":"{\"editor\": false, \"visible\": 0, \"executive\": false}"}');

-- ── WRITES straight to the tables: refused for EVERY seat, editors included ──
select pg_temp.t('W ' || s.label || ' direct INSERT', '42501', s.role, s.uid,
  $q$insert into public.security_policy (slug,title,body) values ('zz-direct','x','y')$q$)
from zz_seat s;
select pg_temp.t('W ' || s.label || ' direct UPDATE', '42501', s.role, s.uid,
  $q$update public.security_policy set body = 'hacked', visibility = 'executives' where slug = 'zz-technical'$q$)
from zz_seat s;
select pg_temp.t('W ' || s.label || ' direct DELETE', '42501', s.role, s.uid,
  $q$delete from public.security_policy where slug = 'zz-technical'$q$)
from zz_seat s;
select pg_temp.t('W ' || s.label || ' direct INSERT into history', '42501', s.role, s.uid,
  $q$insert into public.security_policy_version (policy_id,version,title,body) values ('11111111-1111-1111-1111-111111111111',99,'x','y')$q$)
from zz_seat s;

-- ── THE SAVE FUNCTION: everyone but Troy and Nina is refused ────────────────
select pg_temp.t('F ' || s.label || ' saves the generic document', '42501', s.role, s.uid,
  $q$select (public.security_policy_save('11111111-1111-1111-1111-111111111111','x','y',null,'n',1,'executives')).version::text$q$)
from zz_seat s where s.label not in ('Troy', 'Nina');
select pg_temp.t('F ' || s.label || ' saves the technical document', '42501', s.role, s.uid,
  $q$select (public.security_policy_save('22222222-2222-2222-2222-222222222222','x','y',null,'n',1,'executives')).version::text$q$)
from zz_seat s where s.label not in ('Troy', 'Nina');

insert into zz_r(test, expected, actual)
select 'F90 refused saves changed nothing', 'A v1, B v1, C v1, history=0',
       'A v' || a.version || ', B v' || b.version || ', C v' || c.version || ', history='
       || (select count(*) from public.security_policy_version)::text
from public.security_policy a, public.security_policy b, public.security_policy c
where a.slug = 'zz-generic' and b.slug = 'zz-technical' and c.slug = 'zz-no-visibility';

-- ── editors: input rules ────────────────────────────────────────────────────
select pg_temp.t('E01 editor: blank "what changed" refused', '22023', 'authenticated', '7c46209b-2489-4f63-a2eb-8dacb8e0f1a0',
  $q$select (public.security_policy_save('11111111-1111-1111-1111-111111111111','T','B',null,'   ',1,'executives')).version::text$q$);
select pg_temp.t('E02 editor: blank title refused', '22023', 'authenticated', '7c46209b-2489-4f63-a2eb-8dacb8e0f1a0',
  $q$select (public.security_policy_save('11111111-1111-1111-1111-111111111111','  ','B',null,'why',1,'executives')).version::text$q$);
select pg_temp.t('E03 editor: blank text refused', '22023', 'authenticated', '7c46209b-2489-4f63-a2eb-8dacb8e0f1a0',
  $q$select (public.security_policy_save('11111111-1111-1111-1111-111111111111','T','',null,'why',1,'executives')).version::text$q$);
select pg_temp.t('E04 editor: stale version refused', '40001', 'authenticated', '7c46209b-2489-4f63-a2eb-8dacb8e0f1a0',
  $q$select (public.security_policy_save('11111111-1111-1111-1111-111111111111','T','B',null,'why',7,'executives')).version::text$q$);
select pg_temp.t('E05 editor: unknown policy refused', 'P0002', 'authenticated', '7c46209b-2489-4f63-a2eb-8dacb8e0f1a0',
  $q$select (public.security_policy_save(gen_random_uuid(),'T','B',null,'why',1,'executives')).version::text$q$);
select pg_temp.t('E06 editor: missing visibility refused', '22023', 'authenticated', '7c46209b-2489-4f63-a2eb-8dacb8e0f1a0',
  $q$select (public.security_policy_save('11111111-1111-1111-1111-111111111111','T','B',null,'why',1,null)).version::text$q$);
select pg_temp.t('E07 editor: unknown visibility refused', '22023', 'authenticated', '41e48971-5109-4b7f-b81c-02177f6cf06a',
  $q$select (public.security_policy_save('11111111-1111-1111-1111-111111111111','T','B',null,'why',1,'everyone')).version::text$q$);

-- ── editors: real saves ─────────────────────────────────────────────────────
-- Nina: A v1 -> v2 (stays executives). Troy: B v1 -> v2 (stays technical).
select pg_temp.t('E10 Nina saves the generic document v1 -> v2', 'OK 2', 'authenticated', '7c46209b-2489-4f63-a2eb-8dacb8e0f1a0',
  $q$select (public.security_policy_save('11111111-1111-1111-1111-111111111111','ZZ Generic Policy v2',E'1. First line (edited)\n2. Second line',date '2026-12-01','Tightened line 1',1,'executives')).version::text$q$);
select pg_temp.t('E11 Troy saves the technical document v1 -> v2', 'OK 2', 'authenticated', '41e48971-5109-4b7f-b81c-02177f6cf06a',
  $q$select (public.security_policy_save('22222222-2222-2222-2222-222222222222','ZZ Technical Policy v2',E'1. GitHub access (edited)\n2. Supabase access',date '2026-12-01','Added GitHub detail',1,'technical')).version::text$q$);

insert into zz_r(test, expected, actual)
select 'E20 Nina-saved A: current row', 'v2 | ZZ Generic Policy v2 | Tightened line 1 | executives',
       'v' || version || ' | ' || title || ' | ' || change_note || ' | ' || visibility
from public.security_policy where slug = 'zz-generic';
insert into zz_r(test, expected, actual)
select 'E21 Troy-saved B: updated_by is Nina, not Troy', '7c46209b-2489-4f63-a2eb-8dacb8e0f1a0',
       updated_by::text from public.security_policy where slug = 'zz-technical';
insert into zz_r(test, expected, actual)
select 'E22 A v1 archived byte for byte, with its visibility', 'true',
       (title = 'ZZ Generic Policy' and body = E'1. First line\n2. Second line' and effective_date = date '2026-11-01'
        and change_note is null and visibility = 'executives' and saved_by is null)::text
from public.security_policy_version where policy_id = '11111111-1111-1111-1111-111111111111' and version = 1;
insert into zz_r(test, expected, actual)
select 'E23 B v1 archived as technical', 'technical', visibility
from public.security_policy_version where policy_id = '22222222-2222-2222-2222-222222222222' and version = 1;

-- ── GRID 1: after the two saves (versions: A v1 [executives], B v1 [technical]) ─
select pg_temp.grid('G1', '{"Troy":[3,2],"Nina":[3,2],"Mark":[1,1],"Javier":[1,1],"others":[0,0]}');

-- ── FLIP 1: Troy opens B up to executives (B v2 -> v3) ──────────────────────
select pg_temp.t('X1 Troy sets the technical document to executives', 'OK 3', 'authenticated', '41e48971-5109-4b7f-b81c-02177f6cf06a',
  $q$select (public.security_policy_save('22222222-2222-2222-2222-222222222222','ZZ Technical Policy v3',E'1. GitHub access (edited)\n2. Supabase access',date '2026-12-01','Made generic',2,'executives')).version::text$q$);
-- Mark and Javier now read B's CURRENT text, but B's OLDER versions were saved as
-- technical and stay hidden from them: still just A's v1.
select pg_temp.grid('G2', '{"Troy":[3,3],"Nina":[3,3],"Mark":[2,1],"Javier":[2,1],"others":[0,0]}');

-- ── FLIP 2: Nina takes A back to technical (A v2 -> v3) ─────────────────────
select pg_temp.t('X2 Nina sets the generic document to technical', 'OK 3', 'authenticated', '7c46209b-2489-4f63-a2eb-8dacb8e0f1a0',
  $q$select (public.security_policy_save('11111111-1111-1111-1111-111111111111','ZZ Generic Policy v3',E'1. First line (edited)\n2. Second line\n3. Backend detail',date '2026-12-15','Now covers backend access',2,'technical')).version::text$q$);
-- A is technical again: Mark and Javier lose it AND its older executives-level
-- versions (the policy is no longer at that level). They keep only B (now executives).
select pg_temp.grid('G3', '{"Troy":[3,4],"Nina":[3,4],"Mark":[1,0],"Javier":[1,0],"others":[0,0]}');
select pg_temp.access_grid('M3',
  '{"Troy":"{\"editor\": true, \"visible\": 3, \"executive\": true}",
    "Nina":"{\"editor\": true, \"visible\": 3, \"executive\": true}",
    "Mark":"{\"editor\": false, \"visible\": 1, \"executive\": true}",
    "Javier":"{\"editor\": false, \"visible\": 1, \"executive\": true}",
    "others":"{\"editor\": false, \"visible\": 0, \"executive\": false}"}');

-- Mark asks for A (now technical) and for A's old executives-level version, by id.
select pg_temp.t('B3 Mark asks for A (technical again) by id', '0', 'authenticated', 'd3010beb-6d93-410c-a540-d596848d8e50',
  $q$select count(*)::text from public.security_policy where id = '11111111-1111-1111-1111-111111111111'$q$);
select pg_temp.t('B3 Javier asks for A''s old executives-level versions', '0', 'authenticated', '1648296e-5654-48ce-b713-6ebe983aa84a',
  $q$select count(*)::text from public.security_policy_version where policy_id = '11111111-1111-1111-1111-111111111111'$q$);
select pg_temp.t('B3 Mark asks for B''s old technical versions', '0', 'authenticated', 'd3010beb-6d93-410c-a540-d596848d8e50',
  $q$select count(*)::text from public.security_policy_version where policy_id = '22222222-2222-2222-2222-222222222222'$q$);
select pg_temp.t('B3 Troy reads all of A''s versions (v1, v2)', '2', 'authenticated', '41e48971-5109-4b7f-b81c-02177f6cf06a',
  $q$select count(*)::text from public.security_policy_version where policy_id = '11111111-1111-1111-1111-111111111111'$q$);

insert into zz_r(test, expected, actual)
select 'E30 history of A: v1 executives, v2 executives', 'executives,executives',
       string_agg(visibility, ',' order by version)
from public.security_policy_version where policy_id = '11111111-1111-1111-1111-111111111111';

-- ── integrity, as the owner (nobody can lose a version, even with full rights) ─
select pg_temp.o('I01 history UPDATE refused', '42501', $q$update public.security_policy_version set body = 'x' where version = 1$q$);
select pg_temp.o('I02 history DELETE refused', '42501', $q$delete from public.security_policy_version where version = 1$q$);
select pg_temp.o('I03 edited policy cannot be deleted (history exists)', '23503', $q$delete from public.security_policy where slug = 'zz-generic'$q$);
select pg_temp.o('I04 direct text change without the save function refused', '42501', $q$update public.security_policy set body = 'x' where slug = 'zz-generic'$q$);
select pg_temp.o('I04b direct visibility change without the save function refused', '42501', $q$update public.security_policy set visibility = 'executives' where slug = 'zz-generic'$q$);
create temp table zz_before on commit drop as select updated_at, updated_by from public.security_policy where slug = 'zz-generic';
create temp table zz_before_audit on commit drop as select updated_by_login, updated_view_as from public.security_policy where slug = 'zz-generic';
select pg_temp.o('I05 owner may still fix the owner name', 'OK ', $q$update public.security_policy set owner_name = 'New Owner' where slug = 'zz-generic' returning ''$q$);
select pg_temp.o('I05b owner-name fix leaves updated_at / updated_by untouched', 'OK true',
  $q$select (p.updated_at = b.updated_at and p.updated_by = b.updated_by)::text from public.security_policy p, zz_before b where p.slug = 'zz-generic'$q$);
insert into zz_r(test, expected, actual)
select 'I05c owner-name fix leaves the real-login and view-as audit columns untouched', 'true',
       (p.updated_by_login is not distinct from b.updated_by_login and p.updated_view_as is not distinct from b.updated_view_as)::text
from public.security_policy p, zz_before_audit b where p.slug = 'zz-generic';
select pg_temp.o('I06 bad slug refused', '23514', $q$insert into public.security_policy (slug,title,body) values ('Bad Slug','t','b')$q$);
select pg_temp.o('I07 duplicate slug refused', '23505', $q$insert into public.security_policy (slug,title,body) values ('zz-generic','t','b')$q$);
select pg_temp.o('I08 unknown visibility refused on insert', '23514', $q$insert into public.security_policy (slug,title,body,visibility) values ('zz-bad-vis','t','b','everyone')$q$);
select pg_temp.o('I09 never-edited policy loads at version 1, technical, updated_by null', 'OK 1 technical null',
  $q$insert into public.security_policy (slug,title,body) values ('zz-fourth','t','b') returning version::text || ' ' || visibility || ' ' || coalesce(updated_by::text,'null')$q$);

-- ── WHO REALLY MADE THE CHANGE: three identities per save ───────────────────
-- Troy saves C (loaded with no visibility) while the app reports "viewing as Mark".
select pg_temp.t('A1 Troy saves C with view-as = Mark', 'OK 2', 'authenticated', '41e48971-5109-4b7f-b81c-02177f6cf06a',
  $q$select (public.security_policy_save('33333333-3333-3333-3333-333333333333','ZZ C v2','text 2',null,'audit test',1,'technical','d3010beb-6d93-410c-a540-d596848d8e50')).version::text$q$);
insert into zz_r(test, expected, actual)
select 'A2 C row: attributed to Nina, REAL login Troy, view-as Mark',
       '7c46209b-2489-4f63-a2eb-8dacb8e0f1a0 | 41e48971-5109-4b7f-b81c-02177f6cf06a | d3010beb-6d93-410c-a540-d596848d8e50',
       updated_by::text || ' | ' || updated_by_login::text || ' | ' || coalesce(updated_view_as::text, 'null')
from public.security_policy where slug = 'zz-no-visibility';
-- Nina saves A (technical) with no view-as: login = Nina, effective = Nina, view-as null.
select pg_temp.t('A3 Nina saves A v3 -> v4 with no view-as', 'OK 4', 'authenticated', '7c46209b-2489-4f63-a2eb-8dacb8e0f1a0',
  $q$select (public.security_policy_save('11111111-1111-1111-1111-111111111111','ZZ Generic Policy v4',E'1. First line (edited)\n2. Second line\n3. Backend detail',date '2026-12-15','audit test 2',3,'technical')).version::text$q$);
insert into zz_r(test, expected, actual)
select 'A4 A row: Nina for all three, view-as null', 'Nina=Nina | login Nina | null',
       case when updated_by = '7c46209b-2489-4f63-a2eb-8dacb8e0f1a0' then 'Nina=Nina' else 'WRONG' end || ' | '
       || case when updated_by_login = '7c46209b-2489-4f63-a2eb-8dacb8e0f1a0' then 'login Nina' else 'WRONG' end || ' | '
       || coalesce(updated_view_as::text, 'null')
from public.security_policy where slug = 'zz-generic';
-- The archived row keeps the identities of the version it replaced (C v1 was hand loaded: all null).
insert into zz_r(test, expected, actual)
select 'A5 archived C v1: loaded by hand, no identities recorded', 'null | null | null',
       coalesce(saved_by::text, 'null') || ' | ' || coalesce(saved_by_login::text, 'null') || ' | ' || coalesce(saved_view_as::text, 'null')
from public.security_policy_version where policy_id = '33333333-3333-3333-3333-333333333333' and version = 1;
-- Archived A v3 was saved by Nina (X2): login Nina.
insert into zz_r(test, expected, actual)
select 'A6 archived A v3 keeps who really saved it', '7c46209b-2489-4f63-a2eb-8dacb8e0f1a0',
       saved_by_login::text from public.security_policy_version
where policy_id = '11111111-1111-1111-1111-111111111111' and version = 3;
-- Troy's earlier save of B (E11): archived B v2 shows REAL login Troy, attributed to Nina.
insert into zz_r(test, expected, actual)
select 'A7 archived B v2 (saved by Troy): attributed Nina, real login Troy',
       '7c46209b-2489-4f63-a2eb-8dacb8e0f1a0 | 41e48971-5109-4b7f-b81c-02177f6cf06a',
       saved_by::text || ' | ' || saved_by_login::text
from public.security_policy_version where policy_id = '22222222-2222-2222-2222-222222222222' and version = 2;
select pg_temp.t('A8 a view-as id that is not a user is refused', '22023', 'authenticated', '41e48971-5109-4b7f-b81c-02177f6cf06a',
  $q$select (public.security_policy_save('33333333-3333-3333-3333-333333333333','T','B',null,'why',2,'technical',gen_random_uuid())).version::text$q$);
select pg_temp.t('A9 Mark cannot save even with a view-as id', '42501', 'authenticated', 'd3010beb-6d93-410c-a540-d596848d8e50',
  $q$select (public.security_policy_save('33333333-3333-3333-3333-333333333333','T','B',null,'why',2,'technical','41e48971-5109-4b7f-b81c-02177f6cf06a')).version::text$q$);
-- GRID 4: after the audit saves. 4 documents (A, B, C and the hand-loaded zz-fourth); C v2 and A v4 add two hidden history rows.
select pg_temp.grid('G4', '{"Troy":[4,6],"Nina":[4,6],"Mark":[1,0],"Javier":[1,0],"others":[0,0]}');

-- ── THE LOAD STATEMENT (02_load_policy_template.sql), run as the owner ───────
-- Same statement, with the placeholders filled in. Then an editor saves once.
select pg_temp.o('L01 load statement creates one document at version 1, visibility stated, audit null', 'OK 1 | executives | null | null',
  $q$insert into public.security_policy (slug, title, body, effective_date, owner_name, visibility)
     values ('zz-loaded', 'ZZ Loaded Policy', $policy_body$1. One
2. Two
   a) indented$policy_body$, date '2026-12-01', 'Troy Johnson', 'executives')
     returning version::text || ' | ' || visibility || ' | ' || coalesce(updated_by::text, 'null') || ' | ' || coalesce(updated_by_login::text, 'null')$q$);
insert into zz_r(test, expected, actual)
select 'L02 loaded text keeps its line breaks and numbering, and no history row exists yet',
       E'1. One\n2. Two\n   a) indented | history=0',
       p.body || ' | history=' || (select count(*) from public.security_policy_version v where v.policy_id = p.id)::text
from public.security_policy p where p.slug = 'zz-loaded';
select pg_temp.t('L03 Mark sees the loaded (executives) document', '1', 'authenticated', 'd3010beb-6d93-410c-a540-d596848d8e50',
  $q$select count(*)::text from public.security_policy where slug = 'zz-loaded'$q$);
select pg_temp.t('L04 first edit by Nina works', 'OK 2', 'authenticated', '7c46209b-2489-4f63-a2eb-8dacb8e0f1a0',
  $q$select (public.security_policy_save((select id from public.security_policy where slug = 'zz-loaded'),'ZZ Loaded Policy','changed',null,'first edit',1,'executives')).version::text$q$);
insert into zz_r(test, expected, actual)
select 'L05 the first edit created exactly one history row: the loaded v1, hand-loaded (no identities)', '1 | 1 | null',
       count(*)::text || ' | ' || min(version)::text || ' | ' || coalesce(min(saved_by_login::text), 'null')
from public.security_policy_version v where v.policy_id = (select id from public.security_policy where slug = 'zz-loaded');
select pg_temp.o('L06 a hand-made version-1 history row collides with the real one (so never insert one)', '23505',
  $q$insert into public.security_policy_version (policy_id, version, title, body, visibility)
     select id, 1, 't', 'b', 'executives' from public.security_policy where slug = 'zz-loaded'$q$);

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
declare v text; v_pass int; v_fail int; v_total int;
begin
  select count(*) filter (where pg_temp.verdict(expected, actual) = 'PASS'),
         count(*) filter (where pg_temp.verdict(expected, actual) = 'FAIL'),
         count(*)
    into v_pass, v_fail, v_total from zz_r;
  select string_agg(
           lpad(seq::text, 3, ' ') || ' ' || pg_temp.verdict(expected, actual) || ' '
           || rpad(left(test, 66), 66) || ' | ' || left(coalesce(actual, '(null)'), 60),
           E'\n' order by seq)
    into v from zz_r;
  raise exception E'\n===== SECURITY POLICIES PROOF (always rolled back) — % PASS, % FAIL, % rows =====\n%\n===== end of report =====',
    v_pass, v_fail, v_total, v;
end $$;
