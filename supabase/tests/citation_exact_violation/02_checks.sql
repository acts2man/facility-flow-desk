-- Runs after 20261230161500, 161600, 161650 and 161700. Always ends in ROLLBACK.
begin;
create temp table res(name text, ok boolean, detail text);
grant all on res to authenticated, anon;
create or replace function pg_temp.as_user(u uuid) returns void language plpgsql as $$ begin
  perform set_config('request.jwt.claim.sub', coalesce(u::text,''), true); end $$;

insert into public.llc(llc_id, name) values ('LLC-0001','Maple Care LLC');
insert into public.facility(id,name,llc_id,home_number) values
 ('f1000000-0000-0000-0000-000000000001','#12 Maple','LLC-0001','12'),('f2000000-0000-0000-0000-000000000002','#13 Oak','LLC-0001','13'),
 ('f3000000-0000-0000-0000-000000000003','#14 Pine','LLC-0001','14');
insert into public.user_profile(id,email,first_name,last_name,exclude_from_task_assignment) values
 ('a0000000-0000-0000-0000-000000000001','exec@x','Ex','Ec',false),
 ('a0000000-0000-0000-0000-000000000002','hd@x','Ho','Dir',false),
 ('a0000000-0000-0000-0000-000000000003','tl@x','Te','Lead',false),
 ('a0000000-0000-0000-0000-000000000004','acct@x','Ac','Count',false),
 ('a0000000-0000-0000-0000-000000000005','ov1@x','Ov','One',false),
 ('a0000000-0000-0000-0000-000000000006','cg@x','Care','Giver',false),
 ('a0000000-0000-0000-0000-000000000007','ov2@x','Off','Tasks',true);
insert into public.functional_assignment(user_email,assigned_role,additional_roles) values
 ('exec@x','executive_director','[]'),('hd@x','home_director','[]'),('tl@x','compliance_manager','[]'),
 ('acct@x','accounting_manager','[]'),('ov1@x','home_overseer','[]'),('cg@x','caregiver','[]'),('ov2@x','home_overseer','[]');
insert into public.user_facility_access(user_id,user_email,facility_id) values
 ('a0000000-0000-0000-0000-000000000005','ov1@x','f1000000-0000-0000-0000-000000000001'),
 ('a0000000-0000-0000-0000-000000000007','ov2@x','f2000000-0000-0000-0000-000000000002');
insert into public.staff(id,first_name,last_name,role,status,contact_email) values
 ('51000000-0000-0000-0000-000000000003','Ann','Nologin','stationed_administrator','active',null),
 ('51000000-0000-0000-0000-000000000009','Off','Tasks','administrator_overseer','active','ov2@x');
insert into public.staff_role_assignment(staff_id,facility_id,staff_role,status) values
 ('51000000-0000-0000-0000-000000000003','f2000000-0000-0000-0000-000000000002','stationed_administrator','active'),
 ('51000000-0000-0000-0000-000000000009','f2000000-0000-0000-0000-000000000002','administrator_overseer','active');
set local role authenticated;


do $$
declare r jsonb; v uuid; ok boolean; n int; s text; t record;
 F2 uuid := 'f2000000-0000-0000-0000-000000000002'; F3 uuid := 'f3000000-0000-0000-0000-000000000003';
 TL uuid := 'a0000000-0000-0000-0000-000000000003'; S_ADN uuid := '51000000-0000-0000-0000-000000000003';
 cite jsonb;
begin
 perform pg_temp.as_user(TL);
 insert into pg_temp.res values ('window reads 6 from the seeded rule', public.citation_repeat_window_months() = 6, null);
 -- Baseline: Dec 10 2026, 87411 Personnel requirements, violation "TB test missing"
 r := public.facility_visit_save(F2, null, jsonb_build_object('visit_date','2026-12-10','visit_agency','licensing','cited',true),
   jsonb_build_array(jsonb_build_object('deficiency_type','type_b','section_cited','87411','regulation_title','Personnel requirements',
     'violation','  TB test missing ','poc_due_date','2027-01-15','responsible_staff_id',S_ADN)));
 select violation into s from public.facility_licensing_deficiency where visit_id = (r->>'visit_id')::uuid;
 insert into pg_temp.res values ('violation is stored trimmed', s = 'TB test missing', s);
 -- Same reason and section, different violation: not a repeat (Home Director's rule)
 r := public.facility_visit_save(F2, null, jsonb_build_object('visit_date','2027-02-01','visit_agency','licensing','cited',true),
   jsonb_build_array(jsonb_build_object('deficiency_type','type_b','section_cited','87411','regulation_title','Personnel requirements',
     'violation','Fingerprinted but not associated to the home','poc_due_date','2027-02-20','responsible_staff_id',S_ADN)));
 insert into pg_temp.res values ('same code, different violation is NOT a repeat', (r->>'repeat_citations')::int = 0, r::text);
 -- Same violation, other case and spacing, another reason: a repeat, and the task says so
 r := public.facility_visit_save(F2, null, jsonb_build_object('visit_date','2027-03-01','visit_agency','licensing','cited',true),
   jsonb_build_array(jsonb_build_object('deficiency_type','type_b','regulation_title','Health screening',
     'violation','tb   TEST missing','poc_due_date','2027-03-20','responsible_staff_id',S_ADN)));
 v := (r->>'visit_id')::uuid;
 insert into pg_temp.res values ('same violation (case, spaces) within 6 months IS a repeat', (r->>'repeat_citations')::int = 1, r::text);
 select tk.title, tk.description into t from public.task tk join public.facility_licensing_deficiency d on d.task_id = tk.id where d.visit_id = v;
 insert into pg_temp.res values ('repeat task names the violation and the window',
   t.description like '%Violation: tb   TEST missing.%' and t.description like '%the same violation was cited at this home on Dec 10, 2026. A repeat within 6 months%', t.description);
 -- No violation written: never a repeat, even with the same reason
 r := public.facility_visit_save(F2, null, jsonb_build_object('visit_date','2027-03-05','visit_agency','licensing','cited',true),
   jsonb_build_array(jsonb_build_object('deficiency_type','type_b','regulation_title','Personnel requirements','poc_due_date','2027-03-20')));
 insert into pg_temp.res values ('no violation written is never a repeat', (r->>'repeat_citations')::int = 0, r::text);
 -- Same violation at another home: not a repeat
 r := public.facility_visit_save(F3, null, jsonb_build_object('visit_date','2027-03-02','visit_agency','licensing','cited',true),
   jsonb_build_array(jsonb_build_object('deficiency_type','type_b','regulation_title','Personnel requirements','violation','TB test missing','poc_due_date','2027-03-20')));
 insert into pg_temp.res values ('same violation at another home is not a repeat', (r->>'repeat_citations')::int = 0, r::text);
 -- 9 months after Dec 10 (and 6+ after Mar 1): not a repeat under the 6-month rule
 cite := jsonb_build_array(jsonb_build_object('deficiency_type','type_b','regulation_title','Personnel requirements','violation','Fingerprinted but not associated to the home','poc_due_date','2027-11-20'));
 r := public.facility_visit_save(F2, null, jsonb_build_object('visit_date','2027-11-01','visit_agency','licensing','cited',true), cite, null);
 insert into pg_temp.res values ('9 months later is not a repeat at 6 months', (r->>'repeat_citations')::int = 0, r::text);
 -- Too long refused
 begin
   perform public.facility_visit_save(F2, null, jsonb_build_object('visit_date','2027-03-06','cited',true),
     jsonb_build_array(jsonb_build_object('deficiency_type','type_b','regulation_title','X','violation',repeat('a',301),'poc_due_date','2027-03-20')));
   ok := false; exception when sqlstate '23514' then ok := true; end;
 insert into pg_temp.res values ('a violation over 300 characters is refused', ok, null);
end $$;

-- The window is the rule row: 12 months, then bad values fall back to 6
reset role;
update public.overseer_rule set value = '12'::jsonb where key = 'citation_repeat_window_months';
set local role authenticated;
do $$
declare r jsonb;
 F2 uuid := 'f2000000-0000-0000-0000-000000000002'; TL uuid := 'a0000000-0000-0000-0000-000000000003';
begin
 perform pg_temp.as_user(TL);
 insert into pg_temp.res values ('window reads 12 from the rule row', public.citation_repeat_window_months() = 12, null);
 r := public.facility_visit_save(F2, null, jsonb_build_object('visit_date','2027-11-02','visit_agency','licensing','cited',true),
   jsonb_build_array(jsonb_build_object('deficiency_type','type_b','regulation_title','Personnel requirements','violation','TB test missing','poc_due_date','2027-11-20')));
 insert into pg_temp.res values ('with a 12-month rule, 8 months later IS a repeat', (r->>'repeat_citations')::int = 1, r::text);
end $$;
reset role;
update public.overseer_rule set value = '"12"'::jsonb where key = 'citation_repeat_window_months';
insert into pg_temp.res select 'a quoted number is read', public.citation_repeat_window_months() = 12, null;
update public.overseer_rule set value = '40'::jsonb where key = 'citation_repeat_window_months';
insert into pg_temp.res select 'out of range falls back to 6', public.citation_repeat_window_months() = 6, null;
update public.overseer_rule set value = '"x"'::jsonb where key = 'citation_repeat_window_months';
insert into pg_temp.res select 'not a number falls back to 6', public.citation_repeat_window_months() = 6, null;
delete from public.overseer_rule where key = 'citation_repeat_window_months';
insert into pg_temp.res select 'missing row falls back to 6', public.citation_repeat_window_months() = 6, null;
insert into pg_temp.res select 'anon cannot run the window function',
  not has_function_privilege('anon', 'public.citation_repeat_window_months()', 'execute'), null;
insert into pg_temp.res select 'anon cannot run facility_visit_save',
  not has_function_privilege('anon', 'public.facility_visit_save(uuid, uuid, jsonb, jsonb, uuid[])', 'execute'), null;

select case when ok then 'PASS ' else 'FAIL ' end || name || coalesce(' | ' || detail, '') from pg_temp.res order by ok, name;
select count(*) filter (where ok) || ' pass, ' || count(*) filter (where not ok) || ' fail' from pg_temp.res;
rollback;
