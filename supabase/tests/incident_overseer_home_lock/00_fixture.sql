-- Stand-ins with the live names and shapes (policies copied from live pg_policies read 2026-01-01).
create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
create schema auth;
create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
create table public.user_profile (id uuid primary key, email text, is_active boolean default true);
create table public.functional_assignment (user_email text, assigned_role text);
create table public.care_home (id uuid primary key, facility_id uuid);
create table public.overseer_home (user_id uuid, facility_id uuid);   -- stand-in for overseer__work_homes(): own + covered homes
create table public.incident_report (id uuid primary key default gen_random_uuid(), care_home_id text, client_profile_id text,
  incident_type text, description text, reported_by text);
create function public.normalize_role(r text) returns text language sql immutable as $$ select r $$;
create function public.overseer_lock_applies() returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select exists (select 1 from public.user_profile up join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
    where up.id = auth.uid() and public.normalize_role(fa.assigned_role) = 'home_overseer') $$;
create function public.overseer_home_facility_ok(p_facility uuid) returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select p_facility is not null and p_facility in (select facility_id from public.overseer_home where user_id = auth.uid()) $$;
create function public.can_use_incident_reports() returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select exists (select 1 from public.user_profile up join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
    where up.id = auth.uid() and up.is_active and fa.assigned_role in ('home_director','compliance_manager','executive_director','app_manager','office_manager','home_overseer')) $$;
alter table public.incident_report enable row level security;
alter table public.care_home enable row level security;
create policy care_home_read on public.care_home for select to authenticated using (true);
create policy incident_report_authenticated_all on public.incident_report for all to authenticated using ((select public.can_use_incident_reports()));
create policy incident_report_insert_any_role on public.incident_report for insert to authenticated with check (true);
grant usage on schema public to anon, authenticated, service_role;
grant select, insert, update, delete on public.incident_report to authenticated, service_role;
grant select on public.care_home to authenticated;
grant execute on all functions in schema public to authenticated, service_role;
grant execute on all functions in schema auth to anon, authenticated;
-- people: o1 = overseer of home A covering home B; o2 = overseer of home C; the rest are office / executive / caregiver / anon.
insert into public.user_profile values
 ('00000000-0000-0000-0000-000000000001','o1@x',true),('00000000-0000-0000-0000-000000000002','o2@x',true),
 ('00000000-0000-0000-0000-000000000003','exec@x',true),('00000000-0000-0000-0000-000000000004','office@x',true),
 ('00000000-0000-0000-0000-000000000005','hd@x',true),('00000000-0000-0000-0000-000000000006','cg@x',true);
insert into public.functional_assignment values ('o1@x','home_overseer'),('o2@x','home_overseer'),('exec@x','executive_director'),
 ('office@x','office_manager'),('hd@x','home_director'),('cg@x','caregiver');
insert into public.care_home values ('a0000000-0000-0000-0000-00000000000a','f0000000-0000-0000-0000-00000000000a'),
 ('b0000000-0000-0000-0000-00000000000b','f0000000-0000-0000-0000-00000000000b'),('c0000000-0000-0000-0000-00000000000c','f0000000-0000-0000-0000-00000000000c');
insert into public.overseer_home values ('00000000-0000-0000-0000-000000000001','f0000000-0000-0000-0000-00000000000a'),
 ('00000000-0000-0000-0000-000000000001','f0000000-0000-0000-0000-00000000000b'),('00000000-0000-0000-0000-000000000002','f0000000-0000-0000-0000-00000000000c');
insert into public.incident_report (care_home_id, client_profile_id, description) values
 ('a0000000-0000-0000-0000-00000000000a','current-res','home A'),('b0000000-0000-0000-0000-00000000000b','discharged-res','home B past resident'),
 ('c0000000-0000-0000-0000-00000000000c','x','home C'),(null,'x','no home'),('deadbeef-0000-0000-0000-000000000000','x','unknown care_home id');
