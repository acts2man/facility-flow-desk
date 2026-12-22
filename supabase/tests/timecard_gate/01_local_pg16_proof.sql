create schema auth;
create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claims',true)::json->>'sub','')::uuid $$;
grant usage on schema auth to authenticated;
do $$ begin if not exists (select 1 from pg_roles where rolname='service_role') then create role service_role; end if; end $$;
create table public.user_profile(id uuid primary key, email text, is_active boolean, role text, tab_access jsonb);
create table public.functional_assignment(user_email text, assigned_role text);
create table public.user_facility_access(user_id uuid, user_email text, facility_id uuid);
create function public.normalize_role(r text) returns text language sql immutable as $$ select r $$;
-- helper bodies copied from live (2026-12-22)
create function public.can_use_workforce_pay_tables() returns boolean language sql stable security definer set search_path=public,pg_temp as $$
  select exists (select 1 from user_profile up left join functional_assignment fa on lower(fa.user_email)=lower(up.email)
   where up.id=auth.uid() and up.is_active and (normalize_role(fa.assigned_role) in ('app_manager','executive_director','office_manager','compliance_manager')
   or exists (select 1 from jsonb_array_elements_text(coalesce(up.tab_access,'[]'::jsonb)) tok where tok in ('Workforce','Workforce:scheduling','Workforce:timesheets','Workforce:attendance-exceptions'))
   or (fa.assigned_role is null and up.role='admin'))) $$;
create function public.can_read_all_schedule_rows() returns boolean language sql stable security definer set search_path=public,pg_temp as $$
  select public.can_use_workforce_pay_tables() or exists (select 1 from user_profile up left join functional_assignment fa on lower(fa.user_email)=lower(up.email)
   where up.id=auth.uid() and up.is_active and normalize_role(fa.assigned_role)='home_director') $$;
create function public.can_write_schedule_rows() returns boolean language sql stable security definer set search_path=public,pg_temp as $$
  select exists (select 1 from user_profile up left join functional_assignment fa on lower(fa.user_email)=lower(up.email)
   where up.id=auth.uid() and up.is_active and (normalize_role(fa.assigned_role) in ('app_manager','executive_director','office_manager','compliance_manager')
   or exists (select 1 from jsonb_array_elements_text(coalesce(up.tab_access,'[]'::jsonb)) tok where tok in ('Workforce','Workforce:scheduling','Workforce:timesheets'))
   or (fa.assigned_role is null and up.role='admin'))) $$;
create function public.my_scoped_home_ids() returns setof uuid language sql stable security definer set search_path=public,pg_temp as $$
  select uf.facility_id from user_profile up left join functional_assignment fa on lower(fa.user_email)=lower(up.email)
   join user_facility_access uf on (uf.user_id=up.id or lower(uf.user_email)=lower(up.email))
   where up.id=auth.uid() and up.is_active and uf.facility_id is not null
   and (normalize_role(fa.assigned_role)='home_admin' or exists (select 1 from jsonb_array_elements_text(coalesce(up.tab_access,'[]'::jsonb)) tok where tok='Workforce:timecard-approval')) $$;
create function public.can_run_payout() returns boolean language sql stable security definer set search_path=public,pg_temp as $$
  select exists (select 1 from user_profile up join functional_assignment fa on lower(fa.user_email)=lower(up.email) where up.id=auth.uid() and fa.assigned_role in ('app_manager','executive_director','office_manager')) $$;
create table public.timecard(id uuid primary key default gen_random_uuid(), staff_id uuid, facility_id uuid, note text);
alter table public.timecard enable row level security;
create policy authenticated_all on public.timecard for all to authenticated using (true) with check (true);
grant all on public.timecard to authenticated;
grant select on public.user_profile, public.functional_assignment, public.user_facility_access to authenticated;
insert into user_profile select ('00000000-0000-0000-0000-0000000000'||lpad(i::text,2,'0'))::uuid, r||'@x.test', true, 'user', '[]'::jsonb
 from unnest(array['caregiver','home_overseer','executive_director','app_manager','office_manager','compliance_manager','home_director','accounting_manager','home_admin','placement_agent']) with ordinality as a(r,i);
insert into user_profile values ('00000000-0000-0000-0000-000000000099','inactive@x.test',false,'user','[]');
insert into functional_assignment select email, split_part(email,'@',1) from user_profile where id<>'00000000-0000-0000-0000-000000000099';
insert into functional_assignment values ('inactive@x.test','executive_director');
-- home_admin (09) approves home A only
insert into user_facility_access values ('00000000-0000-0000-0000-000000000009','home_admin@x.test','aaaaaaaa-0000-0000-0000-000000000001');
insert into timecard(facility_id,staff_id,note) values ('aaaaaaaa-0000-0000-0000-000000000001',gen_random_uuid(),'r'),('aaaaaaaa-0000-0000-0000-000000000002',gen_random_uuid(),'r');
\i supabase/migrations/20261222090000_timecard_role_gate.sql
create temp table res(who text, what text, n int);
grant all on res to authenticated;
do $$ declare u record; n int; begin
 for u in select id, split_part(email,'@',1) w from user_profile order by id loop
  perform set_config('request.jwt.claims', json_build_object('sub',u.id)::text, false);
  set local role authenticated;
  select count(*) into n from timecard; insert into res values (u.w,'read',n);
  begin insert into timecard(facility_id,note) values ('aaaaaaaa-0000-0000-0000-000000000001','n'); insert into res values (u.w,'insA',1);
  exception when others then insert into res values (u.w,'insA',0); end;
  begin insert into timecard(facility_id,note) values ('aaaaaaaa-0000-0000-0000-000000000002','n'); insert into res values (u.w,'insB',1);
  exception when others then insert into res values (u.w,'insB',0); end;
  with q as (update timecard set note='u' where note='r' returning 1) select count(*) into n from q; insert into res values (u.w,'upd',n);
  reset role;
 end loop; end $$;
select who, string_agg(what||'='||n, ' ' order by what) from res group by who order by who;
