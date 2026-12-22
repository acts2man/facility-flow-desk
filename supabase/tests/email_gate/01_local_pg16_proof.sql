create schema auth;
create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claims',true)::json->>'sub','')::uuid $$;
grant usage on schema auth to authenticated;
do $$ begin if not exists (select 1 from pg_roles where rolname=$q$service_role$q$) then create role service_role; end if; end $$;
create table public.user_profile(id uuid primary key, email text, is_active boolean);
create table public.functional_assignment(user_email text, assigned_role text);
create function public.can_file_incident_report() returns boolean language sql stable security definer as $$
  select exists (select 1 from public.user_profile up join public.functional_assignment fa on lower(fa.user_email)=lower(up.email)
  where up.id=auth.uid() and up.is_active and fa.assigned_role is not null) $$;
create table public.communication_thread(id serial primary key, note text);
create table public.communication_message(id serial primary key, note text);
create table public.communication_attachment(id serial primary key, note text);
create table public.communication_contact(id serial primary key, note text);
do $$ declare r record; begin for r in select * from (values ('communication_thread','authenticated_all'),('communication_message','authenticated_all'),('communication_attachment','authenticated_all'),('communication_contact','authenticated_all')) v(t,p) loop
 execute format('alter table public.%I enable row level security', r.t);
 execute format('create policy %I on public.%I for all to authenticated using (true) with check (true)', r.p, r.t);
 execute format('grant all on public.%I to authenticated', r.t);
 execute format('insert into public.%I default values', r.t);
 end loop; end $$;
grant select on public.user_profile, public.functional_assignment to authenticated; grant usage on all sequences in schema public to authenticated;
insert into user_profile values ('00000000-0000-0000-0000-000000000001','caregiver@x.test',true),('00000000-0000-0000-0000-000000000002','executive_director@x.test',true),('00000000-0000-0000-0000-000000000003','inactive@x.test',false),('00000000-0000-0000-0000-000000000004','norole@x.test',true);
insert into functional_assignment values ('caregiver@x.test','caregiver'),('executive_director@x.test','executive_director'),('inactive@x.test','executive_director');
\i supabase/migrations/20261222152500_email_tables_role_gate.sql
create temp table res(who text, what text, n int); grant all on res to authenticated;
do $$ declare u record; n int; r record; begin
 for u in select id, split_part(email,'@',1) w from user_profile order by id loop
  perform set_config('request.jwt.claims', json_build_object('sub',u.id)::text, false);
  set local role authenticated;
  for r in select * from (values ('communication_thread'),('communication_message'),('communication_attachment'),('communication_contact')) v(t) loop
   execute format('select count(*) from public.%I', r.t) into n; insert into res values (u.w,'read',n);
   begin execute format('insert into public.%I(note) values (''x'')', r.t); insert into res values (u.w,'write_ok',1); exception when others then insert into res values (u.w,'write_ok',0); end;
  end loop;
  reset role;
 end loop; end $$;
select who, 'tables='||(select count(distinct 1) from res)||' reads_total='||sum(n) filter (where what='read')||' writes_ok='||sum(n) filter (where what='write_ok')||' writes_blocked='||count(*) filter (where what='write_ok' and n=0) from res group by who order by who;
