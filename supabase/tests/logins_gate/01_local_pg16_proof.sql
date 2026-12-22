create schema auth;
create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claims',true)::json->>'sub','')::uuid $$;
create function auth.jwt() returns jsonb language sql stable as $$ select current_setting('request.jwt.claims',true)::jsonb $$;
grant usage on schema auth to authenticated;
do $$ begin if not exists (select 1 from pg_roles where rolname=$q$service_role$q$) then create role service_role; end if; end $$;
create table public.user_profile(id uuid primary key, email text, is_active boolean);
create table public.functional_assignment(user_email text, assigned_role text);
create function public.can_file_incident_report() returns boolean language sql stable security definer as $$
  select exists (select 1 from public.user_profile up join public.functional_assignment fa on lower(fa.user_email)=lower(up.email)
  where up.id=auth.uid() and up.is_active and fa.assigned_role is not null) $$;
do $$ declare t text; begin foreach t in array array['user_profile','functional_assignment'] loop
  execute format('alter table public.%I enable row level security', t);
  execute format('create policy authenticated_all on public.%I for all to authenticated using (true) with check (true)', t);
  execute format('grant all on public.%I to authenticated', t); end loop; end $$;
insert into user_profile values ('00000000-0000-0000-0000-000000000001','caregiver@x.test',true),('00000000-0000-0000-0000-000000000002','executive_director@x.test',true),('00000000-0000-0000-0000-000000000003','inactive@x.test',false),('00000000-0000-0000-0000-000000000004','norole@x.test',true);
insert into functional_assignment values ('caregiver@x.test','caregiver'),('executive_director@x.test','executive_director'),('inactive@x.test','executive_director');
\i supabase/migrations/20261222134700_logins_roles_read_gate.sql
create temp table res(who text, what text, n int); grant all on res to authenticated;
do $$ declare u record; n int; begin
 for u in select id, email, split_part(email,'@',1) w from user_profile order by id loop
  perform set_config('request.jwt.claims', json_build_object('sub',u.id,'email',u.email)::text, false);
  set local role authenticated;
  select count(*) into n from user_profile; insert into res values (u.w,'profiles_read',n);
  select count(*) into n from functional_assignment; insert into res values (u.w,'assign_read',n);
  select count(*) into n from user_profile where id=u.id; insert into res values (u.w,'own_profile',n);
  select count(*) into n from functional_assignment where lower(user_email)=lower(u.email); insert into res values (u.w,'own_assign',n);
  begin update user_profile set is_active=is_active where id<>u.id; get diagnostics n = row_count; insert into res values (u.w,'touch_others',n); exception when others then insert into res values (u.w,'touch_others',-1); end;
  begin insert into user_profile values (gen_random_uuid(),'forged@x.test',true); insert into res values (u.w,'insert_other',1); exception when others then insert into res values (u.w,'insert_other',0); end;
  reset role;
 end loop; end $$;
select who, string_agg(what||'='||n, ' ' order by what) from res group by who order by who;
