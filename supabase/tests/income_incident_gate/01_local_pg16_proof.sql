create schema auth;
create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claims',true)::json->>'sub','')::uuid $$;
grant usage on schema auth to authenticated;
create role service_role;
create table public.user_profile(id uuid primary key, email text, is_active boolean);
create table public.functional_assignment(user_email text, assigned_role text);
create function public.can_open_resident_records() returns boolean language sql stable security definer as $$
 select exists(select 1 from user_profile up join functional_assignment fa on fa.user_email=up.email where up.id=auth.uid() and up.is_active and fa.assigned_role in ('compliance_manager','home_director','resident_services_coordinator','executive_director','app_manager','accounting_manager')) $$;
do $$ declare t text; begin foreach t in array array['income_pathway','income_pathway_step','incident_report'] loop
 execute format('create table public.%I(id uuid default gen_random_uuid() primary key, note text)', t);
 execute format('alter table public.%I enable row level security', t);
 execute format('create policy %I on public.%I for all to authenticated using (true) with check (true)', case when t='incident_report' then 'incident_report_authenticated_all' else 'authenticated_all' end, t);
 execute format('grant all on public.%I to authenticated', t);
 execute format('insert into public.%I(note) values (''r'')', t); end loop; end $$;
grant select on public.user_profile, public.functional_assignment to authenticated;
insert into user_profile select ('00000000-0000-0000-0000-0000000000'||lpad(i::text,2,'0'))::uuid, r||'@x.test', true
 from unnest(array['accounting_manager','executive_director','app_manager','office_manager','home_director','compliance_manager','resident_services_coordinator','placement_agent','caregiver','home_overseer']) with ordinality as a(r,i);
insert into user_profile values ('00000000-0000-0000-0000-000000000099','inactive@x.test',false);
insert into functional_assignment select email, split_part(email,'@',1) from user_profile where id <> '00000000-0000-0000-0000-000000000099';
insert into functional_assignment values ('inactive@x.test','executive_director');
\i supabase/migrations/20261217050000_income_pathway_incident_role_gate.sql
create temp table res(who text, tbl text, op text, n int);
grant all on res to authenticated;
do $$ declare u record; t text; n int; begin
 for u in select id, split_part(email,'@',1) w from user_profile order by id loop
  perform set_config('request.jwt.claims', json_build_object('sub',u.id)::text, false);
  set local role authenticated;
  foreach t in array array['income_pathway','income_pathway_step','incident_report'] loop
   execute format('select count(*) from public.%I', t) into n; insert into res values (u.w,t,'read',n);
   begin execute format('insert into public.%I(note) values (''n'')', t); insert into res values (u.w,t,'insert',1);
   exception when others then insert into res values (u.w,t,'insert',0); end;
   execute format('with q as (update public.%I set note=''u'' where note=''r'' returning 1) select count(*) from q', t) into n; insert into res values (u.w,t,'update',n);
  end loop;
  reset role;
 end loop; end $$;
select who, string_agg(tbl||':'||op||'='||n, ' ' order by tbl, op) from res where n>0 group by who order by who;
