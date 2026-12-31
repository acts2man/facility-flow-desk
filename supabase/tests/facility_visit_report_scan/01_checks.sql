-- Runs after 20261230104500 and 20261230111500 (see scripts/verify-facility-visit-report-scan-sql.sh). Always ends in ROLLBACK.
begin;
create temp table res(name text, ok boolean, detail text);
grant all on res to authenticated, anon, service_role;
create or replace function pg_temp.as_user(u uuid) returns void language plpgsql as $$ begin
  perform set_config('request.jwt.claim.sub', coalesce(u::text,''), true); end $$;

insert into public.facility(id,name) values ('f1000000-0000-0000-0000-000000000001','#12 Maple'),('f2000000-0000-0000-0000-000000000002','#13 Oak');
insert into public.user_profile(id,email,first_name,last_name) values
 ('a0000000-0000-0000-0000-000000000001','exec@x','Ex','Ec'),
 ('a0000000-0000-0000-0000-000000000005','ov1@x','Ov','One'),
 ('a0000000-0000-0000-0000-000000000006','cg@x','Care','Giver');
insert into public.functional_assignment(user_email,assigned_role) values
 ('exec@x','executive_director'),('ov1@x','home_overseer'),('cg@x','caregiver');
insert into public.user_facility_access(user_id,user_email,facility_id) values
 ('a0000000-0000-0000-0000-000000000005','ov1@x','f1000000-0000-0000-0000-000000000001');
insert into storage.objects(bucket_id,name,owner) values
 ('facility-documents','f1000000-0000-0000-0000-000000000001/licensing_visit/r1-ov.pdf','a0000000-0000-0000-0000-000000000005'),
 ('facility-documents','f1000000-0000-0000-0000-000000000001/licensing_visit/r2-ex.jpg','a0000000-0000-0000-0000-000000000001'),
 ('facility-documents','f1000000-0000-0000-0000-000000000001/licensing_visit/r3-ov.docx','a0000000-0000-0000-0000-000000000005'),
 ('other-bucket','f1000000-0000-0000-0000-000000000001/licensing_visit/r4-ov.pdf','a0000000-0000-0000-0000-000000000005'),
 ('facility-documents','f2000000-0000-0000-0000-000000000002/licensing_visit/r5-ov.pdf','a0000000-0000-0000-0000-000000000005');
set local role authenticated;

do $$
declare r jsonb; ok boolean; st text; rid uuid; i int;
 F1 uuid := 'f1000000-0000-0000-0000-000000000001'; F2 uuid := 'f2000000-0000-0000-0000-000000000002';
 EX uuid := 'a0000000-0000-0000-0000-000000000001'; OV uuid := 'a0000000-0000-0000-0000-000000000005';
 CG uuid := 'a0000000-0000-0000-0000-000000000006';
begin
 -- overseer, own home, own upload: starts
 perform pg_temp.as_user(OV);
 r := public.facility_visit_report_read_start(F1, F1::text || '/licensing_visit/r1-ov.pdf');
 insert into res values ('overseer starts a read on her home', (r->>'ok')::boolean and r ? 'read_id', r::text);
 -- a file somebody else uploaded
 begin r := public.facility_visit_report_read_start(F1, F1::text || '/licensing_visit/r2-ex.jpg'); ok := false; st := r::text;
 exception when others then ok := sqlstate = '22023'; st := sqlerrm; end;
 insert into res values ('another person''s upload is refused', ok, st);
 -- wrong type, wrong bucket, subfolder, dot dot, wrong folder
 foreach st in array array[F1::text || '/licensing_visit/r3-ov.docx', F1::text || '/licensing_visit/r4-ov.pdf',
   F1::text || '/licensing_visit/x/r1-ov.pdf', F1::text || '/licensing_visit/../r1-ov.pdf', F1::text || '/lease/r1-ov.pdf', '', null] loop
   begin r := public.facility_visit_report_read_start(F1, st); ok := false;
   exception when others then ok := sqlstate = '22023'; end;
   insert into res values ('bad path refused: ' || coalesce(nullif(st,''), '<blank>'), ok, null);
 end loop;
 -- another home
 begin r := public.facility_visit_report_read_start(F2, F2::text || '/licensing_visit/r5-ov.pdf'); ok := false;
 exception when others then ok := sqlstate = '42501'; end;
 insert into res values ('overseer refused for a home that is not hers', ok, null);
 -- caregiver
 perform pg_temp.as_user(CG);
 begin r := public.facility_visit_report_read_start(F1, F1::text || '/licensing_visit/r1-ov.pdf'); ok := false;
 exception when others then ok := sqlstate = '42501'; end;
 insert into res values ('caregiver refused', ok, null);
 -- exec, own upload
 perform pg_temp.as_user(EX);
 r := public.facility_visit_report_read_start(F1, F1::text || '/licensing_visit/r2-ex.jpg');
 insert into res values ('executive starts a read', (r->>'ok')::boolean, r::text);
 -- table not readable or writable by a signed-in login
 begin perform 1 from public.facility_visit_report_read; ok := false;
 exception when others then ok := sqlstate = '42501'; end;
 insert into res values ('signed-in login cannot read the read log', ok, null);
 begin insert into public.facility_visit_report_read(facility_id,file_path,requested_by) values (F1,'x',EX); ok := false;
 exception when others then ok := sqlstate = '42501'; end;
 insert into res values ('signed-in login cannot write the read log', ok, null);
 -- finish is not for signed-in logins
 begin r := public.facility_visit_report_read_finish(gen_random_uuid(), true); ok := false;
 exception when others then ok := sqlstate = '42501'; end;
 insert into res values ('signed-in login cannot finish a read', ok, null);
 -- hourly limit: exec has 1; 19 more allowed, the 21st refused
 for i in 1..19 loop r := public.facility_visit_report_read_start(F1, F1::text || '/licensing_visit/r2-ex.jpg'); end loop;
 insert into res values ('20th read in an hour allowed', (r->>'ok')::boolean, r::text);
 r := public.facility_visit_report_read_start(F1, F1::text || '/licensing_visit/r2-ex.jpg');
 insert into res values ('21st read in an hour is rate limited', r->>'reason' = 'rate_limited' and not (r->>'ok')::boolean, r::text);
end $$;

reset role; set local role anon;
do $$ declare ok boolean; begin
 begin perform public.facility_visit_report_read_start('f1000000-0000-0000-0000-000000000001', 'x'); ok := false;
 exception when others then ok := sqlstate = '42501'; end;
 insert into res values ('anon cannot start a read', ok, null);
end $$;
reset role;
create temp table pick as select id from public.facility_visit_report_read where requested_by = 'a0000000-0000-0000-0000-000000000005' limit 1;
grant select on pick to service_role;
set local role service_role;
do $$ declare rid uuid; r jsonb; begin
 select id into rid from pick;
 r := public.facility_visit_report_read_finish(rid, false, 'model_error');
 insert into res values ('service role finishes a read', (r->>'ok')::boolean, r::text);
 r := public.facility_visit_report_read_finish(rid, true);
 insert into res values ('a finished read cannot be finished twice', not (r->>'ok')::boolean, r::text);
end $$;
reset role;
insert into res select 'read row recorded failed with its reason (checked as owner)',
  status = 'failed' and failure_reason = 'model_error', null from public.facility_visit_report_read where id = (select id from pick);
insert into res select 'the read log has no column for report text',
  not exists (select 1 from information_schema.columns where table_name = 'facility_visit_report_read'
    and column_name not in ('id','facility_id','file_path','requested_by','requested_at','status','failure_reason','finished_at')), null;
-- daily limit for everyone: fill to 200 directly, then a fresh login is refused
insert into public.facility_visit_report_read(facility_id,file_path,requested_by)
 select 'f1000000-0000-0000-0000-000000000001','x','a0000000-0000-0000-0000-000000000009' from generate_series(1, 200 - (select count(*) from public.facility_visit_report_read));
set local role authenticated;
do $$ declare r jsonb; begin
 perform pg_temp.as_user('a0000000-0000-0000-0000-000000000005');
 r := public.facility_visit_report_read_start('f1000000-0000-0000-0000-000000000001', 'f1000000-0000-0000-0000-000000000001/licensing_visit/r1-ov.pdf');
 insert into res values ('200 reads a day for everyone, then rate limited', r->>'reason' = 'rate_limited', r::text);
end $$;
reset role;
insert into res select 'no visit, citation, task or document row written', 
  (select count(*) from public.facility_licensing_visit) = 0 and (select count(*) from public.facility_licensing_deficiency) = 0
  and (select count(*) from public.task) = 0 and (select count(*) from public.facility_document) = 0, null;
select (case when ok then 'PASS ' else 'FAIL ' end) || name || coalesce(' :: ' || detail, '') from res;
select 'FAILS=' || count(*) filter (where not ok) || ' of ' || count(*) from res;
rollback;
