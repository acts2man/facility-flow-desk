-- People, homes, residents and CRM records for the proof. Ids are fixed so the checks can name them.
create schema t;
-- needs overseer__role(), so it comes after the real helpers
create function public.is_facility_licensing_access() returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce(public.overseer__role() in ('executive_director','app_manager','home_director','compliance_manager','office_manager'), false) $$;
create table t.out (ord serial, name text, pass boolean, detail text);
create table t.before (uid uuid, role text);
create function t.role_now(p uuid) returns text language plpgsql as $$ declare v text; begin perform set_config('request.jwt.claim.sub', coalesce(p::text, ''), true); v := public.overseer__role(); perform set_config('request.jwt.claim.sub', '', true); return v; end $$;

insert into public.user_profile (id, email, first_name, last_name, is_active) values
 ('00000000-0000-0000-0000-0000000000a1', 'kris@x.test', 'Kris', 'Overseer', true),    -- O1 overseer, homes 12 + 16
 ('00000000-0000-0000-0000-0000000000a2', 'dia@x.test',  'Dia',  'Overseer', true),    -- O2 overseer, home 21
 ('00000000-0000-0000-0000-0000000000a3', 'old@x.test',  'Old',  'Overseer', false),   -- O3 inactive overseer
 ('00000000-0000-0000-0000-0000000000b1', 'exec@x.test', 'Ex',   'Director', true),    -- L1 executive_director
 ('00000000-0000-0000-0000-0000000000b2', 'hd@x.test',   'Home', 'Director', true),    -- L2 home_director
 ('00000000-0000-0000-0000-0000000000c1', 'cg@x.test',   'Care', 'Giver',    true),    -- C1 caregiver (not a seat)
 ('00000000-0000-0000-0000-0000000000c2', 'acct@x.test', 'Acc',  'Manager',  true);    -- C2 accounting_manager (not a seat)
insert into public.functional_assignment (user_email, assigned_role, created_at) values
 ('kris@x.test', 'home_overseer', now() - interval '2 days'), ('dia@x.test', 'home_overseer', now()),
 ('old@x.test', 'home_overseer', now()), ('exec@x.test', 'executive_director', now()), ('hd@x.test', 'home_director', now()),
 ('cg@x.test', 'caregiver', now()), ('acct@x.test', 'accounting_manager', now()),
 ('kris@x.test', 'caregiver', now());   -- a second, later role row: the first one counts
insert into public.facility (id, name, home_number) values
 ('00000000-0000-0000-0000-000000000f12', '#12 Oak', '12'), ('00000000-0000-0000-0000-000000000f16', '#16 Elm', '16'),
 ('00000000-0000-0000-0000-000000000f21', '#21 Pine', '21'), ('00000000-0000-0000-0000-0000000000f9', 'Practice Home', '99');
insert into public.facility (id, name, home_number, status) values ('00000000-0000-0000-0000-0000000000f0', '#30 Closed', '30', 'inactive');
insert into public.user_facility_access (user_id, user_email, facility_id) values
 ('00000000-0000-0000-0000-0000000000a1', null, '00000000-0000-0000-0000-000000000f12'),
 (null, 'KRIS@x.test', '00000000-0000-0000-0000-000000000f16'),          -- matched by email, any case
 ('00000000-0000-0000-0000-0000000000a1', null, '00000000-0000-0000-0000-0000000000f9'),
 ('00000000-0000-0000-0000-0000000000a1', null, '00000000-0000-0000-0000-0000000000f0'),   -- inactive home: never counts
 ('00000000-0000-0000-0000-0000000000a2', null, '00000000-0000-0000-0000-000000000f21'),
 ('00000000-0000-0000-0000-0000000000a3', null, '00000000-0000-0000-0000-000000000f21');
insert into public.room values ('00000000-0000-0000-0000-00000000e012', '00000000-0000-0000-0000-000000000f12'),
                               ('00000000-0000-0000-0000-00000000e021', '00000000-0000-0000-0000-000000000f21');
insert into public.bed values ('00000000-0000-0000-0000-00000000d012', '00000000-0000-0000-0000-00000000e012'),
                              ('00000000-0000-0000-0000-00000000d021', '00000000-0000-0000-0000-00000000e021');
insert into public.resident (id, first_name, last_name) values
 ('00000000-0000-0000-0000-0000000005a1', 'Sally', 'Brown'), ('00000000-0000-0000-0000-0000000005b2', 'Bob', 'Green');
insert into public.assignment (resident_id, bed_id) values
 ('00000000-0000-0000-0000-0000000005a1', '00000000-0000-0000-0000-00000000d012'),
 ('00000000-0000-0000-0000-0000000005b2', '00000000-0000-0000-0000-00000000d021');
insert into public.overseer_rule (key, value) values ('page_open.mar_check', '"true"'), ('page_open.scorecard', '"false"');
