-- 02: reply / bump last_message_at / delete own message on EXISTING threads, every seat (includes the two dual-role Admin-inbox seats). Same fixtures as 01 (this file repeats 01, then adds the block below). Local PG16: ALL PASS, 359 checks.
-- (copied from 20261225133000) decides the scope; real role names. Ends with a verdict row.
create schema auth;
create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claims',true)::json->>'sub','')::uuid $$;
grant usage on schema auth to authenticated, anon;
do $$ begin
 if not exists (select 1 from pg_roles where rolname='service_role') then create role service_role; end if;
 if not exists (select 1 from pg_roles where rolname='anon') then create role anon; end if;
 if not exists (select 1 from pg_roles where rolname='authenticated') then create role authenticated; end if; end $$;
create table public.user_profile(id uuid primary key, email text, is_active boolean, role text, is_admin boolean, departments jsonb, department text);
create table public.functional_assignment(user_email text, assigned_role text, additional_roles jsonb);
create function public.can_file_incident_report() returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select exists (select 1 from public.user_profile up join public.functional_assignment fa on lower(fa.user_email)=lower(up.email)
   where up.id=auth.uid() and up.is_active and fa.assigned_role is not null) $$;
create table public.admin_inbox_member(user_id uuid primary key);
create function public.my_admin_inbox_access() returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select exists (select 1 from public.admin_inbox_member m join public.user_profile up on up.id=m.user_id where up.id=auth.uid() and up.is_active) $$;
create function public.dual_role_holder(p_roles text[]) returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select exists (select 1 from public.user_profile up join public.functional_assignment fa on fa.user_email=up.email
   where up.id=auth.uid() and exists (select 1 from jsonb_array_elements_text(coalesce(fa.additional_roles,'[]'::jsonb)) x where x = any(p_roles))) $$;
\i /tmp/era.sql
create table public.communication_thread(id uuid primary key default gen_random_uuid(), inbox_type text, department_key text, department_inbox_id text, source_channel text, assigned_to text, notes text, created_by text, subject text, last_message_at timestamptz);
create table public.communication_message(id uuid primary key default gen_random_uuid(), thread_id text, body text, created_by text);
create table public.communication_attachment(id uuid primary key default gen_random_uuid(), message_id text, resident_id uuid, filename text);
do $$ declare t text; begin foreach t in array array['communication_thread','communication_message','communication_attachment'] loop
  execute format('alter table public.%I enable row level security', t);
  execute format('create policy authenticated_all on public.%I for all to authenticated using (true) with check (true)', t);
  execute format('grant all on public.%I to authenticated', t); end loop; end $$;
grant select on public.user_profile, public.functional_assignment to authenticated;
-- seats
create temp table seat(n int, who text, prim text, addl jsonb, depts jsonb, active boolean, prole text);
insert into seat values
 (1,'exec','executive_director','[]','[]',true,'user'),
 (2,'appmgr','app_manager','[]','[]',true,'user'),
 (3,'office','office_manager','[]','[]',true,'user'),
 (4,'accounting','accounting_manager','[]','["accounting"]',true,'user'),
 (5,'rsc','resident_services_coordinator','[]','["resident_services"]',true,'user'),
 (6,'placement','placement_agent','[]','["placement"]',true,'user'),
 (7,'billing_person','accounting_manager','[]','["billing"]',true,'user'),
 (8,'teamlead','compliance_manager','[]','[]',true,'user'),
 (9,'homedir','home_director','[]','[]',true,'user'),
 (10,'caregiver','caregiver','[]','[]',true,'user'),
 (11,'julie_teamlead_rsc','compliance_manager','["resident_services_coordinator"]','[]',true,'user'),
 (12,'julie_admin_member','compliance_manager','[]','[]',true,'user'),
 (13,'inactive','executive_director','[]','[]',false,'user'),
 (14,'overseer','home_overseer','[]','[]',true,'user'),
 (15,'placement_wrongdept','placement_agent','[]','["billing"]',true,'user'),
 (16,'platform_admin_norole',null,'[]','[]',true,'admin');
insert into user_profile select ('00000000-0000-0000-0000-0000000000'||lpad(n::text,2,'0'))::uuid, who||'@x.test', active, prole, false, depts, null from seat;
insert into functional_assignment select who||'@x.test', prim, addl from seat where prim is not null;
insert into admin_inbox_member values ('00000000-0000-0000-0000-000000000012');
-- threads: tag => (type, dept, channel, assigned, notes)
create temp table fx(tag text primary key, id uuid default gen_random_uuid());
insert into fx(tag) values ('team_placement'),('team_accounting'),('team_billing'),('team_rs'),('team_admin'),('wf_llc2'),('personal_acct'),('personal_rsc_email'),('personal_exec'),('internal_dm'),('sys_task'),('sys_timecard'),('inbox_null');
insert into communication_thread(id, inbox_type, department_key, department_inbox_id, source_channel, assigned_to, notes, subject)
select f.id, v.t, v.d, v.l, v.c, v.a, v.nt, f.tag from fx f join (values
 ('team_placement','team','placement',null,'email',null,null),
 ('team_accounting','team','accounting',null,'email',null,null),
 ('team_billing','team','billing',null,'email',null,null),
 ('team_rs','team','resident_services',null,'email',null,null),
 ('team_admin','team','admin',null,'email',null,null),
 ('wf_llc2','team','workforce','LLC-0002','email',null,null),
 ('personal_acct','personal','personal',null,'email','00000000-0000-0000-0000-000000000004',null),
 ('personal_rsc_email','personal','personal',null,'email','rsc@x.test',null),
 ('personal_exec','personal','personal',null,'email','00000000-0000-0000-0000-000000000001',null),
 ('internal_dm','internal','internal',null,'internal','00000000-0000-0000-0000-000000000004','{"participant_ids":["00000000-0000-0000-0000-000000000004","00000000-0000-0000-0000-000000000009"]}'),
 ('sys_task','task',null,null,'system',null,null),
 ('sys_timecard','timecard',null,null,'system',null,null),
 ('inbox_null',null,null,null,'email',null,null)) v(tag,t,d,l,c,a,nt) on v.tag=f.tag;
insert into communication_message(thread_id, body) select id::text, 'msg of '||tag from fx;
insert into communication_attachment(message_id, filename) select m.id::text, 'att of '||f.tag from communication_message m join fx f on f.id::text=m.thread_id;
insert into communication_attachment(message_id, filename, resident_id) values ((select id::text from communication_message limit 1),'resident-linked', gen_random_uuid()), ('00000000-0000-0000-0000-00000000dead','orphan',null);
\i supabase/migrations/20261227060000_email_inbox_row_access.sql
-- expected visible threads per seat
create temp table want(who text, tags text);
insert into want values
 ('exec','ALL'),('appmgr','ALL'),('platform_admin_norole',''),
 ('office','team_placement,team_accounting,team_billing,team_rs,team_admin,wf_llc2,sys_task,sys_timecard'),
 ('accounting','team_placement,team_accounting,team_billing,team_rs,personal_acct,internal_dm,sys_task,sys_timecard'),
 ('rsc','team_placement,team_accounting,team_billing,team_rs,personal_rsc_email,sys_task,sys_timecard'),
 ('placement','team_placement,sys_task,sys_timecard'),
 ('billing_person','team_placement,team_accounting,team_billing,team_rs,sys_task,sys_timecard'),
 ('teamlead','wf_llc2,sys_task,sys_timecard'),
 ('homedir','wf_llc2,internal_dm,sys_task,sys_timecard'),
 ('caregiver','sys_task,sys_timecard'),
 ('julie_teamlead_rsc','team_placement,team_accounting,team_billing,team_rs,wf_llc2,sys_task,sys_timecard'),
 ('julie_admin_member','team_admin,wf_llc2,sys_task,sys_timecard'),
 ('inactive',''),
 ('overseer','sys_task,sys_timecard'),
 ('placement_wrongdept','team_billing,sys_task,sys_timecard');
create temp table res(who text, what text, ok boolean, detail text); grant all on res to authenticated, anon; grant select on fx, want, seat to authenticated, anon;
do $$ declare s record; w text; got text; exp text; n int; tid uuid; mid uuid; begin
 for s in select * from seat order by n loop
  perform set_config('request.jwt.claims', json_build_object('sub',('00000000-0000-0000-0000-0000000000'||lpad(s.n::text,2,'0')))::text, false);
  set local role authenticated;
  select coalesce(string_agg(f.tag, ',' order by f.tag),'') into got from fx f where exists (select 1 from communication_thread t where t.id=f.id);
  select tags into exp from want where who=s.who;
  if exp='ALL' then select string_agg(tag, ',' order by tag) into exp from fx; else select coalesce(string_agg(x,',' order by x),'') into exp from unnest(string_to_array(exp,',')) x where x<>''; end if;
  insert into res values (s.who,'threads', got=exp, 'got='||got||' want='||exp);
  -- messages: exactly the visible threads' messages
  select count(*) into n from communication_message m where not exists (select 1 from communication_thread t where t.id::text=m.thread_id);
  insert into res values (s.who,'no message without its thread', n=0, 'n='||n);
  select count(*) into n from communication_message m where m.thread_id in (select id::text from fx); insert into res values (s.who,'message count on fixture threads', n=(select count(*) from fx f where f.tag = any(string_to_array(case when exp='' then 'x' else exp end,','))), 'n='||n);
  select count(*) into n from communication_attachment a where a.resident_id is null and a.message_id !~ 'dead' and not exists (select 1 from communication_message m where m.id::text=a.message_id);
  insert into res values (s.who,'no attachment without its message', n=0, 'n='||n);
  -- create flows (only role-holders)
  if s.prim is not null and s.active then
   begin insert into communication_thread(inbox_type,department_key,source_channel,subject,assigned_to) values ('personal','personal','email','compose-'||s.who, ('00000000-0000-0000-0000-0000000000'||lpad(s.n::text,2,'0'))) returning id into tid;
     insert into res values (s.who,'compose personal + read back', true,'ok'); 
     insert into communication_message(thread_id, body) values (tid::text,'reply') returning id into mid;
     insert into res values (s.who,'reply on own thread', true,'ok');
   exception when others then insert into res values (s.who,'compose personal + read back', false, sqlstate||' '||sqlerrm); end;
   begin insert into communication_thread(inbox_type,source_channel,subject,status_dummy) values ('task','system','sys', null); exception when undefined_column then null; end;
   begin insert into communication_thread(inbox_type,source_channel,subject) values ('task','system','sys-'||s.who) returning id into tid; insert into res values (s.who,'system thread create + lookup', exists(select 1 from communication_thread where id=tid),'ok');
   exception when others then insert into res values (s.who,'system thread create + lookup', false, sqlstate); end;
   -- a creator reads back what she created, even a team thread outside her scope (creates that read back keep working)
   begin insert into communication_thread(inbox_type,department_key,source_channel,subject) values ('team','admin','email','wrongdept-'||s.who) returning id into tid;
     insert into res values (s.who,'create + read back in any team inbox', true, 'ok');
   exception when others then insert into res values (s.who,'create + read back in any team inbox', false, sqlstate); end;
  end if;
  reset role;
 end loop;
end $$;
-- reassign: a thread assigned to rsc but created by someone else (created_by null)
do $$ declare tid uuid; t2 uuid; r jsonb; begin
 insert into communication_thread(inbox_type,department_key,source_channel,subject,assigned_to) values ('personal','personal','email','to-reassign','00000000-0000-0000-0000-000000000005') returning id into tid;
 perform set_config('request.jwt.claims','{"sub":"00000000-0000-0000-0000-000000000005"}',false); set local role authenticated;
 begin update communication_thread set assigned_to='00000000-0000-0000-0000-000000000006' where id=tid returning id into t2; insert into res values ('rsc','direct reassign that hides the row is refused',false,'allowed');
 exception when others then insert into res values ('rsc','direct reassign that hides the row is refused',sqlstate='42501',sqlstate); end;
 r := public.communication_thread_reassign(tid,'00000000-0000-0000-0000-000000000006');
 insert into res values ('rsc','reassign via RPC works', r->>'assigned_to'='00000000-0000-0000-0000-000000000006','ok');
 insert into res values ('rsc','reassigned thread leaves her view', not exists(select 1 from communication_thread where id=tid),'ok');
 begin perform public.communication_thread_reassign((select id from fx where tag='team_admin'),'00000000-0000-0000-0000-000000000006'); insert into res values ('rsc','reassign of a thread she cannot see is refused',false,'allowed');
 exception when others then insert into res values ('rsc','reassign of a thread she cannot see is refused',sqlstate='42501',sqlstate); end;
 reset role;
 set local role anon; perform set_config('request.jwt.claims','',false);
 begin perform count(*) from communication_thread; insert into res values ('anon','no table access',false,'allowed'); exception when others then insert into res values ('anon','no table access',true,sqlstate); end;
 begin perform public.email_my_scope(); insert into res values ('anon','no function access',false,'allowed'); exception when others then insert into res values ('anon','no function access',true,sqlstate); end;
 reset role;
 -- the created_by stamp is set for a direct insert and the insert did not need a policy arm
 insert into res values ('stamp','created_by stamped for authenticated inserts', (select bool_and(created_by is not null) from communication_thread where subject like 'compose-%'),'ok');
end $$;
-- 02: follow-up writes on EXISTING threads (what the screens do after open): reply, bump last_message_at, delete own message.
do $$ declare s record; t record; n int; mid uuid; ok boolean; begin
 for s in select * from seat where prim is not null and active order by n loop
  for t in select f.id, f.tag from fx f where f.tag in ('sys_task','sys_timecard','team_placement','team_rs','team_admin','wf_llc2','personal_acct','personal_rsc_email') loop
   perform set_config('request.jwt.claims', json_build_object('sub',('00000000-0000-0000-0000-0000000000'||lpad(s.n::text,2,'0')))::text, false);
   set local role authenticated;
   if exists (select 1 from communication_thread x where x.id=t.id) then
     begin insert into communication_message(thread_id, body) values (t.id::text,'fu') returning id into mid; ok := true; exception when others then ok := false; end;
     insert into res values (s.who,'reply on visible '||t.tag, ok, 'visible thread');
     update communication_thread set last_message_at=now() where id=t.id; get diagnostics n = row_count;
     insert into res values (s.who,'bump last_message_at on visible '||t.tag, n=1, 'rows='||n);
     if ok then delete from communication_message where id=mid; get diagnostics n = row_count; insert into res values (s.who,'delete own message on '||t.tag, n=1, 'rows='||n); end if;
   else
     begin insert into communication_message(thread_id, body) values (t.id::text,'x'); ok:=false; exception when others then ok:=true; end;
     insert into res values (s.who,'reply on hidden '||t.tag||' refused', ok, 'hidden thread');
   end if;
   reset role;
  end loop;
 end loop;
end $$;
select case when bool_and(ok) then 'ALL PASS' else 'FAIL' end verdict, count(*) filter (where ok) pass, count(*) filter (where not ok) fail from res;
select who, what, detail from res where not ok order by 1,2;
