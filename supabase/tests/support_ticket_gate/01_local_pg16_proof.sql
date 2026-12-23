create schema auth;
create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claims',true)::json->>'sub','')::uuid $$;
grant usage on schema auth to authenticated;
do $$ begin if not exists (select 1 from pg_roles where rolname=$q$service_role$q$) then create role service_role; end if; end $$;
create table public.user_profile(id uuid primary key, email text, is_active boolean);
create table public.functional_assignment(user_email text, assigned_role text);
create function public.support_can_access_internal_notes() returns boolean language sql stable as $$ select false $$;
create table public.support_ticket(id uuid primary key default gen_random_uuid(), reporter_id uuid, assigned_to uuid, subject text);
create table public.ticket_message(id uuid primary key default gen_random_uuid(), ticket_id uuid, body text);
create table public.ticket_attachment(id uuid primary key default gen_random_uuid(), ticket_id uuid, name text);
do $$ declare t text; begin foreach t in array array['support_ticket','ticket_message','ticket_attachment'] loop
 execute format('alter table public.%I enable row level security', t);
 execute format('create policy authenticated_all on public.%I for all to authenticated using (true) with check (true)', t);
 execute format('grant all on public.%I to authenticated', t); end loop; end $$;
grant select on public.user_profile, public.functional_assignment to authenticated;
insert into user_profile select ('00000000-0000-0000-0000-0000000000'||lpad(i::text,2,'0'))::uuid, r||'@x.test', true
 from unnest(array['caregiver','home_overseer','executive_director','app_manager','office_manager','it_department','placement_agent','accounting_manager']) with ordinality as a(r,i);
insert into user_profile values ('00000000-0000-0000-0000-000000000099','inactive@x.test',false);
insert into functional_assignment select email, split_part(email,'@',1) from user_profile where id <> '00000000-0000-0000-0000-000000000099';
insert into functional_assignment values ('inactive@x.test','executive_director');
-- ticket 1 filed by caregiver (01); ticket 2 filed by overseer (02) and assigned to placement_agent (07)
insert into support_ticket(id,reporter_id,assigned_to,subject) values
 ('11111111-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000001',null,'a'),
 ('11111111-0000-0000-0000-000000000002','00000000-0000-0000-0000-000000000002','00000000-0000-0000-0000-000000000007','b');
insert into ticket_message(ticket_id,body) select id,'m' from support_ticket;
insert into ticket_attachment(ticket_id,name) select id,'f' from support_ticket;
\i supabase/migrations/20261222080000_support_ticket_role_gate.sql
create temp table res(who text, what text, n int);
grant all on res to authenticated;
do $$ declare u record; n int; begin
 for u in select id, split_part(email,'@',1) w from user_profile order by id loop
  perform set_config('request.jwt.claims', json_build_object('sub',u.id)::text, false);
  set local role authenticated;
  select count(*) into n from support_ticket; insert into res values (u.w,'tickets',n);
  select count(*) into n from ticket_message; insert into res values (u.w,'messages',n);
  select count(*) into n from ticket_attachment; insert into res values (u.w,'attach',n);
  begin insert into support_ticket(reporter_id,subject) values (u.id,'own'); insert into res values (u.w,'file_own',1);
  exception when others then insert into res values (u.w,'file_own',0); end;
  begin insert into support_ticket(reporter_id,subject) values ('00000000-0000-0000-0000-000000000001','forged'); insert into res values (u.w,'file_forged',1);
  exception when others then insert into res values (u.w,'file_forged',0); end;
  begin insert into ticket_message(ticket_id,body) values ('11111111-0000-0000-0000-000000000001','x'); insert into res values (u.w,'msg_on_t1',1);
  exception when others then insert into res values (u.w,'msg_on_t1',0); end;
  reset role;
 end loop; end $$;
select who, string_agg(what||'='||n, ' ' order by what) from res group by who order by who;
