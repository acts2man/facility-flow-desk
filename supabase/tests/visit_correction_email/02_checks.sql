-- Runs after 20261230235500 and 20261230235600 (each applied twice). Always ends in ROLLBACK.
begin;
create temp table res(name text, ok boolean, detail text);
grant all on res to authenticated, anon;
create or replace function pg_temp.as_user(u uuid) returns void language plpgsql as $$ begin
  perform set_config('request.jwt.claim.sub', coalesce(u::text,''), true); end $$;
create temp table ids(k text primary key, v uuid);
grant all on ids to authenticated;

insert into public.llc(llc_id, name) values ('LLC-0001','Maple Care LLC'), ('LLC-0002','Birch Homes LLC');
insert into public.facility(id,name,llc_id,home_number,address,care_home_license_number) values
 ('f1000000-0000-0000-0000-000000000001','#12 Maple','LLC-0001','12','100 Maple St, Sacramento, CA 95800','340000001'),
 ('f2000000-0000-0000-0000-000000000002','#13 Oak','LLC-0001','13','200 Oak St, Sacramento, CA 95800','340000002'),
 ('f3000000-0000-0000-0000-000000000003','#14 Pine','LLC-0002','14',null,null);
insert into public.llc_sender(llc_id, from_address, display_name, domain_verified, is_active, general_local_parts) values
 ('LLC-0001','timesheets@maplecare.example','Maple Care LLC',true,true,'{office}');
insert into public.user_profile(id,email,first_name,last_name,exclude_from_task_assignment) values
 ('a0000000-0000-0000-0000-000000000002','hd@x','Ho','Dir',false),
 ('a0000000-0000-0000-0000-000000000003','tl@x','Te','Lead',false),
 ('a0000000-0000-0000-0000-000000000005','ov1@x','Ov','One',false),
 ('a0000000-0000-0000-0000-000000000006','cg@x','Care','Giver',false),
 ('a0000000-0000-0000-0000-000000000007','ov2@x','Ov','Two',false);
insert into public.functional_assignment(user_email,assigned_role,additional_roles) values
 ('hd@x','home_director','[]'),('tl@x','compliance_manager','[]'),('ov1@x','home_overseer','[]'),
 ('cg@x','caregiver','[]'),('ov2@x','home_overseer','[]');
insert into public.user_facility_access(user_id,user_email,facility_id) values
 ('a0000000-0000-0000-0000-000000000005','ov1@x','f1000000-0000-0000-0000-000000000001'),
 ('a0000000-0000-0000-0000-000000000007','ov2@x','f2000000-0000-0000-0000-000000000002');
insert into public.staff(id,first_name,last_name,role,status) values ('51000000-0000-0000-0000-000000000001','Jane','Doe','caregiver','active');

set local role authenticated;
do $$
declare r jsonb; b jsonb; v uuid; d1 uuid; d2 uuid; doc1 uuid; doc2 uuid; docx uuid; ok boolean; t record;
 F1 uuid := 'f1000000-0000-0000-0000-000000000001'; F3 uuid := 'f3000000-0000-0000-0000-000000000003';
 TL uuid := 'a0000000-0000-0000-0000-000000000003'; OV uuid := 'a0000000-0000-0000-0000-000000000005';
 CG uuid := 'a0000000-0000-0000-0000-000000000006'; OV2 uuid := 'a0000000-0000-0000-0000-000000000007';
begin
 perform pg_temp.as_user(TL);
 r := public.facility_visit_save(F1, null, jsonb_build_object('visit_date','2026-12-10','visit_agency','licensing','cited',true,'lpa_name','E. Valuator'),
   jsonb_build_array(
     jsonb_build_object('deficiency_type','type_a','section_cited','Title 22 CCR §87411(a)','regulation_title','Staff training','poc_due_date','2027-01-15','responsible_user_id',OV),
     jsonb_build_object('deficiency_type','type_b','regulation_title','Screens','poc_due_date','2027-01-20')));
 v := (r->>'visit_id')::uuid;
 select id into d1 from public.facility_licensing_deficiency where visit_id = v and regulation_title = 'Staff training';
 select id into d2 from public.facility_licensing_deficiency where visit_id = v and regulation_title = 'Screens';
 insert into pg_temp.ids values ('v', v), ('d1', d1), ('d2', d2);

 b := public.facility_visit_correction_get(d1);
 insert into pg_temp.res values ('fresh citation: sender is the company general address and name',
   b->>'from_email' = 'office@maplecare.example' and b->>'from_name' = 'Maple Care LLC' and b->>'reply_to' = 'office@maplecare.example', b::text);
 insert into pg_temp.res values ('fresh citation: blocked for no evaluator email and no proof',
   b->'blockers' ? 'Add the evaluator''s email address first.' and b->'blockers' ? 'Add at least one photo, document or signed statement as proof.', b->>'blockers');
 insert into pg_temp.res values ('body: standard line, clean home name, address, license, citation',
   b->>'body_text' like 'Hello,%Please see the attached correction for this home.%Home: Maple%Address: 100 Maple St, Sacramento, CA 95800%License number: 340000001%Citation: Type A, section 87411(a) - Staff training%Visit date: December 10, 2026%Correction due: January 15, 2027%Thank you,%Maple Care LLC'
   and b->>'body_text' not like '%#12%', b->>'body_text');
 insert into pg_temp.res values ('subject names home, license, section, visit and a ref',
   b->>'subject' like 'Proof of correction - Maple - License 340000001 - 87411(a) (visit 12/10/2026, ref %)', b->>'subject');
 insert into pg_temp.res values ('statement template uses the bare section',
   b->>'statement_template' = 'I, {name}, have read Title 22 CCR 87411(a) and understand it.', b->>'statement_template');
 insert into pg_temp.res values ('the citation task went to the overseer', exists (select 1 from public.task tk join public.facility_licensing_deficiency d on d.task_id = tk.id where d.id = d1 and tk.assigned_to = OV and tk.status = 'pending'), null);

 -- who may use it
 perform pg_temp.as_user(CG);
 begin perform public.facility_visit_correction_get(d1); ok := false; exception when sqlstate '42501' then ok := true; end;
 insert into pg_temp.res values ('caregiver refused', ok, null);
 perform pg_temp.as_user(OV2);
 begin perform public.facility_visit_correction_get(d1); ok := false; exception when sqlstate '42501' then ok := true; end;
 insert into pg_temp.res values ('overseer of another home refused', ok, null);
 begin perform public.facility_visit_correction_set_inspector(v, 'a@b.gov'); ok := false; exception when sqlstate '42501' then ok := true; end;
 insert into pg_temp.res values ('overseer of another home cannot set the evaluator email', ok, null);
 perform pg_temp.as_user(null);
 begin perform public.facility_visit_correction_get(d1); ok := false; exception when sqlstate '42501' then ok := true; end;
 insert into pg_temp.res values ('signed-out caller refused', ok, null);

 -- the home's overseer does the work
 perform pg_temp.as_user(OV);
 begin perform public.facility_visit_correction_set_inspector(v, 'not an email'); ok := false; exception when sqlstate '22023' then ok := true; end;
 insert into pg_temp.res values ('bad evaluator email refused', ok, null);
 perform public.facility_visit_correction_set_inspector(v, '  Eval.Person@DSS.CA.gov ');
 b := public.facility_visit_correction_get(d1);
 insert into pg_temp.res values ('evaluator email saved lower-case, name kept', b->>'to_email' = 'eval.person@dss.ca.gov' and b->>'inspector_name' = 'E. Valuator', b::text);
 begin perform public.facility_visit_correction_set_note(d1, 'From the Sac Senior Care team'); ok := false; exception when sqlstate '22023' then ok := true; end;
 insert into pg_temp.res values ('note naming Sacramento Senior Care refused', ok, null);
 perform public.facility_visit_correction_set_note(d1, 'Training was held on Dec 20.');
end $$;
reset role;

-- uploads (as the platform would record them): two good files, one named after Sacramento Senior Care, one on another visit
insert into storage.objects(bucket_id, name, owner) values
 ('facility-documents','f1000000-0000-0000-0000-000000000001/licensing_visit/aa-screen.jpg','a0000000-0000-0000-0000-000000000005'),
 ('facility-documents','f1000000-0000-0000-0000-000000000001/licensing_visit/bb-statement.pdf','a0000000-0000-0000-0000-000000000005'),
 ('facility-documents','f1000000-0000-0000-0000-000000000001/licensing_visit/cc-Sacramento Senior Care notes.pdf','a0000000-0000-0000-0000-000000000005');
set local role authenticated;
do $$
declare r jsonb; b jsonb; v uuid; v9 uuid; d1 uuid; d2 uuid; doc1 uuid; doc2 uuid; docx uuid; doc9 uuid; ok boolean; n int; s uuid;
 F1 uuid := 'f1000000-0000-0000-0000-000000000001'; TL uuid := 'a0000000-0000-0000-0000-000000000003';
 OV uuid := 'a0000000-0000-0000-0000-000000000005';
begin
 select i.v into v from pg_temp.ids i where k = 'v'; select i.v into d1 from pg_temp.ids i where k = 'd1'; select i.v into d2 from pg_temp.ids i where k = 'd2';
 perform pg_temp.as_user(OV);
 doc1 := public.facility_visit_attach_document(v, F1::text || '/licensing_visit/aa-screen.jpg', 'screen.jpg', 'image/jpeg', 100, null);
 doc2 := public.facility_visit_attach_document(v, F1::text || '/licensing_visit/bb-statement.pdf', 'statement.pdf', 'application/pdf', 100, 'poc_statement');
 docx := public.facility_visit_attach_document(v, F1::text || '/licensing_visit/cc-Sacramento Senior Care notes.pdf', 'Sacramento Senior Care notes.pdf', 'application/pdf', 100, null);
 insert into pg_temp.ids values ('doc1', doc1), ('doc2', doc2);
 perform public.facility_visit_correction_add_file(d1, doc1, 'photo');
 perform public.facility_visit_correction_add_file(d1, doc1, 'photo'); -- twice is fine
 begin perform public.facility_visit_correction_add_file(d1, docx, 'document'); ok := false; exception when sqlstate '22023' then ok := true; end;
 insert into pg_temp.res values ('file named Sacramento Senior Care refused', ok, null);
 begin perform public.facility_visit_correction_add_file(d1, doc2, 'statement'); ok := false; exception when sqlstate '22023' then ok := true; end;
 insert into pg_temp.res values ('statement kind only through add_statement', ok, null);
 -- a document of another visit
 perform pg_temp.as_user(TL);
 r := public.facility_visit_save(F1, null, jsonb_build_object('visit_date','2026-11-01','visit_agency','licensing','cited',false), '[]'::jsonb);
 v9 := (r->>'visit_id')::uuid;
 reset role;
 insert into storage.objects(bucket_id, name, owner) values ('facility-documents', F1::text || '/licensing_visit/dd-other.jpg', TL);
 set local role authenticated;
 doc9 := public.facility_visit_attach_document(v9, F1::text || '/licensing_visit/dd-other.jpg', 'other.jpg', 'image/jpeg', 1, null);
 perform pg_temp.as_user(OV);
 begin perform public.facility_visit_correction_add_file(d1, doc9, 'photo'); ok := false; exception when sqlstate '22023' then ok := true; end;
 insert into pg_temp.res values ('a document of another visit refused', ok, null);

 -- statements
 begin perform public.facility_visit_correction_add_statement(d2, 'Jane Doe', doc2, '2026-12-20'); ok := false; exception when sqlstate '22023' then ok := true; end;
 insert into pg_temp.res values ('statement refused when the citation has no section', ok, null);
 begin perform public.facility_visit_correction_add_statement(d1, 'Jane Doe', doc2, (now() at time zone 'America/Los_Angeles')::date + 2); ok := false; exception when sqlstate '22023' then ok := true; end;
 insert into pg_temp.res values ('statement dated in the future refused', ok, null);
 s := public.facility_visit_correction_add_statement(d1, '  Jane   Doe ', doc2, '2026-12-20', '51000000-0000-0000-0000-000000000001');
 b := public.facility_visit_correction_get(d1);
 insert into pg_temp.res values ('statement stored with the database''s own sentence',
   b->'statements'->0->>'statement_text' = 'I, Jane Doe, have read Title 22 CCR 87411(a) and understand it.', b->>'statements');
 insert into pg_temp.res values ('two files attached, statement kind kept',
   jsonb_array_length(b->'files') = 2 and (select count(*) from jsonb_array_elements(b->'files') x where x->>'kind' = 'statement') = 1, b->>'files');
 insert into pg_temp.res values ('no blockers now', jsonb_array_length(b->'blockers') = 0, b->>'blockers');
 insert into pg_temp.res values ('note and file list in the body',
   b->>'body_text' like '%Training was held on Dec 20.%Attached (2): screen.jpg, statement.pdf%', b->>'body_text');

 -- tables are closed to signed-in logins
 begin select count(*) into n from public.facility_visit_correction_email; ok := false; exception when sqlstate '42501' then ok := true; end;
 insert into pg_temp.res values ('email table not readable directly', ok, null);
 begin select count(*) into n from public.facility_visit_correction_statement; ok := false; exception when sqlstate '42501' then ok := true; end;
 insert into pg_temp.res values ('statement table not readable directly', ok, null);
 begin perform public.facility_visit_correction_reply_task(null, now()); ok := false; exception when sqlstate '42501' then ok := true; end;
 insert into pg_temp.res values ('reply_task not callable by a signed-in login', ok, null);
end $$;
reset role;

-- a company name with Sacramento Senior Care in it blocks the send
update public.llc_sender set display_name = 'Sacramento  Senior-Care LLC' where llc_id = 'LLC-0001';
set local role authenticated;
do $$ declare b jsonb; ok boolean; d1 uuid; begin
 select i.v into d1 from pg_temp.ids i where k = 'd1';
 perform pg_temp.as_user('a0000000-0000-0000-0000-000000000005');
 b := public.facility_visit_correction_get(d1);
 insert into pg_temp.res values ('company name saying Sacramento Senior Care blocks',
   b->>'blockers' like '%Sacramento Senior Care in the message, the sender%', b->>'blockers');
 begin perform public.facility_visit_correction_prepare(d1); ok := false; exception when sqlstate '22023' then ok := true; end;
 insert into pg_temp.res values ('prepare refused while blocked', ok, null);
end $$;
reset role;
update public.llc_sender set display_name = 'Sacramento Senior Living' where llc_id = 'LLC-0001';
set local role authenticated;
do $$ declare b jsonb; d1 uuid; begin
 select i.v into d1 from pg_temp.ids i where k = 'd1';
 perform pg_temp.as_user('a0000000-0000-0000-0000-000000000005');
 b := public.facility_visit_correction_get(d1);
 insert into pg_temp.res values ('Sacramento Senior Living (another company) is allowed', jsonb_array_length(b->'blockers') = 0, b->>'blockers');
end $$;
reset role;
update public.llc_sender set display_name = 'Maple Care LLC' where llc_id = 'LLC-0001';

-- prepare, send (simulated crm-send-messages row), record
set local role authenticated;
do $$ declare p jsonb; ok boolean; d1 uuid; begin
 select i.v into d1 from pg_temp.ids i where k = 'd1';
 perform pg_temp.as_user('a0000000-0000-0000-0000-000000000005');
 p := public.facility_visit_correction_prepare(d1);
 insert into pg_temp.ids values ('thread', (p->>'thread_id')::uuid);
 insert into pg_temp.res values ('prepare returns the send: to evaluator, from + reply-to company general address, 2 files',
   p->>'to_email' = 'eval.person@dss.ca.gov' and p->>'from_email' = 'office@maplecare.example' and p->>'reply_to' = 'office@maplecare.example'
   and jsonb_array_length(p->'files') = 2 and p->>'body_html' like '<div%Please see the attached correction for this home.%', p::text);
 begin perform public.facility_visit_correction_record_sent(d1, 're_1'); ok := false; exception when sqlstate 'P0002' then ok := true; end;
 insert into pg_temp.res values ('record refused before the saved copy exists', ok, null);
end $$;
reset role;
do $$ declare th record; tid uuid; begin
 select i.v into tid from pg_temp.ids i where k = 'thread';
 select * into th from public.communication_thread where id = tid;
 insert into pg_temp.res values ('thread is in the company general inbox, matched on the evaluator address',
   th.inbox_type = 'team' and th.department_key = 'workforce' and th.department_inbox_id = 'LLC-0001:general'
   and th.from_email = 'eval.person@dss.ca.gov' and th.normalized_subject = lower(th.subject) and th.to_email = 'office@maplecare.example', row_to_json(th)::text);
 insert into public.communication_message(thread_id, channel, direction, from_email, to_email, subject, body_text, resend_email_id)
 values (tid::text, 'email', 'outbound', 'office@maplecare.example', 'eval.person@dss.ca.gov', th.subject, 'Hello...', 're_1');
end $$;
set local role authenticated;
do $$ declare r jsonb; d1 uuid; begin
 select i.v into d1 from pg_temp.ids i where k = 'd1';
 perform pg_temp.as_user('a0000000-0000-0000-0000-000000000005');
 r := public.facility_visit_correction_record_sent(d1, 're_1');
 insert into pg_temp.res values ('recorded once', (r->>'sent_count')::int = 1, r::text);
 r := public.facility_visit_correction_record_sent(d1, 're_1');
 insert into pg_temp.res values ('recording the same send again changes nothing', (r->>'already_recorded')::boolean and (r->>'sent_count')::int = 1, r::text);
end $$;
reset role;
do $$ declare d record; t record; e record; tid uuid; n int; begin
 select * into d from public.facility_licensing_deficiency where id = (select v from pg_temp.ids where k = 'd1');
 select * into t from public.task where id = d.task_id;
 insert into pg_temp.res values ('citation marked proof submitted, dated today (Pacific)',
   d.status = 'poc_submitted' and d.date_poc_submitted = (now() at time zone 'America/Los_Angeles')::date, d.status || ' ' || d.date_poc_submitted);
 insert into pg_temp.res values ('citation task completed by the send',
   t.status = 'approved' and t.closed_at is not null and exists (select 1 from public.task_event where task_id = t.id and event = 'approved' and detail like 'Proof of correction emailed%'), t.status);
 -- the evaluator replies
 tid := (select v from pg_temp.ids where k = 'thread');
 insert into public.communication_message(thread_id, channel, direction, from_email, to_email, subject, body_text)
 values (tid::text, 'email', 'inbound', 'eval.person@dss.ca.gov', 'office@maplecare.example', 'Re: x', 'Please add a sign-in sheet.');
 select * into e from public.facility_visit_correction_email where thread_id = tid;
 select * into t from public.task where id = e.reply_task_id;
 insert into pg_temp.res values ('reply marks the email and gives the overseer a task due the next work day',
   e.status = 'reply_received' and e.last_reply_at is not null and t.assigned_to = 'a0000000-0000-0000-0000-000000000005'
   and t.task_type = 'facility_visit_correction_reply' and t.status = 'pending' and t.due_date = public.add_work_days((now() at time zone 'America/Los_Angeles')::date, 1)
   and t.title = 'Home #12 Maple: The evaluator replied about a proof of correction', coalesce(t.title,'no task'));
 insert into pg_temp.res values ('reply task does not carry the reply text', t.description not like '%sign-in sheet%', t.description);
 insert into public.communication_message(thread_id, channel, direction, from_email, subject, body_text)
 values (tid::text, 'email', 'inbound', 'eval.person@dss.ca.gov', 'Re: x', 'Also a roster.');
 select count(*) into n from public.task where task_type = 'facility_visit_correction_reply';
 insert into pg_temp.res values ('second reply refreshes the same task', n = 1 and exists (select 1 from public.task_event where task_id = e.reply_task_id and event = 'edited'), n::text);
 -- unrelated inbound mail
 insert into public.communication_message(thread_id, channel, direction, subject) values (gen_random_uuid()::text, 'email', 'inbound', 'hi');
 insert into public.communication_message(thread_id, channel, direction, subject) values ('not-a-uuid', 'email', 'inbound', 'hi');
 insert into public.communication_message(thread_id, channel, direction, subject) values (null, 'email', 'inbound', 'hi');
 select count(*) into n from public.task where task_type = 'facility_visit_correction_reply';
 insert into pg_temp.res values ('other inbound mail makes no task and is not refused', n = 1, n::text);
end $$;

-- send again (back and forth), after the evaluator's address changed
set local role authenticated;
do $$ declare p jsonb; b jsonb; d1 uuid; v uuid; begin
 select i.v into d1 from pg_temp.ids i where k = 'd1'; select i.v into v from pg_temp.ids i where k = 'v';
 perform pg_temp.as_user('a0000000-0000-0000-0000-000000000005');
 perform public.facility_visit_correction_set_inspector(v, 'eval2@dss.ca.gov');
 p := public.facility_visit_correction_prepare(d1);
 insert into pg_temp.res values ('the same conversation is used again', (p->>'thread_id')::uuid = (select i.v from pg_temp.ids i where k = 'thread'), p->>'thread_id');
end $$;
reset role;
do $$ declare tid uuid := (select v from pg_temp.ids where k = 'thread'); begin
 insert into pg_temp.res values ('thread follows the new evaluator address',
   (select from_email from public.communication_thread where id = tid) = 'eval2@dss.ca.gov', null);
 insert into public.communication_message(thread_id, channel, direction, from_email, to_email, subject, resend_email_id)
 values (tid::text, 'email', 'outbound', 'office@maplecare.example', 'eval2@dss.ca.gov', 'x', 're_2');
end $$;
set local role authenticated;
do $$ declare r jsonb; b jsonb; d1 uuid; doc2 uuid; begin
 select i.v into d1 from pg_temp.ids i where k = 'd1'; select i.v into doc2 from pg_temp.ids i where k = 'doc2';
 perform pg_temp.as_user('a0000000-0000-0000-0000-000000000005');
 r := public.facility_visit_correction_record_sent(d1, 're_2');
 b := public.facility_visit_correction_get(d1);
 insert into pg_temp.res values ('second send counted', (r->>'sent_count')::int = 2 and b->>'status' = 'sent', r::text);
 insert into pg_temp.res values ('the whole conversation shows on the citation, in order',
   jsonb_array_length(b->'messages') = 4 and b->'messages'->0->>'direction' = 'outbound' and b->'messages'->1->>'body_text' = 'Please add a sign-in sheet.', b->>'messages');
 perform public.facility_visit_correction_remove_file(d1, doc2);
 b := public.facility_visit_correction_get(d1);
 insert into pg_temp.res values ('removing the statement file removes its statement, document stays on the visit',
   jsonb_array_length(b->'files') = 1 and jsonb_array_length(b->'statements') = 0, b->>'files');
end $$;
reset role;
do $$ declare e record; t record; n int; begin
 select * into e from public.facility_visit_correction_email where deficiency_id = (select v from pg_temp.ids where k = 'd1');
 select * into t from public.task where id = e.reply_task_id;
 insert into pg_temp.res values ('sending again closes the reply task', t.status = 'approved', t.status);
 select count(*) into n from public.facility_document where id = (select v from pg_temp.ids where k = 'doc2');
 insert into pg_temp.res values ('the statement document itself was not deleted', n = 1, n::text);
 -- the citation is removed later: the record of what was sent stays
 delete from public.facility_licensing_deficiency where id = (select v from pg_temp.ids where k = 'd1');
 select count(*) into n from public.facility_visit_correction_email where id = e.id and deficiency_id is null and sent_count = 2;
 insert into pg_temp.res values ('removing the citation keeps the sent-email record', n = 1, n::text);
end $$;

-- a home with no company sender and no address / license
set local role authenticated;
do $$ declare r jsonb; b jsonb; d uuid; begin
 perform pg_temp.as_user('a0000000-0000-0000-0000-000000000003');
 r := public.facility_visit_save('f3000000-0000-0000-0000-000000000003', null, jsonb_build_object('visit_date','2026-12-11','visit_agency','licensing','cited',true),
   jsonb_build_array(jsonb_build_object('deficiency_type','type_b','section_cited','87303','regulation_title','Screens','poc_due_date','2027-01-20')));
 select id into d from public.facility_licensing_deficiency where visit_id = (r->>'visit_id')::uuid;
 b := public.facility_visit_correction_get(d);
 insert into pg_temp.res values ('home without sender, address or license is blocked with plain reasons',
   b->'blockers' ? 'This home''s company has no email address set up to send from.' and b->'blockers' ? 'The home has no address on file.'
   and b->'blockers' ? 'The home has no license number on file.', b->>'blockers');
end $$;
reset role;

-- grants
set local role anon;
do $$ declare ok boolean; begin
 begin perform public.facility_visit_correction_get(gen_random_uuid()); ok := false; exception when sqlstate '42501' then ok := true; end;
 insert into pg_temp.res values ('anon cannot run get', ok, null);
end $$;
reset role;
insert into res select 'no client grant on ' || c.relname, not (has_table_privilege('authenticated', c.oid, 'select') or has_table_privilege('anon', c.oid, 'select')), null
  from pg_class c where c.relname in ('facility_visit_correction_email','facility_visit_correction_file','facility_visit_correction_statement');
insert into res select 'RLS on ' || c.relname, c.relrowsecurity, null
  from pg_class c where c.relname in ('facility_visit_correction_email','facility_visit_correction_file','facility_visit_correction_statement');
insert into res select 'internal fn not executable by authenticated: ' || p.proname, not has_function_privilege('authenticated', p.oid, 'execute'), null
  from pg_proc p where p.proname in ('facility_visit_correction_build','facility_visit_correction_row','facility_visit_correction_sender',
    'facility_visit_correction_reply_task','facility_visit_correction_on_message','facility_visit_correction_gate');
select name, case when ok then 'PASS' else 'FAIL' end as r, coalesce(detail,'') from res order by 2 desc, 1;
select 'FAILS=' || count(*) filter (where not ok) || ' of ' || count(*) from res;
rollback;
