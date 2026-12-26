-- Local PG16 proof for 20261227050000_lead_read_write_roles.sql. Stub tables only; real role names.
create schema auth;
create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claims',true)::json->>'sub','')::uuid $$;
grant usage on schema auth to authenticated, anon;
do $$ begin if not exists (select 1 from pg_roles where rolname='service_role') then create role service_role; end if;
 if not exists (select 1 from pg_roles where rolname='anon') then create role anon; end if;
 if not exists (select 1 from pg_roles where rolname='authenticated') then create role authenticated; end if; end $$;
create table public.user_profile(id uuid primary key, email text, is_active boolean, role text, tab_access jsonb);
create table public.functional_assignment(user_email text, assigned_role text, additional_roles jsonb);
create function public.normalize_role(r text) returns text language sql immutable as $$
  select case lower(coalesce(r,'')) when 'executive' then 'executive_director' when 'director' then 'executive_director'
   when 'care_home_director' then 'home_director' when '' then null else lower(r) end $$;
create function public.support_can_access_internal_notes() returns boolean language sql stable as $$ select false $$;
create function public.can_access_pipeline() returns boolean language sql stable security definer set search_path = public, pg_temp as $f$
  select exists (select 1 from user_profile up left join functional_assignment fa on lower(fa.user_email) = lower(up.email)
     where up.id = auth.uid() and up.is_active and (
        normalize_role(fa.assigned_role) in ('app_manager','executive_director','office_manager','compliance_manager')
     or normalize_role(fa.assigned_role) in ('resident_services_coordinator','placement_agent')
     or coalesce(fa.additional_roles, '[]'::jsonb) ?| array['resident_services_coordinator','placement_agent']
     or coalesce(up.tab_access, '[]'::jsonb) ? 'Placement'
     or (fa.assigned_role is null and up.role = 'admin'))) $f$;
create function public.can_generate_lead_packet() returns boolean language sql stable security definer set search_path = public, pg_temp as $f$
  select public.can_access_pipeline() or exists (select 1 from public.user_profile up join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
     where up.id = auth.uid() and up.is_active and public.normalize_role(fa.assigned_role) in ('accounting_manager','home_director','home_overseer')) $f$;
create table public.lead(id serial primary key, note text);
alter table public.lead enable row level security;
create policy authenticated_all on public.lead for all to authenticated using (true) with check (true);
grant all on public.lead to authenticated; grant usage on all sequences in schema public to authenticated;
grant select on public.user_profile, public.functional_assignment to authenticated;
insert into lead(note) values ('a'),('b');
-- seats: who, primary role, additional, active, platform role, tab grant
create temp table seat(n int, who text, prim text, addl jsonb, active boolean, prole text, tab jsonb, exp_read boolean, exp_write boolean, exp_manage boolean);
insert into seat values
 (1,'placement','placement_agent','[]',true,'user','[]',true,true,false),
 (2,'rsc','resident_services_coordinator','[]',true,'user','[]',true,true,false),
 (3,'exec','executive_director','[]',true,'user','[]',true,true,true),
 (4,'appmgr','app_manager','[]',true,'user','[]',true,true,true),
 (5,'office','office_manager','[]',true,'user','[]',true,true,true),
 (6,'teamlead','compliance_manager','[]',true,'user','[]',true,false,false),
 (7,'homedir','home_director','[]',true,'user','[]',true,false,false),
 (8,'accounting','accounting_manager','[]',true,'user','[]',true,false,false),
 (9,'acct_backup_rsc','accounting_manager','["resident_services_coordinator","placement_agent"]',true,'user','[]',true,true,false),
 (10,'caregiver','caregiver','[]',true,'user','[]',false,false,false),
 (18,'home_admin','home_admin','[]',true,'user','[]',false,false,false),
 (11,'cg_backup_office','caregiver','["office_manager"]',true,'user','[]',true,true,true),
 (12,'cg_backup_it','caregiver','["it_department"]',true,'user','[]',false,false,true),
 (13,'inactive_exec','executive_director','[]',false,'user','[]',false,false,false),
 (14,'overseer','home_overseer','[]',true,'user','[]',true,false,false),
 (15,'cg_placement_tab','caregiver','[]',true,'user','["Placement"]',true,true,false),
 (16,'legacy_exec','executive','[]',true,'user','[]',true,true,false),
 (17,'legacy_chd','care_home_director','[]',true,'user','[]',true,false,false);
insert into user_profile select ('00000000-0000-0000-0000-0000000000'||lpad(n::text,2,'0'))::uuid, who||'@x.test', active, prole, tab from seat;
insert into functional_assignment select who||'@x.test', prim, addl from seat;
-- platform admin with no functional role, and a login with no role row
insert into user_profile values ('00000000-0000-0000-0000-000000000098','padmin@x.test',true,'admin','[]'),('00000000-0000-0000-0000-000000000099','norole@x.test',true,'user','[]');
\i supabase/migrations/20261227050000_lead_read_write_roles.sql
create temp table res(who text, what text, ok boolean, detail text); grant all on res to authenticated, anon;
do $$ declare s record; n int; rid int; m boolean; begin
 for s in select * from seat order by n loop
  perform set_config('request.jwt.claims', json_build_object('sub',('00000000-0000-0000-0000-0000000000'||lpad(s.n::text,2,'0')))::text, false);
  set local role authenticated;
  select count(*) into n from lead;
  insert into res values (s.who,'read', (n>0)=s.exp_read, 'rows='||n);
  begin insert into lead(note) values ('w-'||s.who) returning id into rid; insert into res values (s.who,'insert+returning', s.exp_write, 'id='||rid);
  exception when others then insert into res values (s.who,'insert+returning', not s.exp_write, sqlstate); end;
  update lead set note = note where id = 1; get diagnostics n = row_count;
  insert into res values (s.who,'update', (n=1)=s.exp_write, 'rows='||n);
  delete from lead where note = 'w-'||s.who; get diagnostics n = row_count;
  insert into res values (s.who,'delete own', (n=1)=s.exp_write, 'rows='||n);
  select public.can_manage_support_tickets() into m;
  insert into res values (s.who,'manage_tickets', m=s.exp_manage, m::text);
  reset role;
 end loop;
 -- platform admin with no functional role: read + write (kept from the pipeline gate)
 perform set_config('request.jwt.claims','{"sub":"00000000-0000-0000-0000-000000000098"}',false); set local role authenticated;
 select count(*) into n from lead; insert into res values ('padmin','read',n>0,'rows='||n);
 begin insert into lead(note) values ('pa') returning id into rid; insert into res values ('padmin','insert',true,'ok'); exception when others then insert into res values ('padmin','insert',false,sqlstate); end; reset role;
 perform set_config('request.jwt.claims','{"sub":"00000000-0000-0000-0000-000000000099"}',false); set local role authenticated;
 select count(*) into n from lead; insert into res values ('norole','read',n=0,'rows='||n);
 begin insert into lead(note) values ('nr'); insert into res values ('norole','insert',false,'inserted'); exception when others then insert into res values ('norole','insert',true,sqlstate); end; reset role;
 perform set_config('request.jwt.claims','', false); set local role anon;
 begin select count(*) into n from lead; insert into res values ('anon','read',n=0,'rows='||n); exception when others then insert into res values ('anon','read',true,sqlstate); end; reset role;
 begin set local role anon; perform public.can_read_leads(); insert into res values ('anon','execute can_read_leads',false,'allowed'); exception when others then insert into res values ('anon','execute can_read_leads',true,sqlstate); end; reset role;
end $$;
select case when bool_and(ok) then 'ALL PASS' else 'FAIL' end as verdict, count(*) filter (where ok) as pass, count(*) filter (where not ok) as fail from res;
select who, what, detail from res where not ok;
select p.polname, p.polcmd from pg_policy p where p.polrelid='public.lead'::regclass order by 1;
