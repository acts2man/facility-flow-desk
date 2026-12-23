create schema auth;
create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claims',true)::json->>'sub','')::uuid $$;
grant usage on schema auth to authenticated;
do $$ begin if not exists (select 1 from pg_roles where rolname=$q$service_role$q$) then create role service_role; end if; end $$;
create table public.user_profile(id uuid primary key, email text, is_active boolean);
create table public.functional_assignment(user_email text, assigned_role text);
create function public.can_file_incident_report() returns boolean language sql stable security definer as $$
  select exists (select 1 from public.user_profile up join public.functional_assignment fa on lower(fa.user_email)=lower(up.email)
  where up.id=auth.uid() and up.is_active and fa.assigned_role is not null) $$;
create table public.system_alert(id serial primary key, title text);
create table public.activity_log(id serial primary key, note text);
create table public.task_reassignment_request(id serial primary key, note text);
do $$ declare t text; p text; begin
 foreach t in array array['system_alert','activity_log','task_reassignment_request'] loop
  p := case t when 'system_alert' then 'authenticated_all' when 'activity_log' then 'activity_log_all' else 'task_reassignment_request_authenticated_all' end;
  execute format('alter table public.%I enable row level security', t);
  execute format('create policy %I on public.%I for all to authenticated using (true) with check (true)', p, t);
  execute format('grant all on public.%I to authenticated', t);
  execute format('insert into public.%I default values', t);
 end loop; end $$;
grant select on public.user_profile, public.functional_assignment to authenticated; grant usage on all sequences in schema public to authenticated;
insert into user_profile values ('00000000-0000-0000-0000-000000000001','caregiver@x.test',true),('00000000-0000-0000-0000-000000000002','executive_director@x.test',true),('00000000-0000-0000-0000-000000000003','inactive@x.test',false),('00000000-0000-0000-0000-000000000004','norole@x.test',true);
insert into functional_assignment values ('caregiver@x.test','caregiver'),('executive_director@x.test','executive_director'),('inactive@x.test','executive_director');
\i supabase/migrations/20261222131500_alerts_activity_reassign_role_gate.sql
create temp table res(who text, what text, n int); grant all on res to authenticated;
do $$ declare u record; n int; begin
 for u in select id, split_part(email,'@',1) w from user_profile order by id loop
  perform set_config('request.jwt.claims', json_build_object('sub',u.id)::text, false);
  set local role authenticated;
  select count(*) into n from system_alert; insert into res values (u.w,'alert_read',n);
  select count(*) into n from activity_log; insert into res values (u.w,'log_read',n);
  select count(*) into n from task_reassignment_request; insert into res values (u.w,'reassign_read',n);
  begin insert into system_alert(title) values ('x'); insert into res values (u.w,'alert_write',1); exception when others then insert into res values (u.w,'alert_write',0); end;
  begin insert into activity_log(note) values ('x'); insert into res values (u.w,'log_write',1); exception when others then insert into res values (u.w,'log_write',0); end;
  begin insert into task_reassignment_request(note) values ('x'); insert into res values (u.w,'reassign_write',1); exception when others then insert into res values (u.w,'reassign_write',0); end;
  reset role;
 end loop; end $$;
select who, string_agg(what||'='||n, ' ' order by what) from res group by who order by who;
