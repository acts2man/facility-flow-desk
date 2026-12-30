-- Local PG16 proof (run from the repo root as postgres on a throwaway cluster): stubs the helpers from #2033 and asserts the triggers, roster, launch, sign-off and cancel rules. Ends with NOTICE ALL PROOF CHECKS PASSED.
create role anon nologin; create role authenticated nologin; create role service_role nologin;
create schema auth; create function auth.uid() returns uuid language sql as $$ select nullif(current_setting('test.uid',true),'')::uuid $$;
create table public.facility(id uuid primary key default gen_random_uuid(), llc_id text);
create table public.staff(id uuid primary key default gen_random_uuid(), first_name text, last_name text, role text, status text default 'active', contact_email text);
create table public.schedule_assignment(staff_id uuid, facility_id uuid, service_date date);
create table public.facility_licensing_visit(id uuid primary key default gen_random_uuid(), facility_id uuid, visit_date date, visit_agency text default 'licensing');
create table public.facility_licensing_deficiency(id uuid primary key default gen_random_uuid(), visit_id uuid, regulation_title text, section_cited text, deficiency_text text);
create table public.facility_visit_onsite_staff(visit_id uuid, staff_id uuid);
create table public.resident_hold_event(id uuid primary key default gen_random_uuid(), resident_id uuid, hold_reason text);
create table public.task(id uuid primary key default gen_random_uuid(), title text, description text, task_type text, source text, source_entity_type text, source_entity_id uuid, facility_id uuid, status text, priority text, due_date date, assigned_to uuid, acceptance_criteria text, last_activity_at timestamptz, closed_at timestamptz);
create table public.task_event(id uuid default gen_random_uuid(), task_id uuid, event text, actor_id uuid, detail text);
create function public.add_work_days(d date, n int) returns date language plpgsql as $$ declare i int:=0; r date:=d; begin while i<n loop r:=r+1; if extract(dow from r) not in (0,6) then i:=i+1; end if; end loop; return r; end $$;
create function public.facility_visit_task_owner(f uuid, r uuid) returns uuid language sql as $$ select '00000000-0000-0000-0000-0000000000aa'::uuid $$;
create function public.facility_visit_home_label(f uuid) returns text language sql as $$ select 'Home #1' $$;
create function public.facility_visit_staff_login_any(s uuid) returns uuid language sql as $$ select case when s = '00000000-0000-0000-0000-0000000000b1' then '00000000-0000-0000-0000-0000000000c1'::uuid end $$;
create function public.can_use_facility_visits(f uuid) returns boolean language sql as $$ select true $$;
create function public.effective_actor_uuid(u uuid) returns uuid language sql as $$ select u $$;
create function public.placement_resident_home(r uuid) returns table(facility_id uuid) language sql as $$ select '00000000-0000-0000-0000-0000000000f1'::uuid $$;
insert into public.facility values ('00000000-0000-0000-0000-0000000000f1','LLC-1');
insert into public.staff(id,first_name,last_name,role,contact_email) values
 ('00000000-0000-0000-0000-0000000000b1','Ana','Login','Caregiver','a@x.test'),
 ('00000000-0000-0000-0000-0000000000b2','Ben','Mail','Caregiver','b@x.test'),
 ('00000000-0000-0000-0000-0000000000b3','Dee','Lead','Team Lead',null),
 ('00000000-0000-0000-0000-0000000000b4','Far','Away','Caregiver',null);
\i supabase/migrations/20261230170000_citation_awol_trainings.sql
do $$
declare v uuid; d uuid; a uuid; n int; j jsonb; p record; tok text;
begin
  insert into facility_licensing_visit(id,facility_id,visit_date) values ('00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-0000000000f1', (now() at time zone 'America/Los_Angeles')::date) returning id into v;
  insert into schedule_assignment values ('00000000-0000-0000-0000-0000000000b1','00000000-0000-0000-0000-0000000000f1',current_date-20),
    ('00000000-0000-0000-0000-0000000000b2','00000000-0000-0000-0000-0000000000f1',current_date+10),
    ('00000000-0000-0000-0000-0000000000b3','00000000-0000-0000-0000-0000000000f1',current_date),
    ('00000000-0000-0000-0000-0000000000b4','00000000-0000-0000-0000-0000000000f1',current_date-90);
  insert into facility_licensing_deficiency(visit_id,regulation_title,deficiency_text) values (v,'Medication storage','Jane Doe was harmed') returning id into d;
  select count(*) into n from training_assignment where source_kind='citation'; assert n=1, 'citation makes one training';
  select * into p from training_assignment; assert p.topic='Medication storage', 'topic only regulation'; assert p.topic not ilike '%Jane%';
  assert p.launch_due = add_work_days((now() at time zone 'America/Los_Angeles')::date,3), 'launch due 3 bd';
  select count(*) into n from task where task_type='training_launch'; assert n=1, 'overseer task';
  assert not exists(select 1 from task where description ilike '%Jane%'), 'no resident in task';
  insert into resident_hold_event(resident_id,hold_reason) values (gen_random_uuid(),'emergency_room');
  select count(*) into n from training_assignment where source_kind='awol_hold'; assert n=0, 'ER hold no training';
  insert into resident_hold_event(resident_id,hold_reason) values (gen_random_uuid(),'awol_elopement');
  select count(*) into n from training_assignment where source_kind='awol_hold'; assert n=1, 'awol training';
  -- roster
  select id into a from training_assignment where source_kind='citation';
  perform set_config('test.uid','00000000-0000-0000-0000-0000000000aa',true);
  j := training_assignment_roster(a);
  assert jsonb_array_length(j)=2, 'roster: window staff only, no team lead, got '||jsonb_array_length(j)::text;
  -- launch
  perform training_assignment_launch(a,'video','https://v.test/x',null,null,null,array['00000000-0000-0000-0000-0000000000b1','00000000-0000-0000-0000-0000000000b2']::uuid[]);
  select count(*) into n from training_assignment_person where assignment_id=a; assert n=2;
  assert (select status from task where task_type='training_launch' and source_entity_id=a)='approved', 'launch task closed';
  select count(*) into n from task where task_type='training_complete'; assert n=1, 'only login person gets a task';
  assert (select complete_due from training_assignment where id=a)=add_work_days((now() at time zone 'America/Los_Angeles')::date,7);
  begin perform training_assignment_launch(a,'video','https://v.test/x',null,null,null,array[]::uuid[]); assert false,'relaunch'; exception when others then null; end;
  -- sign-off by token
  select token into tok from training_assignment_person where staff_id='00000000-0000-0000-0000-0000000000b2';
  assert training_by_token(tok) is not null;
  assert training_signoff_by_token(tok,'Ben Mail');
  assert (select completed_at from training_assignment_person where token=tok) is not null;
  assert not training_signoff_by_token('nope','x');
  -- crm complete by login person
  perform set_config('test.uid','00000000-0000-0000-0000-0000000000c1',true);
  perform training_my_complete((select id from training_assignment_person where user_id is not null),'Ana Login');
  assert (select status from training_assignment where id=a)='closed', 'all done closes';
  assert (select status from task where task_type='training_complete')='approved';
  -- delete cancels unlaunched
  insert into facility_licensing_deficiency(visit_id,regulation_title) values (v,'Other') returning id into d;
  delete from facility_licensing_deficiency where id=d;
  assert exists(select 1 from training_assignment where topic='Other' and status='cancelled'), 'delete cancels';
  raise notice 'ALL PROOF CHECKS PASSED';
end $$;
