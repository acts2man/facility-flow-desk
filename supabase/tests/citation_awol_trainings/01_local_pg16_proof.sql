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
create table public.resident(id uuid primary key, first_name text, last_name text);
insert into public.resident values ('00000000-0000-0000-0000-0000000000a1','Jane','Doe-Smith');
create table public.room(id uuid primary key default gen_random_uuid(), facility_id uuid);
create table public.bed(id uuid primary key default gen_random_uuid(), room_id uuid);
create table public.assignment(id uuid primary key default gen_random_uuid(), resident_id uuid, bed_id uuid, start_date date, end_date date);
create function public.placement_resident_home(r uuid) returns table(facility_id uuid) language sql as $$ select '00000000-0000-0000-0000-0000000000f1'::uuid $$;
insert into public.room values ('00000000-0000-0000-0000-0000000000d1','00000000-0000-0000-0000-0000000000f1');
insert into public.bed values ('00000000-0000-0000-0000-0000000000e1','00000000-0000-0000-0000-0000000000d1');
insert into public.assignment(resident_id,bed_id,start_date,end_date) values ('00000000-0000-0000-0000-0000000000a1','00000000-0000-0000-0000-0000000000e1','2026-01-01',null);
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
  insert into facility_licensing_deficiency(visit_id,regulation_title,section_cited,deficiency_text) values (v,'Medication storage Jane','87411(a)','Jane Doe was harmed') returning id into d;
  select count(*) into n from training_assignment where source_kind='citation'; assert n=1, 'citation makes one training';
  select * into p from training_assignment; assert p.topic='Title 22 section 87411(a)', 'topic only the regulation number: '||p.topic; assert p.topic not ilike '%Jane%';
  assert p.launch_due = add_work_days((now() at time zone 'America/Los_Angeles')::date,3), 'launch due 3 bd';
  select count(*) into n from task where task_type='training_launch'; assert n=1, 'overseer task';
  assert not exists(select 1 from task where description ilike '%Jane%'), 'no resident in task';
  insert into resident_hold_event(resident_id,hold_reason) values (gen_random_uuid(),'emergency_room');
  select count(*) into n from training_assignment where source_kind='awol_hold'; assert n=0, 'ER hold no training';
  insert into resident_hold_event(resident_id,hold_reason) values ('00000000-0000-0000-0000-0000000000a1','awol_elopement');
  select count(*) into n from training_assignment where source_kind='awol_hold'; assert n=1, 'awol training';
  insert into resident_hold_event(resident_id,hold_reason) values ('00000000-0000-0000-0000-0000000000a1','signed_out_self');
  select count(*) into n from training_assignment where source_kind='awol_hold'; assert n=2, 'signed out by self also trains';
  -- roster
  select id into a from training_assignment where source_kind='citation';
  perform set_config('test.uid','00000000-0000-0000-0000-0000000000aa',true);
  j := training_assignment_roster(a);
  assert jsonb_array_length(j)=2, 'roster: window staff only, no team lead, got '||jsonb_array_length(j)::text;
  -- launch: a title that names a resident of the home is refused
  begin perform training_assignment_launch(a,'video','https://v.test/x',null,null,null,array['00000000-0000-0000-0000-0000000000b1']::uuid[],null,'Medication storage after Jane'); assert false,'name in title'; exception when others then assert sqlerrm like 'The title or notes seem to name%', sqlerrm; end;
  begin perform training_assignment_launch(a,'video','https://v.test/x',null,'Doe-Smith fell',null,array['00000000-0000-0000-0000-0000000000b1']::uuid[],null,'Medication storage'); assert false,'name in notes'; exception when others then assert sqlerrm like 'The title or notes seem to name%', sqlerrm; end;
  begin perform training_assignment_launch(a,'video','https://v.test/x',null,null,null,array['00000000-0000-0000-0000-0000000000b1']::uuid[],'[{"q":"x","options":["a"],"answer":0}]'::jsonb); assert false,'bad quiz'; exception when others then assert sqlerrm like 'The test questions%', sqlerrm; end;
  perform training_assignment_launch(a,'video','https://v.test/x',null,null,null,array['00000000-0000-0000-0000-0000000000b1','00000000-0000-0000-0000-0000000000b2']::uuid[],
    '[{"q":"First step?","options":["Call 911","Wait"],"answer":0},{"q":"Who?","options":["Nurse","Nobody","Cook"],"answer":2},{"q":"Where?","options":["Door","Roof"],"answer":0}]'::jsonb,'Medication storage and counts');
  assert (select topic from training_assignment where id=a)='Medication storage and counts', 'confirmed title saved';
  select count(*) into n from training_assignment_person where assignment_id=a; assert n=2;
  assert (select status from task where task_type='training_launch' and source_entity_id=a)='approved', 'launch task closed';
  select count(*) into n from task where task_type='training_complete'; assert n=1, 'only login person gets a task';
  assert (select complete_due from training_assignment where id=a)=add_work_days((now() at time zone 'America/Los_Angeles')::date,7);
  begin perform training_assignment_launch(a,'video','https://v.test/x',null,null,null,array[]::uuid[],null); assert false,'relaunch'; exception when others then null; end;
  -- public page: no answers leak, first name only
  select token into tok from training_assignment_person where staff_id='00000000-0000-0000-0000-0000000000b2';
  j := training_by_token(tok);
  assert j->>'first_name'='Ben' and not (j ? 'last_name'), 'first name only';
  assert not (j::text like '%"answer"%'), 'answers hidden';
  assert not (j::text ilike '%Mail%'), 'no last name';
  assert training_by_token('nope') is null;
  -- expired link
  update training_assignment_person set token_expires_at = now() - interval '1 hour' where token=tok;
  assert training_by_token(tok) is null, 'expired shows nothing';
  assert training_signoff_by_token(tok,'Ben Mail',array[0,2,0])->>'code'='invalid', 'expired cannot sign';
  update training_assignment_person set token_expires_at = now() + interval '1 day' where token=tok;
  -- wrong answers, five attempts lock, then reset gives a new link
  assert training_signoff_by_token(tok,'Ben Mail',array[1,1,1])->>'code'='failed';
  assert (training_signoff_by_token(tok,'Ben Mail',null)->>'code')='failed', 'missing answers fail';
  assert (training_signoff_by_token(tok,'Ben Mail',array[0,1,0])->>'attempts_left')::int=2, 'two of three still fails at 80';
  perform training_signoff_by_token(tok,'Ben Mail',array[1,1,1]); perform training_signoff_by_token(tok,'Ben Mail',array[1,1,1]);
  assert training_signoff_by_token(tok,'Ben Mail',array[0,2,0])->>'code'='locked', 'locked after 5';
  assert (select completed_at from training_assignment_person where token=tok) is null;
  perform training_person_reset((select id from training_assignment_person where token=tok));
  assert not exists(select 1 from training_assignment_person where token=tok), 'old link dead';
  select token into tok from training_assignment_person where staff_id='00000000-0000-0000-0000-0000000000b2';
  assert (select quiz_attempts from training_assignment_person where token=tok)=0;
  -- pass once; second use refused
  assert (training_signoff_by_token(tok,'Ben Mail',array[0,2,0])->>'ok')::boolean, 'pass signs';
  assert training_signoff_by_token(tok,'Ben Mail',array[0,2,0])->>'code'='already', 'one use';
  assert (select method from training_assignment_person where token=tok)='email_signoff' and (select completed_at from training_assignment_person where token=tok) is not null;
  j := training_by_token(tok); assert j ? 'completed_at' and not (j ? 'video_url'), 'finished link shows no material';
  assert training_signoff_by_token('nope','x',null)->>'code'='invalid';
  -- claim once, second claim refused, unclaim restores
  assert training_email_claim((select id from training_assignment_person where staff_id='00000000-0000-0000-0000-0000000000b2'));
  assert not training_email_claim((select id from training_assignment_person where staff_id='00000000-0000-0000-0000-0000000000b2'));
  perform training_email_unclaim((select id from training_assignment_person where staff_id='00000000-0000-0000-0000-0000000000b2'));
  assert training_email_claim((select id from training_assignment_person where staff_id='00000000-0000-0000-0000-0000000000b2'));
  update training_assignment_person set emailed_at=now() where staff_id='00000000-0000-0000-0000-0000000000b4';
  -- crm complete by login person (with answers)
  perform set_config('test.uid','00000000-0000-0000-0000-0000000000c1',true);
  assert (training_my_complete((select id from training_assignment_person where user_id is not null),'Ana Login',array[0,1,0])->>'code')='failed';
  assert (training_my_complete((select id from training_assignment_person where user_id is not null),'Ana Login',array[0,2,0])->>'ok')::boolean;
  assert (select status from training_assignment where id=a)='closed', 'all done closes';
  assert (select status from task where task_type='training_complete')='approved';
  -- delete cancels unlaunched
  insert into facility_licensing_deficiency(visit_id,regulation_title) values (v,'Other') returning id into d;
  delete from facility_licensing_deficiency where id=d;
  assert exists(select 1 from training_assignment where topic='a licensing citation' and status='cancelled'), 'delete cancels';
  raise notice 'ALL PROOF CHECKS PASSED';
end $$;
