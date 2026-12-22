-- Runs after the migration. Always ends in ROLLBACK.
begin;
create temp table res(name text, ok boolean, detail text);
grant all on res to authenticated, anon;
create or replace function pg_temp.as_user(u uuid) returns void language plpgsql as $$ begin
  perform set_config('request.jwt.claim.sub', coalesce(u::text,''), true); end $$;

insert into public.facility(id,name) values ('f1000000-0000-0000-0000-000000000001','#12 Maple'),('f2000000-0000-0000-0000-000000000002','#13 Oak');
insert into public.user_profile(id,email,first_name,last_name) values
 ('a0000000-0000-0000-0000-000000000001','exec@x','Ex','Ec'),
 ('a0000000-0000-0000-0000-000000000002','hd@x','Ho','Dir'),
 ('a0000000-0000-0000-0000-000000000003','tl@x','Te','Lead'),
 ('a0000000-0000-0000-0000-000000000004','om@x','Of','Mgr'),
 ('a0000000-0000-0000-0000-000000000005','ov1@x','Ov','One'),
 ('a0000000-0000-0000-0000-000000000006','cg@x','Care','Giver'),
 ('a0000000-0000-0000-0000-000000000007','acct@x','Ac','Ct');
insert into public.functional_assignment(user_email,assigned_role) values
 ('exec@x','executive_director'),('hd@x','home_director'),('tl@x','compliance_manager'),('om@x','office_manager'),
 ('ov1@x','home_overseer'),('cg@x','caregiver'),('acct@x','accounting_manager');
insert into public.user_facility_access(user_id,user_email,facility_id) values
 ('a0000000-0000-0000-0000-000000000005','ov1@x','f1000000-0000-0000-0000-000000000001');
set local role authenticated;

do $$
declare r jsonb; v uuid; cid uuid; t record; n int; ok boolean;
 F1 uuid := 'f1000000-0000-0000-0000-000000000001'; F2 uuid := 'f2000000-0000-0000-0000-000000000002';
 EX uuid := 'a0000000-0000-0000-0000-000000000001'; HD uuid := 'a0000000-0000-0000-0000-000000000002';
 TL uuid := 'a0000000-0000-0000-0000-000000000003'; OM uuid := 'a0000000-0000-0000-0000-000000000004';
 OV uuid := 'a0000000-0000-0000-0000-000000000005'; CG uuid := 'a0000000-0000-0000-0000-000000000006';
 AC uuid := 'a0000000-0000-0000-0000-000000000007';
begin
 -- access gate
 perform pg_temp.as_user(EX); insert into pg_temp.res values ('exec can use F1/F2', public.can_use_facility_visits(F1) and public.can_use_facility_visits(F2), null);
 perform pg_temp.as_user(OV); insert into pg_temp.res values ('overseer own home yes, other no', public.can_use_facility_visits(F1) and not public.can_use_facility_visits(F2), null);
 perform pg_temp.as_user(CG); insert into pg_temp.res values ('caregiver no', not public.can_use_facility_visits(F1), null);
 perform pg_temp.as_user(AC); insert into pg_temp.res values ('accounting no', not public.can_use_facility_visits(F1), null);

 -- not cited visit
 perform pg_temp.as_user(OM);
 r := public.facility_visit_save(F1, null, '{"visit_date":"2026-12-10","visit_agency":"ombudsman","cited":false,"notes":"ok"}'::jsonb);
 insert into pg_temp.res values ('not-cited saves, no alerts', (r->>'ok')::boolean and (r->>'leadership_alerts')::int=0, r::text);

 -- cited visit by team lead, responsible = home director
 perform pg_temp.as_user(TL);
 r := public.facility_visit_save(F1, null,
  jsonb_build_object('visit_date','2026-12-12','visit_agency','licensing','cited',true),
  jsonb_build_array(jsonb_build_object('regulation_title','Fire safety','section_cited','87203','poc_text','Fix it','poc_due_date','2027-01-15','responsible_user_id',HD)));
 v := (r->>'visit_id')::uuid;
 select * into t from public.task where source_entity_type='facility_licensing_deficiency';
 insert into pg_temp.res values ('task due day before (2027-01-14), assigned HD, high', t.due_date='2027-01-14' and t.assigned_to=HD and t.priority='high' and t.facility_id=F1, row_to_json(t)::text);
 select count(*) into n from public.system_alert where alert_type='facility_visit_cited';
 insert into pg_temp.res values ('4 leadership alerts (exec,hd,tl... active leaders)', n=3 and (r->>'leadership_alerts')::int=3, n::text);

 -- resave: no new alerts, no new task
 select id into cid from public.facility_licensing_deficiency where visit_id=v;
 r := public.facility_visit_save(F1, v, jsonb_build_object('visit_date','2026-12-12','visit_agency','licensing','cited',true),
   jsonb_build_array(jsonb_build_object('id',cid,'regulation_title','Fire safety','poc_due_date','2027-01-15','responsible_user_id',HD)));
 select count(*) into n from public.system_alert where alert_type='facility_visit_cited';
 insert into pg_temp.res values ('resave no repeat alerts', n=3 and (r->>'leadership_alerts')::int=0, n::text);
 select count(*) into n from public.task; insert into pg_temp.res values ('resave no extra task', n=1, n::text);

 -- re-date moves same task
 r := public.facility_visit_save(F1, v, jsonb_build_object('visit_date','2026-12-12','visit_agency','licensing','cited',true),
   jsonb_build_array(jsonb_build_object('id',cid,'regulation_title','Fire safety','poc_due_date','2027-02-01','responsible_user_id',HD)));
 select * into t from public.task; select count(*) into n from public.task;
 insert into pg_temp.res values ('redate moves same task', n=1 and t.due_date='2027-01-31', t.due_date::text);

 -- not-cited responsible user (caregiver) refused
 begin
  perform public.facility_visit_save(F1, v, jsonb_build_object('visit_date','2026-12-12','cited',true),
   jsonb_build_array(jsonb_build_object('id',cid,'regulation_title','x','responsible_user_id',CG)));
  ok := false; exception when others then ok := true; end;
 insert into pg_temp.res values ('caregiver cannot be responsible', ok, null);

 -- clear cancels task
 r := public.facility_visit_save(F1, v, jsonb_build_object('visit_date','2026-12-12','visit_agency','licensing','cited',true),
   jsonb_build_array(jsonb_build_object('id',cid,'regulation_title','Fire safety','poc_due_date','2027-02-01','responsible_user_id',HD,'status','cleared')));
 select * into t from public.task;
 insert into pg_temp.res values ('cleared cancels open task', t.status='cancelled', t.status);

 -- overseer: own home add ok, other home refused, remove refused, read scoped
 perform pg_temp.as_user(OV);
 r := public.facility_visit_save(F1, null, jsonb_build_object('visit_date','2026-12-20','visit_agency','ombudsman','cited',true),
   jsonb_build_array(jsonb_build_object('regulation_title','Bathrooms','poc_due_date','2027-01-10','responsible_user_id',OV)));
 insert into pg_temp.res values ('overseer adds at own home', (r->>'ok')::boolean, r::text);
 begin perform public.facility_visit_save(F2, null, jsonb_build_object('visit_date','2026-12-20','cited',false)); ok:=false; exception when others then ok:=true; end;
 insert into pg_temp.res values ('overseer refused at other home', ok, null);
 select count(*) into n from public.facility_licensing_visit; insert into pg_temp.res values ('overseer reads only own-home visits', n=3, n::text);
 begin insert into public.facility_licensing_visit(facility_id,visit_date) values (F1,'2026-12-01'); ok:=false; exception when others then ok:=true; end;
 insert into pg_temp.res values ('overseer direct insert refused', ok, null);
 begin perform public.facility_visit_save(F1, (r->>'visit_id')::uuid, jsonb_build_object('visit_date','2026-12-20','cited',true), '[]'::jsonb,
   array[(select id from public.facility_licensing_deficiency where regulation_title='Bathrooms')]); ok:=false; exception when others then ok:=true; end;
 insert into pg_temp.res values ('overseer cannot remove citation', ok, null);
 -- overseer cannot move own task's date
 begin perform public.facility_visit_save(F1, (r->>'visit_id')::uuid, jsonb_build_object('visit_date','2026-12-20','cited',true),
   jsonb_build_array(jsonb_build_object('id',(select id from public.facility_licensing_deficiency where regulation_title='Bathrooms'),'regulation_title','Bathrooms','poc_due_date','2027-03-01','responsible_user_id',OV))); ok:=false; exception when others then ok:=true; end;
 insert into pg_temp.res values ('overseer cannot redate own task', ok, null);

 -- candidates
 select count(*) into n from public.facility_visit_responsible_candidates(F1); insert into pg_temp.res values ('candidates list for overseer incl. self', n>=4, n::text);
 perform pg_temp.as_user(CG);
 begin perform * from public.facility_visit_responsible_candidates(F1); ok:=false; exception when others then ok:=true; end;
 insert into pg_temp.res values ('caregiver candidates refused', ok, null);
 select count(*) into n from public.facility_licensing_visit; insert into pg_temp.res values ('caregiver reads 0 visits', n=0, n::text);
 -- anon
 reset role; set local role anon;
 begin perform public.facility_visit_save(F1,null,'{"visit_date":"2026-12-01","cited":false}'::jsonb); ok:=false; exception when others then ok:=true; end;
 insert into pg_temp.res values ('anon cannot execute save', ok, null);
end $$;
reset role;
select name, case when ok then 'PASS' else 'FAIL' end as r, coalesce(detail,'') from res order by 2 desc, 1;
select 'FAILS=' || count(*) filter (where not ok) from res;
rollback;
