-- Runs after 20261230104500. Always ends in ROLLBACK.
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
 ('a0000000-0000-0000-0000-000000000005','ov1@x','Ov','One'),
 ('a0000000-0000-0000-0000-000000000006','cg@x','Care','Giver'),
 ('a0000000-0000-0000-0000-000000000008','adm@x','Ad','Login');
insert into public.functional_assignment(user_email,assigned_role) values
 ('exec@x','executive_director'),('hd@x','home_director'),('tl@x','compliance_manager'),
 ('ov1@x','home_overseer'),('cg@x','caregiver'),('adm@x','caregiver');
insert into public.user_facility_access(user_id,user_email,facility_id) values
 ('a0000000-0000-0000-0000-000000000005','ov1@x','f1000000-0000-0000-0000-000000000001');
-- staff at F1: licensee, admin with login, admin without login, admin on record by certificate, caregiver,
-- a Team Lead caregiver-titled person by login only (hidden), and a caregiver at F2.
insert into public.staff(id,first_name,last_name,role,status,contact_email) values
 ('51000000-0000-0000-0000-000000000001','Lee','Licensee','licensee','active',null),
 ('51000000-0000-0000-0000-000000000002','Ada','Login','stationed_administrator','active','adm@x'),
 ('51000000-0000-0000-0000-000000000003','Ann','Nologin','stationed_administrator','active',null),
 ('51000000-0000-0000-0000-000000000004','Cert','Holder','caregiver','active',null),
 ('51000000-0000-0000-0000-000000000005','Cara','Giver','caregiver','active',null),
 ('51000000-0000-0000-0000-000000000006','Tia','Lead','caregiver','active','tl@x'),
 ('51000000-0000-0000-0000-000000000007','Far','Away','caregiver','active',null),
 ('51000000-0000-0000-0000-000000000008','Gone','Before','caregiver','inactive',null);
insert into public.staff_role_assignment(staff_id,facility_id,staff_role,status) values
 ('51000000-0000-0000-0000-000000000001','f1000000-0000-0000-0000-000000000001','licensee','active'),
 ('51000000-0000-0000-0000-000000000002','f1000000-0000-0000-0000-000000000001','stationed_administrator','active'),
 ('51000000-0000-0000-0000-000000000003','f1000000-0000-0000-0000-000000000001','stationed_administrator','active'),
 ('51000000-0000-0000-0000-000000000005','f1000000-0000-0000-0000-000000000001','caregiver','active'),
 ('51000000-0000-0000-0000-000000000006','f1000000-0000-0000-0000-000000000001','team_lead','active'),
 ('51000000-0000-0000-0000-000000000007','f2000000-0000-0000-0000-000000000002','caregiver','active'),
 ('51000000-0000-0000-0000-000000000008','f1000000-0000-0000-0000-000000000001','caregiver','active');
insert into public.admin_cert_person values ('52000000-0000-0000-0000-000000000001','51000000-0000-0000-0000-000000000004');
insert into public.admin_certificate values ('53000000-0000-0000-0000-000000000001','52000000-0000-0000-0000-000000000001');
insert into public.admin_cert_home(certificate_id,facility_id,is_on_record) values ('53000000-0000-0000-0000-000000000001','f1000000-0000-0000-0000-000000000001',true);
insert into public.facility_licensing_visit(id, facility_id, visit_date) values ('b2000000-0000-0000-0000-000000000002','f2000000-0000-0000-0000-000000000002','2026-12-01');
set local role authenticated;

do $$
declare r jsonb; v uuid; cid uuid; cid2 uuid; t record; n int; ok boolean; names text; doc uuid;
 F1 uuid := 'f1000000-0000-0000-0000-000000000001'; F2 uuid := 'f2000000-0000-0000-0000-000000000002';
 EX uuid := 'a0000000-0000-0000-0000-000000000001'; HD uuid := 'a0000000-0000-0000-0000-000000000002';
 TL uuid := 'a0000000-0000-0000-0000-000000000003'; OV uuid := 'a0000000-0000-0000-0000-000000000005';
 CG uuid := 'a0000000-0000-0000-0000-000000000006'; AL uuid := 'a0000000-0000-0000-0000-000000000008';
 S_LIC uuid := '51000000-0000-0000-0000-000000000001'; S_ADL uuid := '51000000-0000-0000-0000-000000000002';
 S_ADN uuid := '51000000-0000-0000-0000-000000000003'; S_CERT uuid := '51000000-0000-0000-0000-000000000004';
 S_CG uuid := '51000000-0000-0000-0000-000000000005'; S_TL uuid := '51000000-0000-0000-0000-000000000006';
 S_FAR uuid := '51000000-0000-0000-0000-000000000007'; S_GONE uuid := '51000000-0000-0000-0000-000000000008';
begin
 -- Responsible list = overseer + administrators only
 perform pg_temp.as_user(TL);
 select string_agg(coalesce(display_name,'?') || ':' || role || ':' || case when user_id is not null then 'u' else 's' end, ',' order by display_name)
   into names from public.facility_visit_responsible_candidates(F1);
 insert into pg_temp.res values ('responsible list = overseer + 3 administrators, no exec/HD/TL',
   names = 'Ada Login:administrator:u,Ann Nologin:administrator:s,Cert Holder:administrator:s,Ov One:overseer:u', names);
 select count(*) into n from public.facility_visit_responsible_candidates(F2);
 insert into pg_temp.res values ('home with no overseer or admin: empty list', n = 0, n::text);

 -- HD is no longer assignable
 begin
   perform public.facility_visit_save(F1, null, jsonb_build_object('visit_date','2026-12-12','cited',true),
     jsonb_build_array(jsonb_build_object('regulation_title','Fire','poc_due_date','2027-01-15','responsible_user_id',HD)));
   ok := false; exception when sqlstate '22023' then ok := true; end;
 insert into pg_temp.res values ('home director refused as responsible', ok, null);

 -- Type B + admin with login: task to her, day before
 r := public.facility_visit_save(F1, null, jsonb_build_object('visit_date','2026-12-12','visit_agency','licensing','cited',true),
   jsonb_build_array(
     jsonb_build_object('deficiency_type','type_b','regulation_title','Fire','poc_due_date','2027-01-15','responsible_user_id',AL),
     jsonb_build_object('deficiency_type','type_a','regulation_title','Meds','poc_due_date','2026-12-14','responsible_staff_id',S_ADN)));
 v := (r->>'visit_id')::uuid;
 select d.id into cid from public.facility_licensing_deficiency d where d.visit_id = v and d.regulation_title = 'Fire';
 select d.id into cid2 from public.facility_licensing_deficiency d where d.visit_id = v and d.regulation_title = 'Meds';
 select * into t from public.task where source_entity_id = cid;
 insert into pg_temp.res values ('type B: task to admin login, due day before', t.assigned_to = AL and t.due_date = '2027-01-14' and t.title like 'Fix Type B citation:%', row_to_json(t)::text);
 select * into t from public.task where source_entity_id = cid2;
 insert into pg_temp.res values ('type A, admin without login: task to the overseer, due SAME day',
   t.assigned_to = OV and t.due_date = '2026-12-14' and t.description like '%Responsible: Ann Nologin (no CRM login%', row_to_json(t)::text);
 select (responsible_staff_id = S_ADN and responsible_user_id is null and responsible_name = 'Ann Nologin' and deficiency_type = 'type_a') into ok
   from public.facility_licensing_deficiency where id = cid2;
 insert into pg_temp.res values ('stored staff link + name + type', ok, null);

 -- picking an admin WITH login by staff record uses the login
 r := public.facility_visit_save(F1, v, jsonb_build_object('visit_date','2026-12-12','cited',true),
   jsonb_build_array(jsonb_build_object('id',cid2,'deficiency_type','type_a','regulation_title','Meds','poc_due_date','2026-12-14','responsible_staff_id',S_ADL)));
 select * into t from public.task where source_entity_id = cid2;
 insert into pg_temp.res values ('staff pick with login -> task moves to that login', t.assigned_to = AL and t.status = 'pending', row_to_json(t)::text);

 -- switching type A -> B moves the task a day earlier
 r := public.facility_visit_save(F1, v, jsonb_build_object('visit_date','2026-12-12','cited',true),
   jsonb_build_array(jsonb_build_object('id',cid2,'deficiency_type','type_b','regulation_title','Meds','poc_due_date','2026-12-14','responsible_user_id',AL)));
 select * into t from public.task where source_entity_id = cid2;
 insert into pg_temp.res values ('type changed to B: same task now due day before', t.due_date = '2026-12-13', row_to_json(t)::text);
 begin
   perform public.facility_visit_save(F1, v, jsonb_build_object('visit_date','2026-12-12','cited',true),
     jsonb_build_array(jsonb_build_object('id',cid2,'deficiency_type','type_c','regulation_title','Meds')));
   ok := false; exception when sqlstate '22023' then ok := true; end;
 insert into pg_temp.res values ('unknown type refused', ok, null);
 begin
   perform public.facility_visit_save(F1, v, jsonb_build_object('visit_date','2026-12-12','cited',true),
     jsonb_build_array(jsonb_build_object('id',cid2,'regulation_title','Meds','responsible_staff_id',S_CG)));
   ok := false; exception when sqlstate '22023' then ok := true; end;
 insert into pg_temp.res values ('a caregiver refused as responsible', ok, null);

 -- On-site list
 select string_agg(display_name || ':' || shown_as, ',' order by display_name) into names from public.facility_visit_onsite_candidates(F1);
 insert into pg_temp.res values ('on-site candidates: licensee, 3 admins, caregiver; no team lead, no other home, no inactive',
   names = 'Ada Login:administrator,Ann Nologin:administrator,Cara Giver:caregiver,Cert Holder:administrator,Lee Licensee:licensee', names);
 n := public.facility_visit_set_onsite(v, array[S_LIC, S_CG, S_CERT]);
 insert into pg_temp.res values ('set on-site saves 3', n = 3, n::text);
 select string_agg(display_name || ':' || shown_as, ',' order by display_name) into names from public.facility_visit_onsite_list(v);
 insert into pg_temp.res values ('on-site list reads back with roles', names = 'Cara Giver:caregiver,Cert Holder:administrator,Lee Licensee:licensee', names);
 n := public.facility_visit_set_onsite(v, array[S_LIC]);
 insert into pg_temp.res values ('set again replaces the list', n = 1, n::text);
 begin perform public.facility_visit_set_onsite(v, array[S_FAR]); ok := false; exception when sqlstate '22023' then ok := true; end;
 insert into pg_temp.res values ('staff of another home refused', ok, null);
 begin perform public.facility_visit_set_onsite(v, array[S_TL]); ok := false; exception when sqlstate '22023' then ok := true; end;
 insert into pg_temp.res values ('hidden team lead refused', ok, null);
 begin perform count(*) from public.facility_visit_onsite_staff; ok := false; exception when sqlstate '42501' then ok := true; end;
 insert into pg_temp.res values ('direct table read refused', ok, null);

 -- overseer: own home yes, other home no
 perform pg_temp.as_user(OV);
 n := public.facility_visit_set_onsite(v, array[S_LIC, S_ADN]);
 insert into pg_temp.res values ('overseer sets on-site at her home', n = 2, n::text);
 begin perform public.facility_visit_set_onsite('b2000000-0000-0000-0000-000000000002', array[S_FAR]); ok := false; exception when sqlstate '42501' then ok := true; end;
 insert into pg_temp.res values ('overseer refused at another home', ok, null);
 select count(*) into n from public.facility_visit_responsible_candidates(F1);
 insert into pg_temp.res values ('overseer sees the responsible list', n = 4, n::text);

 -- overseer upload + attach
 insert into storage.objects(bucket_id, name, owner, owner_id) values ('facility-documents', F1 || '/licensing_visit/x-photo.jpg', OV, OV::text);
 doc := public.facility_visit_attach_document(v, F1 || '/licensing_visit/x-photo.jpg', 'photo.jpg', 'image/jpeg', 100, null);
 insert into pg_temp.res values ('overseer attaches her photo', doc is not null, null);
 select count(*) into n from public.facility_document where entity_type = 'licensing_visit';
 insert into pg_temp.res values ('overseer reads it', n = 1, n::text);
 delete from public.facility_document where id = doc; get diagnostics n = row_count;
 insert into pg_temp.res values ('overseer cannot delete it', n = 0, n::text);

 -- caregiver: nothing
 perform pg_temp.as_user(CG);
 begin perform * from public.facility_visit_onsite_candidates(F1); ok := false; exception when sqlstate '42501' then ok := true; end;
 insert into pg_temp.res values ('caregiver refused on-site candidates', ok, null);
 begin perform public.facility_visit_set_onsite(v, array[S_LIC]); ok := false; exception when sqlstate '42501' then ok := true; end;
 insert into pg_temp.res values ('caregiver refused set on-site', ok, null);

 reset role; set local role anon;
 begin perform public.facility_visit_onsite_list(v); ok := false; exception when sqlstate '42501' then ok := true; end;
 insert into pg_temp.res values ('anon cannot execute on-site list', ok, null);
end $$;
reset role;
select name, case when ok then 'PASS' else 'FAIL' end as r, coalesce(detail,'') from res order by 2 desc, 1;
select 'FAILS=' || count(*) filter (where not ok) from res;
rollback;
