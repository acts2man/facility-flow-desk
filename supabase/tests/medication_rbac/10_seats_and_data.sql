-- Medication RBAC proof, part 1: twenty-five seats (real role setups, one per login type) and the data they act on.
-- Everything here is written INSIDE the proof's own transaction / throwaway cluster and is never committed to a real database.
-- Homes: f1 = overseer A's home and the home of the "A" seats; f2 = overseer B's home and the home of the "B" seats.
create schema if not exists rbac_t;
grant usage on schema rbac_t to public;

drop table if exists rbac_t.seat cascade;
create table rbac_t.seat (ord int primary key, label text unique, uid uuid, email text, dbrole text, prim text, adds jsonb, plat text, active boolean, home text, note text);
insert into rbac_t.seat (ord, label, uid, email, dbrole, prim, adds, plat, active, home, note) values
  (1,  'exec',           '00000000-0000-0000-0000-00000000e001', 'exec@t.test',      'authenticated', 'executive_director',            null,                              'user',  true,  null, 'edit'),
  (2,  'appmgr',         '00000000-0000-0000-0000-00000000e002', 'appmgr@t.test',    'authenticated', 'app_manager',                   null,                              'user',  true,  null, 'edit'),
  (3,  'homedir',        '00000000-0000-0000-0000-00000000e003', 'homedir@t.test',   'authenticated', 'home_director',                 null,                              'user',  true,  null, 'edit'),
  (4,  'teamlead',       '00000000-0000-0000-0000-00000000e004', 'teamlead@t.test',  'authenticated', 'compliance_manager',            null,                              'user',  true,  null, 'edit (Team Lead)'),
  (5,  'rsc',            '00000000-0000-0000-0000-00000000e005', 'rsc@t.test',       'authenticated', 'resident_services_coordinator', null,                              'user',  true,  null, 'edit'),
  (6,  'office',         '00000000-0000-0000-0000-00000000e006', 'office@t.test',    'authenticated', 'office_manager',                null,                              'user',  true,  null, 'edit'),
  (7,  'overseerA',      '00000000-0000-0000-0000-00000000e007', 'overseerA@t.test', 'authenticated', 'home_overseer',                 null,                              'user',  true,  'f1', 'overseer: her home only, never deletes'),
  (8,  'overseerB',      '00000000-0000-0000-0000-00000000e008', 'overseerB@t.test', 'authenticated', 'home_overseer',                 null,                              'user',  true,  'f2', 'overseer: her home only, never deletes'),
  (9,  'homeadminA',     '00000000-0000-0000-0000-00000000e009', 'homeadminA@t.test','authenticated', 'home_admin',                    null,                              'user',  true,  'f1', 'option B: add/update medications + insert logs, home f1'),
  (10, 'homeadminB',     '00000000-0000-0000-0000-00000000e010', 'homeadminB@t.test','authenticated', 'home_admin',                    null,                              'user',  true,  'f2', 'option B, home f2'),
  (11, 'caregiverA',     '00000000-0000-0000-0000-00000000e011', 'caregiverA@t.test','authenticated', 'caregiver',                     null,                              'user',  true,  'f1', 'insert logs only, home f1'),
  (12, 'caregiverB',     '00000000-0000-0000-0000-00000000e012', 'caregiverB@t.test','authenticated', 'caregiver',                     null,                              'user',  true,  'f2', 'insert logs only, home f2'),
  (13, 'caregiver_nohome','00000000-0000-0000-0000-00000000e013','cgnohome@t.test',  'authenticated', 'caregiver',                     null,                              'user',  true,  null, 'caregiver with no home row: reads, cannot log'),
  (14, 'placement',      '00000000-0000-0000-0000-00000000e014', 'placement@t.test', 'authenticated', 'placement_agent',               null,                              'user',  true,  null, 'no access'),
  (15, 'acctmgr',        '00000000-0000-0000-0000-00000000e015', 'acctmgr@t.test',   'authenticated', 'accounting_manager',            null,                              'user',  true,  null, 'no access'),
  (16, 'it',             '00000000-0000-0000-0000-00000000e016', 'it@t.test',        'authenticated', 'it_department',                 null,                              'user',  true,  null, 'no access'),
  (17, 'nofunc',         '00000000-0000-0000-0000-00000000e017', 'nofunc@t.test',    'authenticated', null,                            null,                              'staff', true,  null, 'no functional role: no access'),
  (18, 'padmin',         '00000000-0000-0000-0000-00000000e018', 'padmin@t.test',    'authenticated', null,                            null,                              'admin', true,  null, 'platform admin, no functional role: edit (the app treats it as App Manager)'),
  (19, 'borrow_view',    '00000000-0000-0000-0000-00000000e019', 'borrowview@t.test','authenticated','placement_agent',               '["caregiver"]'::jsonb,            'user',  true,  'f1', 'caregiver only as an ADDITIONAL role: reads, cannot log (primary role only)'),
  (20, 'borrow_edit',    '00000000-0000-0000-0000-00000000e020', 'borrowedit@t.test','authenticated','accounting_manager',            '["placement_agent","resident_services_coordinator"]'::jsonb, 'user', true, null, 'the live accounting login: edit via additional RSC'),
  (21, 'mixed',          '00000000-0000-0000-0000-00000000e021', 'mixed@t.test',     'authenticated', 'home_admin',                    '["compliance_manager"]'::jsonb,   'user',  true,  null, 'home_admin primary + edit additional: highest wins'),
  (22, 'inactive',       '00000000-0000-0000-0000-00000000e022', 'inactive@t.test',  'authenticated', 'executive_director',            null,                              'user',  false, null, 'inactive login: no access'),
  (23, 'legacy',         '00000000-0000-0000-0000-00000000e023', 'legacy@t.test',    'authenticated', 'care_home_staff',               null,                              'user',  true,  'f1', 'legacy token WITH a home row: no access'),
  (24, 'anon',           '00000000-0000-0000-0000-00000000e024', 'anon@t.test',      'anon',          null,                            null,                              null,    true,  null, 'signed out'),
  (25, 'service_role',   '00000000-0000-0000-0000-00000000e025', 'service@t.test',   'service_role',  null,                            null,                              null,    true,  null, 'edge functions / the billing engine'),
  (26, 'overseer_inactive','00000000-0000-0000-0000-00000000e026','ovinactive@t.test','authenticated', 'home_overseer',                 null,                              'user',  false, 'f1', 'INACTIVE overseer with a home row (local only): the fail-closed lock hides everything'),
  (27, 'overseer_multi', '00000000-0000-0000-0000-00000000e027', 'ovmulti@t.test',   'authenticated', 'home_overseer',                 null,                              'user',  true,  'f1', 'OLDER executive_director row + a home_overseer row (local only): the fail-closed lock hides everything, whatever else she holds');

-- Real rows for every seat that is a login (anon / service_role are database roles, not logins).
delete from public.functional_assignment where lower(user_email) in (select lower(email) from rbac_t.seat);
delete from public.user_profile where id in (select uid from rbac_t.seat);
insert into public.user_profile (id, email, role, is_active)
  select uid, email, plat, active from rbac_t.seat where dbrole = 'authenticated';
insert into public.functional_assignment (user_email, assigned_role, additional_roles)
  select email, prim, adds from rbac_t.seat where dbrole = 'authenticated' and prim is not null;
-- overseer_multi: an OLDER executive row first (what overseer__role() reads), the home_overseer row second
insert into public.functional_assignment (user_email, assigned_role, created_at) values ('ovmulti@t.test', 'executive_director', now() - interval '30 days');

-- Homes, rooms, beds, residents, placements. r1 lives in f1, r2 in f2, r3 is in no home, r4 LEFT (discharged; last assignment ended at f1).
delete from public.user_facility_access where user_id in (select uid from rbac_t.seat);
insert into public.facility (id, facility_type, status, home_number) values
  ('00000000-0000-0000-0000-0000000000f1', 'main', 'active', '901'), ('00000000-0000-0000-0000-0000000000f2', 'main', 'active', '902')
  on conflict (id) do nothing;
insert into public.room (id, facility_id) values ('00000000-0000-0000-0000-0000000000d1', '00000000-0000-0000-0000-0000000000f1'), ('00000000-0000-0000-0000-0000000000d2', '00000000-0000-0000-0000-0000000000f2') on conflict (id) do nothing;
insert into public.bed (id, room_id) values ('00000000-0000-0000-0000-0000000000e1', '00000000-0000-0000-0000-0000000000d1'), ('00000000-0000-0000-0000-0000000000e2', '00000000-0000-0000-0000-0000000000d2') on conflict (id) do nothing;
insert into public.resident (id, status, is_soft_deleted) values
  ('00000000-0000-0000-0000-0000000000a1', 'active', false), ('00000000-0000-0000-0000-0000000000a2', 'active', false), ('00000000-0000-0000-0000-0000000000a3', 'active', false),
  ('00000000-0000-0000-0000-0000000000a4', 'discharged', false)
  on conflict (id) do nothing;
insert into public.assignment (resident_id, bed_id, status, start_date) values
  ('00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-0000000000e1', 'active', '2026-02-01'),
  ('00000000-0000-0000-0000-0000000000a2', '00000000-0000-0000-0000-0000000000e2', 'active', '2026-02-01'),
  ('00000000-0000-0000-0000-0000000000a4', '00000000-0000-0000-0000-0000000000e1', 'ended',  '2026-01-01');
-- Home access rows by EMAIL, as the screen reads them (UserFacilityAccess.filter({ user_email })). The home_overseer seats use them too.
insert into public.user_facility_access (user_id, user_email, facility_id)
  select uid, email, case home when 'f1' then '00000000-0000-0000-0000-0000000000f1'::uuid else '00000000-0000-0000-0000-0000000000f2'::uuid end
  from rbac_t.seat where home is not null;

-- The ids the battery acts on.
drop table if exists rbac_t.meta;
create table rbac_t.meta (k text primary key, v text);
insert into rbac_t.meta values
  ('f1', '00000000-0000-0000-0000-0000000000f1'), ('f2', '00000000-0000-0000-0000-0000000000f2'),
  ('r1', '00000000-0000-0000-0000-0000000000a1'), ('r2', '00000000-0000-0000-0000-0000000000a2'), ('r3', '00000000-0000-0000-0000-0000000000a3'), ('r4', '00000000-0000-0000-0000-0000000000a4'),
  ('m1', '00000000-0000-0000-0000-0000000000b1'), ('m2', '00000000-0000-0000-0000-0000000000b2'), ('m3', '00000000-0000-0000-0000-0000000000b3'),
  ('m4', '00000000-0000-0000-0000-0000000000b4'), ('m5', '00000000-0000-0000-0000-0000000000b5'), ('m6', '00000000-0000-0000-0000-0000000000b6'),
  ('l1', '00000000-0000-0000-0000-0000000000c1'), ('l2', '00000000-0000-0000-0000-0000000000c2'), ('lo', '00000000-0000-0000-0000-0000000000c9'),
  ('orphan_med', '00000000-0000-0000-0000-0000000000ee');

-- The data under test: 6 medications (m4 DISCONTINUED, m5 with a NULL status, m6 belongs to the resident who left) and 3 log rows (one is an ORPHAN
-- whose medication does not exist, like the 1 row on live). m3 has no logs, so it can be deleted; m1 and m2 have logs.
delete from public.medication_log where id in (select v::uuid from rbac_t.meta where k in ('l1', 'l2', 'lo'));
delete from public.medication where id in (select v::uuid from rbac_t.meta where k in ('m1', 'm2', 'm3', 'm4', 'm5', 'm6'));
insert into public.medication (id, resident_id, medication_name, dosage, frequency, route, status) values
  ('00000000-0000-0000-0000-0000000000b1', '00000000-0000-0000-0000-0000000000a1', 'med-r1',         '5mg', 'daily', 'oral', 'active'),
  ('00000000-0000-0000-0000-0000000000b2', '00000000-0000-0000-0000-0000000000a2', 'med-r2',         '5mg', 'daily', 'oral', 'active'),
  ('00000000-0000-0000-0000-0000000000b3', '00000000-0000-0000-0000-0000000000a3', 'med-r3',         '5mg', 'daily', 'oral', 'active'),
  ('00000000-0000-0000-0000-0000000000b4', '00000000-0000-0000-0000-0000000000a1', 'med-r1-stopped', '5mg', 'daily', 'oral', 'discontinued'),
  ('00000000-0000-0000-0000-0000000000b5', '00000000-0000-0000-0000-0000000000a1', 'med-r1-nullst',  '5mg', 'daily', 'oral', null),
  ('00000000-0000-0000-0000-0000000000b6', '00000000-0000-0000-0000-0000000000a4', 'med-r4-left',    '5mg', 'daily', 'oral', 'active');
insert into public.medication_log (id, medication_id, resident_id, status) values
  ('00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-0000000000b1', '00000000-0000-0000-0000-0000000000a1', 'given'),
  ('00000000-0000-0000-0000-0000000000c2', '00000000-0000-0000-0000-0000000000b2', '00000000-0000-0000-0000-0000000000a2', 'given'),
  ('00000000-0000-0000-0000-0000000000c9', '00000000-0000-0000-0000-0000000000ee', '00000000-0000-0000-0000-0000000000a1', 'given');
