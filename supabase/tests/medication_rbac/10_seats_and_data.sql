-- Medication RBAC proof, part 1: twenty-two seats (real role setups, one per login type) and the data they act on.
-- Everything here is written INSIDE the proof's own transaction / throwaway cluster and is never committed to a real database.
create schema if not exists rbac_t;
grant usage on schema rbac_t to public;

create table if not exists rbac_t.seat (ord int primary key, label text unique, uid uuid, email text, dbrole text, prim text, adds jsonb, plat text, active boolean, note text);
delete from rbac_t.seat;
insert into rbac_t.seat (ord, label, uid, email, dbrole, prim, adds, plat, active, note) values
  (1,  'exec',         '00000000-0000-0000-0000-00000000e001', 'exec@t.test',      'authenticated', 'executive_director',            null,                                  'user',  true,  'edit'),
  (2,  'appmgr',       '00000000-0000-0000-0000-00000000e002', 'appmgr@t.test',    'authenticated', 'app_manager',                   null,                                  'user',  true,  'edit (decision 1)'),
  (3,  'homedir',      '00000000-0000-0000-0000-00000000e003', 'homedir@t.test',   'authenticated', 'home_director',                 null,                                  'user',  true,  'edit'),
  (4,  'teamlead',     '00000000-0000-0000-0000-00000000e004', 'teamlead@t.test',  'authenticated', 'compliance_manager',            null,                                  'user',  true,  'edit (Team Lead)'),
  (5,  'rsc',          '00000000-0000-0000-0000-00000000e005', 'rsc@t.test',       'authenticated', 'resident_services_coordinator', null,                                  'user',  true,  'edit'),
  (6,  'office',       '00000000-0000-0000-0000-00000000e006', 'office@t.test',    'authenticated', 'office_manager',                null,                                  'user',  true,  'edit'),
  (7,  'overseerA',    '00000000-0000-0000-0000-00000000e007', 'overseerA@t.test', 'authenticated', 'home_overseer',                null,                                  'user',  true,  'edit, home f1 only'),
  (8,  'overseerB',    '00000000-0000-0000-0000-00000000e008', 'overseerB@t.test', 'authenticated', 'home_overseer',                null,                                  'user',  true,  'edit, home f2 only'),
  (9,  'homeadmin',    '00000000-0000-0000-0000-00000000e009', 'homeadmin@t.test', 'authenticated', 'home_admin',                   null,                                  'user',  true,  'view only (decision 5)'),
  (10, 'caregiver',    '00000000-0000-0000-0000-00000000e010', 'caregiver@t.test', 'authenticated', 'caregiver',                    null,                                  'user',  true,  'view only'),
  (11, 'placement',    '00000000-0000-0000-0000-00000000e011', 'placement@t.test', 'authenticated', 'placement_agent',              null,                                  'user',  true,  'no access'),
  (12, 'acctmgr',      '00000000-0000-0000-0000-00000000e012', 'acctmgr@t.test',   'authenticated', 'accounting_manager',           null,                                  'user',  true,  'no access'),
  (13, 'it',           '00000000-0000-0000-0000-00000000e013', 'it@t.test',        'authenticated', 'it_department',                null,                                  'user',  true,  'no access (decision 1)'),
  (14, 'nofunc',       '00000000-0000-0000-0000-00000000e014', 'nofunc@t.test',    'authenticated', null,                           null,                                  'staff', true,  'no functional role: no access'),
  (15, 'padmin',       '00000000-0000-0000-0000-00000000e015', 'padmin@t.test',    'authenticated', null,                           null,                                  'admin', true,  'platform admin, no functional role: edit (decision 4)'),
  (16, 'borrow_view',  '00000000-0000-0000-0000-00000000e016', 'borrowview@t.test','authenticated', 'placement_agent',              '["caregiver"]'::jsonb,                'user',  true,  'borrowed view-only seat'),
  (17, 'borrow_edit',  '00000000-0000-0000-0000-00000000e017', 'borrowedit@t.test','authenticated', 'accounting_manager',           '["placement_agent","resident_services_coordinator"]'::jsonb, 'user', true, 'the live accounting login: edit via additional RSC'),
  (18, 'mixed',        '00000000-0000-0000-0000-00000000e018', 'mixed@t.test',     'authenticated', 'home_admin',                   '["compliance_manager"]'::jsonb,       'user',  true,  'view primary + edit additional: highest wins'),
  (19, 'inactive',     '00000000-0000-0000-0000-00000000e019', 'inactive@t.test',  'authenticated', 'executive_director',           null,                                  'user',  false, 'inactive login: no access'),
  (20, 'legacy',       '00000000-0000-0000-0000-00000000e020', 'legacy@t.test',    'authenticated', 'care_home_staff',              null,                                  'user',  true,  'legacy token: no access'),
  (21, 'anon',         '00000000-0000-0000-0000-00000000e021', 'anon@t.test',      'anon',          null,                           null,                                  null,    true,  'signed out'),
  (22, 'service_role', '00000000-0000-0000-0000-00000000e022', 'service@t.test',   'service_role',  null,                           null,                                  null,    true,  'edge functions / the billing engine');

-- Real rows for every seat that is a login (anon / service_role are database roles, not logins).
delete from public.functional_assignment where lower(user_email) in (select lower(email) from rbac_t.seat);
delete from public.user_profile where id in (select uid from rbac_t.seat);
insert into public.user_profile (id, email, role, is_active)
  select uid, email, plat, active from rbac_t.seat where dbrole = 'authenticated';
insert into public.functional_assignment (user_email, assigned_role, additional_roles)
  select email, prim, adds from rbac_t.seat where dbrole = 'authenticated' and prim is not null;

-- Homes, rooms, beds, residents, placements. r1 lives in f1, r2 in f2, r3 is in no home. Overseer A's home is f1, B's is f2.
delete from public.user_facility_access where user_id in (select uid from rbac_t.seat);
insert into public.facility (id, facility_type, status, home_number) values
  ('00000000-0000-0000-0000-0000000000f1', 'main', 'active', '901'), ('00000000-0000-0000-0000-0000000000f2', 'main', 'active', '902')
  on conflict (id) do nothing;
insert into public.room (id, facility_id) values ('00000000-0000-0000-0000-0000000000d1', '00000000-0000-0000-0000-0000000000f1'), ('00000000-0000-0000-0000-0000000000d2', '00000000-0000-0000-0000-0000000000f2') on conflict (id) do nothing;
insert into public.bed (id, room_id) values ('00000000-0000-0000-0000-0000000000e1', '00000000-0000-0000-0000-0000000000d1'), ('00000000-0000-0000-0000-0000000000e2', '00000000-0000-0000-0000-0000000000d2') on conflict (id) do nothing;
insert into public.resident (id, status, is_soft_deleted) values
  ('00000000-0000-0000-0000-0000000000a1', 'active', false), ('00000000-0000-0000-0000-0000000000a2', 'active', false), ('00000000-0000-0000-0000-0000000000a3', 'active', false)
  on conflict (id) do nothing;
insert into public.assignment (resident_id, bed_id, status) values
  ('00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-0000000000e1', 'active'),
  ('00000000-0000-0000-0000-0000000000a2', '00000000-0000-0000-0000-0000000000e2', 'active');
insert into public.user_facility_access (user_id, user_email, facility_id) values
  ('00000000-0000-0000-0000-00000000e007', 'overseerA@t.test', '00000000-0000-0000-0000-0000000000f1'),
  ('00000000-0000-0000-0000-00000000e008', 'overseerB@t.test', '00000000-0000-0000-0000-0000000000f2');

-- The data under test: 3 medications, and 3 log rows (one is an ORPHAN whose medication does not exist, like the 1 row on live).
delete from public.medication_log where id in ('00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-0000000000c2', '00000000-0000-0000-0000-0000000000c9');
delete from public.medication where id in ('00000000-0000-0000-0000-0000000000b1', '00000000-0000-0000-0000-0000000000b2', '00000000-0000-0000-0000-0000000000b3');
insert into public.medication (id, resident_id, medication_name, dosage, frequency, route, status) values
  ('00000000-0000-0000-0000-0000000000b1', '00000000-0000-0000-0000-0000000000a1', 'med-r1', '5mg', 'daily', 'oral', 'active'),
  ('00000000-0000-0000-0000-0000000000b2', '00000000-0000-0000-0000-0000000000a2', 'med-r2', '5mg', 'daily', 'oral', 'active'),
  ('00000000-0000-0000-0000-0000000000b3', '00000000-0000-0000-0000-0000000000a3', 'med-r3', '5mg', 'daily', 'oral', 'active');
insert into public.medication_log (id, medication_id, resident_id, status) values
  ('00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-0000000000b1', '00000000-0000-0000-0000-0000000000a1', 'given'),
  ('00000000-0000-0000-0000-0000000000c2', '00000000-0000-0000-0000-0000000000b2', '00000000-0000-0000-0000-0000000000a2', 'given'),
  ('00000000-0000-0000-0000-0000000000c9', '00000000-0000-0000-0000-0000000000ee', '00000000-0000-0000-0000-0000000000a1', 'given');
