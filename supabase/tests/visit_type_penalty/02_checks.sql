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
declare r jsonb; v uuid; v2 uuid; v3 uuid; pid uuid; t record; n int; ok boolean; names text; mt uuid; pt uuid; s text;
 F1 uuid := 'f1000000-0000-0000-0000-000000000001'; F2 uuid := 'f2000000-0000-0000-0000-000000000002'; F3 uuid := 'f3000000-0000-0000-0000-000000000003';
 EX uuid := 'a0000000-0000-0000-0000-000000000001'; HD uuid := 'a0000000-0000-0000-0000-000000000002';
 TL uuid := 'a0000000-0000-0000-0000-000000000003'; AC uuid := 'a0000000-0000-0000-0000-000000000004';
 OV uuid := 'a0000000-0000-0000-0000-000000000005'; CG uuid := 'a0000000-0000-0000-0000-000000000006';
 OV2 uuid := 'a0000000-0000-0000-0000-000000000007'; S_ADN uuid := '51000000-0000-0000-0000-000000000003';
begin
 perform pg_temp.as_user(TL);
 -- 1. Responsible list at a home whose overseer is set not to take tasks: she is listed, flagged
 select string_agg(display_name || ':' || role || ':' || takes_tasks::text, ',' order by display_name) into names
   from public.facility_visit_responsible_candidates(F2);
 insert into pg_temp.res values ('list shows the no-tasks overseer once, flagged, plus the admin',
   names = 'Ann Nologin:administrator:false,Off Tasks:overseer:false', names);

 -- 2. Technical violation type, task to Home Director when nobody at the home takes tasks
 r := public.facility_visit_save(F2, null, jsonb_build_object('visit_date','2026-12-10','visit_agency','licensing','cited',true),
   jsonb_build_array(jsonb_build_object('deficiency_type','technical','regulation_title','TB test','poc_due_date','2027-01-15','responsible_user_id',OV2)));
 v := (r->>'visit_id')::uuid;
 select tk.* into t from public.task tk join public.facility_licensing_deficiency d on d.task_id = tk.id where d.visit_id = v;
 insert into pg_temp.res values ('technical violation saved, task to Home Director, day before',
   t.assigned_to = HD and t.due_date = '2027-01-14' and t.title = 'Home #13 Oak: Fix TB test.', t.title || ' / ' || t.due_date);
 insert into pg_temp.res values ('task says the responsible person does not take tasks',
   t.description like '%Responsible: Off Tasks. They do not take CRM tasks%', t.description);
 begin
   perform public.facility_visit_save(F2, null, jsonb_build_object('visit_date','2026-12-10','cited',true),
     jsonb_build_array(jsonb_build_object('deficiency_type','type_c','regulation_title','X','poc_due_date','2027-01-15')));
   ok := false; exception when sqlstate '22023' then ok := true; end;
 insert into pg_temp.res values ('unknown citation type refused', ok, null);

 -- 3. Repeat: same "cited for" at the same home within 6 months, any section
 r := public.facility_visit_save(F2, null, jsonb_build_object('visit_date','2027-03-01','visit_agency','licensing','cited',true),
   jsonb_build_array(jsonb_build_object('deficiency_type','type_b','section_cited','87411','regulation_title','tb TEST ','poc_due_date','2027-03-20','responsible_staff_id',S_ADN),
                     jsonb_build_object('deficiency_type','type_b','regulation_title','Fire drill','poc_due_date','2027-03-20')));
 v2 := (r->>'visit_id')::uuid;
 insert into pg_temp.res values ('save reports 1 repeat citation', (r->>'repeat_citations')::int = 1, r::text);
 select tk.title, tk.description into t from public.task tk join public.facility_licensing_deficiency d on d.task_id = tk.id
   where d.visit_id = v2 and d.regulation_title ilike 'tb%';
 insert into pg_temp.res values ('repeat task titled Repeat and explains the penalty',
   t.title like 'Home #13 Oak: Repeat citation - %' and t.description like '%Repeat violation: the same citation was given at this home on Dec 10, 2026%', t.title);
 r := public.facility_visit_save(F2, null, jsonb_build_object('visit_date','2027-07-01','visit_agency','licensing','cited',true),
   jsonb_build_array(jsonb_build_object('deficiency_type','type_b','regulation_title','Fire drill','poc_due_date','2027-07-20')));
 insert into pg_temp.res values ('same citation 4 months later is a repeat', (r->>'repeat_citations')::int = 1, r::text);
 r := public.facility_visit_save(F3, null, jsonb_build_object('visit_date','2027-03-02','visit_agency','licensing','cited',true),
   jsonb_build_array(jsonb_build_object('deficiency_type','type_b','regulation_title','TB test','poc_due_date','2027-03-20')));
 insert into pg_temp.res values ('same citation at another home is not a repeat', (r->>'repeat_citations')::int = 0, r::text);
 r := public.facility_visit_save(F2, null, jsonb_build_object('visit_date','2027-12-01','visit_agency','licensing','cited',true),
   jsonb_build_array(jsonb_build_object('deficiency_type','type_b','regulation_title','TB test','poc_due_date','2027-12-20')));
 insert into pg_temp.res values ('same citation 9 months later is not a repeat', (r->>'repeat_citations')::int = 0, r::text);

 -- 4. Civil penalty: needs amount and date; licensing only
 begin
   perform public.facility_visit_save(F2, null, jsonb_build_object('visit_date','2027-03-15','visit_agency','licensing','cited',false,
     'civil_penalty', jsonb_build_object('imposed',true,'amount','','due_date','2027-04-01')), '[]'::jsonb);
   ok := false; exception when sqlstate '22023' then ok := true; end;
 insert into pg_temp.res values ('penalty without amount refused', ok, null);
 begin
   perform public.facility_visit_save(F2, null, jsonb_build_object('visit_date','2027-03-15','visit_agency','licensing','cited',false,
     'civil_penalty', jsonb_build_object('imposed',true,'amount','150')), '[]'::jsonb);
   ok := false; exception when sqlstate '22023' then ok := true; end;
 insert into pg_temp.res values ('penalty without due date refused', ok, null);
 begin
   perform public.facility_visit_save(F2, null, jsonb_build_object('visit_date','2027-03-05','visit_agency','ombudsman',
     'civil_penalty', jsonb_build_object('imposed',true,'amount','150','due_date','2027-04-01')), '[]'::jsonb);
   ok := false; exception when sqlstate '22023' then ok := true; end;
 insert into pg_temp.res values ('penalty on an ombudsman visit refused', ok, null);

 begin
   perform public.facility_visit_save(F2, null, jsonb_build_object('visit_date','2027-03-15','visit_agency','licensing','cited',false,
     'civil_penalty', jsonb_build_object('imposed',true,'amount','1,000','due_date','2027-04-01')), '[]'::jsonb);
   ok := false; exception when sqlstate '22023' then ok := true; end;
 insert into pg_temp.res values ('amount with a comma refused as not a number', ok, null);
end $$;

do $$
declare r jsonb; v2 uuid; pid uuid; t record; n int; ok boolean; mt uuid; pt uuid; p record;
 F2 uuid := 'f2000000-0000-0000-0000-000000000002';
 EX uuid := 'a0000000-0000-0000-0000-000000000001'; HD uuid := 'a0000000-0000-0000-0000-000000000002';
 TL uuid := 'a0000000-0000-0000-0000-000000000003'; AC uuid := 'a0000000-0000-0000-0000-000000000004';
 OV uuid := 'a0000000-0000-0000-0000-000000000005'; CG uuid := 'a0000000-0000-0000-0000-000000000006';
begin
 perform pg_temp.as_user(TL);
 r := public.facility_visit_save(F2, null, jsonb_build_object('visit_date','2027-03-15','visit_agency','licensing','cited',false,
   'civil_penalty', jsonb_build_object('imposed',true,'amount','150.00','due_date','2027-04-01','notes','repeat TB')), '[]'::jsonb);
 pid := (r->>'civil_penalty_id')::uuid;
 insert into pg_temp.res values ('penalty created', pid is not null, r::text);
 -- the table is not readable directly
 begin select count(*) into n from public.facility_visit_civil_penalty; ok := false;
 exception when sqlstate '42501' then ok := true; end;
 insert into pg_temp.res values ('penalty table not readable directly', ok, null);
end $$;


reset role;
-- owner-side reads to drive the remaining checks
do $$
declare p record; t record; r jsonb; ok boolean; n int; tid uuid;
 F2 uuid := 'f2000000-0000-0000-0000-000000000002'; HD uuid := 'a0000000-0000-0000-0000-000000000002';
 AC uuid := 'a0000000-0000-0000-0000-000000000004'; TL uuid := 'a0000000-0000-0000-0000-000000000003';
 CG uuid := 'a0000000-0000-0000-0000-000000000006';
begin
 select * into p from public.facility_visit_civil_penalty where facility_id = F2;
 select * into t from public.task where id = p.mail_task_id;
 insert into pg_temp.res values ('mail task to Home Director (overseer takes no tasks), due visit + 30',
   t.assigned_to = HD and t.due_date = '2027-04-14' and t.task_type = 'civil_penalty_invoice' and p.status = 'awaiting_invoice',
   t.assigned_to || ' ' || t.due_date || ' ' || p.status);

 -- reads through the RPCs
 perform set_config('role', 'authenticated', true);
 perform pg_temp.as_user(TL);
 select count(*) into n from public.facility_visit_penalties_for_home(F2);
 insert into pg_temp.res values ('Team Lead reads the home''s penalty', n = 1, n::text);
 perform pg_temp.as_user(CG);
 begin perform * from public.facility_visit_penalties_for_home(F2); ok := false; exception when sqlstate '42501' then ok := true; end;
 insert into pg_temp.res values ('caregiver refused the home''s penalties', ok, null);
 begin perform * from public.civil_penalty_list(); ok := false; exception when sqlstate '42501' then ok := true; end;
 insert into pg_temp.res values ('caregiver refused the payout list', ok, null);
 perform pg_temp.as_user(TL);
 begin perform * from public.civil_penalty_list(); ok := false; exception when sqlstate '42501' then ok := true; end;
 insert into pg_temp.res values ('Team Lead refused the payout list', ok, null);
 perform pg_temp.as_user(AC);
 select count(*) into n from public.civil_penalty_list() x where x.company_name = 'Maple Care LLC' and x.amount = 150 and x.status = 'awaiting_invoice';
 insert into pg_temp.res values ('accounting sees it on the payout list with company', n = 1, n::text);

 -- notice upload path rules
 perform pg_temp.as_user(TL);
 insert into storage.objects(bucket_id, name, owner, owner_id) values ('facility-documents', F2 || '/civil_penalty/' || p.id || '/n.jpg', TL, TL::text);
 insert into storage.objects(bucket_id, name, owner, owner_id) values ('facility-documents', F2 || '/licensing_visit/x.jpg', TL, TL::text);
 perform pg_temp.as_user(TL);
 tid := public.facility_visit_penalty_attach(p.id, 'notice', F2 || '/civil_penalty/' || p.id || '/n.jpg', 'n.jpg', 'image/jpeg', 10);
 insert into pg_temp.res values ('Team Lead attaches the notice', tid is not null, null);
 begin perform public.facility_visit_penalty_attach(p.id, 'notice', F2 || '/licensing_visit/x.jpg', 'x.jpg'); ok := false;
 exception when sqlstate '22023' then ok := true; end;
 insert into pg_temp.res values ('file outside the penalty folder refused', ok, null);
 perform pg_temp.as_user(AC);
 select jsonb_array_length(files) into n from public.civil_penalty_list() x where x.id = p.id;
 insert into pg_temp.res values ('payout list carries the notice file', n = 1, coalesce(n::text,'null'));

 -- 5. Mark the mail task done -> accounting gets the pay task
 perform pg_temp.as_user(HD);
 reset role;
 update public.task set status = 'approved', closed_at = now() where id = p.mail_task_id;
 select * into p from public.facility_visit_civil_penalty where id = p.id;
 select * into t from public.task where id = p.pay_task_id;
 insert into pg_temp.res values ('mail task done -> ready to pay, pay task to accounting due on the penalty date',
   p.status = 'ready_to_pay' and t.assigned_to = AC and t.due_date = '2027-04-01' and t.task_type = 'civil_penalty_payment',
   p.status || ' ' || coalesce(t.assigned_to::text,'none'));

 -- 6. Mark paid: accounting only, needs a note and a past date; closes the pay task
 perform set_config('role', 'authenticated', true);
 perform pg_temp.as_user(TL);
 begin perform public.civil_penalty_mark_paid(p.id, '2026-12-01', 'check 101'); ok := false; exception when sqlstate '42501' then ok := true; end;
 insert into pg_temp.res values ('Team Lead cannot mark paid', ok, null);
 perform pg_temp.as_user(AC);
 begin perform public.civil_penalty_mark_paid(p.id, '2026-12-01', ''); ok := false; exception when sqlstate '22023' then ok := true; end;
 insert into pg_temp.res values ('mark paid needs a note', ok, null);
 begin perform public.civil_penalty_mark_paid(p.id, '2099-01-01', 'check 101'); ok := false; exception when sqlstate '22023' then ok := true; end;
 insert into pg_temp.res values ('mark paid refuses a future date', ok, null);
 r := public.civil_penalty_mark_paid(p.id, '2026-12-01', 'check 101');
 reset role;
 select * into p from public.facility_visit_civil_penalty where id = p.id;
 select * into t from public.task where id = p.pay_task_id;
 insert into pg_temp.res values ('marked paid, pay task closed approved', p.status = 'paid' and t.status = 'approved', p.status || ' ' || t.status);

 -- 7. A paid penalty cannot be unchecked or changed
 perform set_config('role', 'authenticated', true);
 perform pg_temp.as_user(TL);
 begin perform public.facility_visit_save(F2, p.visit_id, jsonb_build_object('visit_date','2027-03-15','visit_agency','licensing','cited',false,
     'civil_penalty', jsonb_build_object('imposed',false)), '[]'::jsonb); ok := false; exception when sqlstate '22023' then ok := true; end;
 insert into pg_temp.res values ('paid penalty cannot be taken off', ok, null);
 reset role;
end $$;

-- 8. Penalty taken off cancels the mail task; overseer cannot take it off; pay-task done marks paid
do $$
declare r jsonb; v uuid; pid uuid; p record; t record; ok boolean;
 F1 uuid := 'f1000000-0000-0000-0000-000000000001'; TL uuid := 'a0000000-0000-0000-0000-000000000003';
 OV uuid := 'a0000000-0000-0000-0000-000000000005';
begin
 perform set_config('role', 'authenticated', true);
 perform pg_temp.as_user(OV);
 r := public.facility_visit_save(F1, null, jsonb_build_object('visit_date','2027-02-01','visit_agency','licensing','cited',false,
   'civil_penalty', jsonb_build_object('imposed',true,'amount','300','due_date','2027-03-01')), '[]'::jsonb);
 pid := (r->>'civil_penalty_id')::uuid; v := (r->>'visit_id')::uuid;
 reset role;
 select * into p from public.facility_visit_civil_penalty where id = pid;
 select * into t from public.task where id = p.mail_task_id;
 insert into pg_temp.res values ('overseer records a penalty; the mail task is hers', t.assigned_to = OV, coalesce(t.assigned_to::text,'none'));
 perform set_config('role', 'authenticated', true);
 begin perform public.facility_visit_save(F1, v, jsonb_build_object('visit_date','2027-02-01','visit_agency','licensing','cited',false,
     'civil_penalty', jsonb_build_object('imposed',false)), '[]'::jsonb); ok := false; exception when sqlstate '42501' then ok := true; end;
 insert into pg_temp.res values ('overseer cannot take a penalty off', ok, null);
 perform pg_temp.as_user(TL);
 perform public.facility_visit_save(F1, v, jsonb_build_object('visit_date','2027-02-01','visit_agency','licensing','cited',false,
   'civil_penalty', jsonb_build_object('imposed',false)), '[]'::jsonb);
 reset role;
 select * into p from public.facility_visit_civil_penalty where id = pid;
 select * into t from public.task where id = p.mail_task_id;
 insert into pg_temp.res values ('taken off: penalty cancelled, mail task cancelled', p.status = 'cancelled' and t.status = 'cancelled', p.status || ' ' || t.status);
 perform set_config('role', 'authenticated', true);
 perform public.facility_visit_save(F1, v, jsonb_build_object('visit_date','2027-02-01','visit_agency','licensing','cited',false,
   'civil_penalty', jsonb_build_object('imposed',true,'amount','300','due_date','2027-03-01')), '[]'::jsonb);
 reset role;
 select * into p from public.facility_visit_civil_penalty where id = pid;
 select * into t from public.task where id = p.mail_task_id;
 insert into pg_temp.res values ('put back on: awaiting invoice, a new open mail task', p.status = 'awaiting_invoice' and t.status = 'pending', p.status || ' ' || t.status);
 update public.task set status = 'approved' where id = p.mail_task_id;
 select * into p from public.facility_visit_civil_penalty where id = pid;
 perform set_config('role', 'authenticated', true);
 begin update public.task set status = 'approved' where id = p.pay_task_id; ok := false; exception when sqlstate '42501' then ok := true; end;
 reset role;
 insert into pg_temp.res values ('a signed-in login cannot tick the pay task done (Mark paid does that)', ok, null);
 update public.task set status = 'approved' where id = p.pay_task_id;
 select * into p from public.facility_visit_civil_penalty where id = pid;
 insert into pg_temp.res values ('even an owner write closing the pay task does not mark the penalty paid', p.status = 'ready_to_pay', p.status);
end $$;

-- 10. task wording (owner rule 2026-12-29) and deleting a visit
do $$ declare r jsonb; v uuid; t public.task; ok boolean; n int;
  F2 uuid := 'f2000000-0000-0000-0000-000000000002'; HD uuid := 'a0000000-0000-0000-0000-000000000002';
  EX uuid := 'a0000000-0000-0000-0000-000000000001'; OV1 uuid := 'a0000000-0000-0000-0000-000000000005';
begin
 perform pg_temp.as_user(EX); perform set_config('role', 'authenticated', true);
 r := public.facility_visit_save(F2, null, jsonb_build_object('visit_date','2027-05-01','visit_agency','licensing','cited',true,
        'civil_penalty', jsonb_build_object('imposed',false)),
   jsonb_build_array(
     jsonb_build_object('deficiency_type','type_b','regulation_title','Resident records incomplete','section_cited','87506(a)',
       'deficiency_text','Two of six files were missing signatures.',
       'poc_text','Have the responsible party sign the admission agreement. Send a copy to the evaluator.','poc_due_date','2027-05-20'),
     jsonb_build_object('deficiency_type','type_a','regulation_title','Fire clearance','poc_due_date','2027-05-03')));
 reset role;
 v := (r->>'visit_id')::uuid;
 select count(*) into n from public.task tk join public.facility_licensing_deficiency d on d.task_id = tk.id where d.visit_id = v and tk.status = 'pending';
 insert into pg_temp.res values ('two citations make two separate tasks', n = 2, n::text);
 select tk.* into t from public.task tk join public.facility_licensing_deficiency d on d.task_id = tk.id
  where d.visit_id = v and d.section_cited = '87506(a)';
 insert into pg_temp.res values ('task header is the first step of the plan',
   t.title = 'Home #13 Oak: Have the responsible party sign the admission agreement.', t.title);
 insert into pg_temp.res values ('task body says what happened and the whole plan',
   t.description like 'WHAT HAPPENED%Licensing visit on May 01, 2027 at Home #13 Oak.%Type B citation, section 87506(a): Resident records incomplete.%What the evaluator wrote: Two of six files%WHAT TO DO%Have the responsible party sign the admission agreement. Send a copy to the evaluator.%Correction due May 20, 2027.%',
   t.description);
 -- delete: an overseer is refused, a licensing seat deletes, its tasks are cancelled
 perform pg_temp.as_user(OV1); perform set_config('role', 'authenticated', true);
 begin perform public.facility_visit_delete(v); ok := false; exception when sqlstate '42501' then ok := true; end;
 reset role;
 insert into pg_temp.res values ('an overseer cannot delete a visit', ok, null);
 perform pg_temp.as_user(HD); perform set_config('role', 'authenticated', true);
 r := public.facility_visit_delete(v);
 reset role;
 select count(*) into n from public.facility_licensing_visit where id = v;
 insert into pg_temp.res values ('a licensing seat deletes the visit', (r->>'ok')::boolean and n = 0, r::text);
 select count(*) into n from public.task where id = t.id and status = 'cancelled';
 insert into pg_temp.res values ('the deleted visit''s tasks are cancelled', n = 1 and (r->>'tasks_cancelled')::int = 2, r::text);
end $$;

do $$ declare r jsonb; v uuid; pid uuid; n int;
  F1 uuid := 'f1000000-0000-0000-0000-000000000001'; EX uuid := 'a0000000-0000-0000-0000-000000000001';
begin
 perform pg_temp.as_user(EX); perform set_config('role', 'authenticated', true);
 r := public.facility_visit_save(F1, null, jsonb_build_object('visit_date','2027-06-01','visit_agency','licensing','cited',false,
        'civil_penalty', jsonb_build_object('imposed',true,'amount','100','due_date','2027-07-01')), '[]'::jsonb);
 reset role;
 v := (r->>'visit_id')::uuid; pid := (r->>'civil_penalty_id')::uuid;
 update public.task set status = 'approved' where id = (select mail_task_id from public.facility_visit_civil_penalty where id = pid);
 perform pg_temp.as_user(EX); perform set_config('role', 'authenticated', true);
 r := public.facility_visit_delete(v);
 reset role;
 select count(*) into n from public.facility_licensing_visit where id = v;
 insert into pg_temp.res values ('a visit whose penalty is ready to pay is not deleted', not (r->>'ok')::boolean and n = 1, r::text);
end $$;

set local role anon;
do $$ declare ok boolean; begin
 begin perform public.facility_visit_delete(gen_random_uuid()); ok := false; exception when sqlstate '42501' then ok := true; end;
 insert into pg_temp.res values ('anon cannot delete a visit', ok, null);
end $$;
reset role;

-- 11. a home with no overseer login at all (live Home #27 on 2026-12-29): the citation task goes to the Home Director
do $$ declare r jsonb; v uuid; t public.task;
  F3 uuid := 'f3000000-0000-0000-0000-000000000003'; HD uuid := 'a0000000-0000-0000-0000-000000000002';
  EX uuid := 'a0000000-0000-0000-0000-000000000001';
begin
 perform pg_temp.as_user(EX); perform set_config('role', 'authenticated', true);
 r := public.facility_visit_save(F3, null, jsonb_build_object('visit_date','2027-05-02','visit_agency','licensing','cited',true,
        'civil_penalty', jsonb_build_object('imposed',false)),
   jsonb_build_array(jsonb_build_object('deficiency_type','type_b','regulation_title','Medication log','poc_due_date','2027-05-20')));
 reset role;
 v := (r->>'visit_id')::uuid;
 select tk.* into t from public.task tk join public.facility_licensing_deficiency d on d.task_id = tk.id where d.visit_id = v;
 insert into pg_temp.res values ('home with no overseer: citation task goes to the Home Director',
   t.id is not null and t.assigned_to = HD and t.status = 'pending', coalesce(t.assigned_to::text, 'no task'));
end $$;

-- 12. adversarial cases from the independent review (2026-12-29)
do $$ declare r jsonb; v uuid; pid uuid; p record; ok boolean; n int; tid uuid; msg text;
  F1 uuid := 'f1000000-0000-0000-0000-000000000001'; EX uuid := 'a0000000-0000-0000-0000-000000000001';
  TL uuid := 'a0000000-0000-0000-0000-000000000003'; AC uuid := 'a0000000-0000-0000-0000-000000000004';
  OV uuid := 'a0000000-0000-0000-0000-000000000005'; CG uuid := 'a0000000-0000-0000-0000-000000000006';
begin
 perform pg_temp.as_user(TL); perform set_config('role', 'authenticated', true);
 r := public.facility_visit_save(F1, null, jsonb_build_object('visit_date','2027-07-01','visit_agency','licensing','cited',false,
        'civil_penalty', jsonb_build_object('imposed',true,'amount','250.50','due_date','2027-08-01')), '[]'::jsonb);
 reset role;
 v := (r->>'visit_id')::uuid; pid := (r->>'civil_penalty_id')::uuid;
 select * into p from public.facility_visit_civil_penalty where id = pid;
 insert into pg_temp.res values ('amount stored exactly as typed', p.amount = 250.50, p.amount::text);

 -- B1: a forged civil penalty task is refused, and so is re-typing an ordinary task into one
 perform pg_temp.as_user(CG); perform set_config('role', 'authenticated', true);
 begin
   insert into public.task (title, task_type, source_entity_type, source_entity_id, due_date, assigned_to, acceptance_criteria, status)
   values ('x', 'civil_penalty_invoice', 'facility_visit_civil_penalty', pid, '2027-08-01', CG, 'x', 'pending');
   ok := false;
 exception when sqlstate '42501' then ok := true; end;
 insert into pg_temp.res values ('a forged civil penalty task is refused', ok, null);
 reset role;
 insert into public.task (title, task_type, due_date, assigned_to, acceptance_criteria, status)
 values ('plain', 'task', '2027-08-01', CG, 'x', 'pending') returning id into tid;
 perform set_config('role', 'authenticated', true);
 begin
   update public.task set task_type = 'civil_penalty_invoice', source_entity_type = 'facility_visit_civil_penalty', source_entity_id = pid where id = tid;
   ok := false;
 exception when sqlstate '42501' then ok := true; end;
 reset role;
 insert into pg_temp.res values ('re-typing a task into a civil penalty task is refused', ok, null);
 -- even if such a row existed (owner write), approving it does not move the penalty: only the penalty's own mail task does
 update public.task set task_type = 'civil_penalty_invoice', source_entity_type = 'facility_visit_civil_penalty', source_entity_id = pid where id = tid;
 update public.task set status = 'approved' where id = tid;
 select * into p from public.facility_visit_civil_penalty where id = pid;
 insert into pg_temp.res values ('approving a stray penalty-typed task does not move the penalty', p.status = 'awaiting_invoice', p.status);
 perform set_config('role', 'authenticated', true);
 begin update public.task set title = 'changed' where id = p.mail_task_id; ok := false; exception when sqlstate '42501' then ok := true; end;
 reset role;
 insert into pg_temp.res values ('the mail task wording cannot be edited directly', ok, null);

 -- amount parsing: refused, never rounded
 perform pg_temp.as_user(TL); perform set_config('role', 'authenticated', true);
 begin perform public.facility_visit_save(F1, v, jsonb_build_object('visit_date','2027-07-01','visit_agency','licensing','cited',false,
     'civil_penalty', jsonb_build_object('imposed',true,'amount','100.005','due_date','2027-08-01')), '[]'::jsonb); ok := false;
 exception when sqlstate '22023' then ok := true; end;
 insert into pg_temp.res values ('amount 100.005 refused, not rounded', ok, null);
 begin perform public.facility_visit_save(F1, v, jsonb_build_object('visit_date','2027-07-01','visit_agency','licensing','cited',false,
     'civil_penalty', jsonb_build_object('imposed',true,'amount','1e3','due_date','2027-08-01')), '[]'::jsonb); ok := false;
 exception when sqlstate '22023' then ok := true; end;
 insert into pg_temp.res values ('amount 1e3 refused', ok, null);
 begin perform public.facility_visit_save(F1, v, jsonb_build_object('visit_date','2027-07-01','visit_agency','licensing','cited',false,
     'civil_penalty', jsonb_build_object('imposed',true,'amount','1000000','due_date','2027-08-01')), '[]'::jsonb); ok := false;
 exception when sqlstate '22023' then ok := true; get stacked diagnostics msg = message_text; end;
 insert into pg_temp.res values ('amount of $1,000,000 refused with a plain message', ok and msg like '%under $1,000,000%', msg);
 -- S4: a visit with a live penalty cannot become an ombudsman visit (with or without the penalty key)
 begin perform public.facility_visit_save(F1, v, jsonb_build_object('visit_date','2027-07-01','visit_agency','ombudsman','cited',false), '[]'::jsonb); ok := false;
 exception when sqlstate '22023' then ok := true; end;
 insert into pg_temp.res values ('a visit with a civil penalty cannot switch to ombudsman', ok, null);
 reset role;

 -- move it to ready to pay (the penalty's own mail task, ticked by the overseer)
 update public.task set status = 'approved' where id = (select mail_task_id from public.facility_visit_civil_penalty where id = pid);
 select * into p from public.facility_visit_civil_penalty where id = pid;
 insert into pg_temp.res values ('its own mail task moves it to ready to pay', p.status = 'ready_to_pay', p.status);

 -- S2: while accounting is paying, a non-accounting seat cannot change the amount or due date
 perform pg_temp.as_user(TL); perform set_config('role', 'authenticated', true);
 begin perform public.facility_visit_save(F1, v, jsonb_build_object('visit_date','2027-07-01','visit_agency','licensing','cited',false,
     'civil_penalty', jsonb_build_object('imposed',true,'amount','999','due_date','2027-08-01')), '[]'::jsonb); ok := false;
 exception when sqlstate '42501' then ok := true; end;
 insert into pg_temp.res values ('ready to pay: Team Lead cannot change the amount', ok, null);
 -- the same save with the amount unchanged still works (notes, other fields)
 r := public.facility_visit_save(F1, v, jsonb_build_object('visit_date','2027-07-01','visit_agency','licensing','cited',false,'notes','n',
     'civil_penalty', jsonb_build_object('imposed',true,'amount','250.50','due_date','2027-08-01')), '[]'::jsonb);
 insert into pg_temp.res values ('ready to pay: an unchanged amount still saves', (r->>'visit_id')::uuid = v, r::text);
 -- S3: nor take it off
 begin perform public.facility_visit_save(F1, v, jsonb_build_object('visit_date','2027-07-01','visit_agency','licensing','cited',false,
     'civil_penalty', jsonb_build_object('imposed',false)), '[]'::jsonb); ok := false;
 exception when sqlstate '42501' then ok := true; end;
 insert into pg_temp.res values ('ready to pay: Team Lead cannot take the penalty off', ok, null);
 -- a penalty seat that can also open visits (an executive) may change it; the open pay task follows it
 perform pg_temp.as_user(EX);
 begin
   perform public.facility_visit_save(F1, v, jsonb_build_object('visit_date','2027-07-01','visit_agency','licensing','cited',false,
       'civil_penalty', jsonb_build_object('imposed',true,'amount','275.00','due_date','2027-08-15')), '[]'::jsonb);
   ok := true; msg := null;
 exception when others then ok := false; get stacked diagnostics msg = message_text; end;
 reset role;
 select * into p from public.facility_visit_civil_penalty where id = pid;
 select count(*) into n from public.task where id = p.pay_task_id and title like '%$275.00%' and due_date = '2027-08-15' and status = 'pending';
 insert into pg_temp.res values ('an executive changes the amount; the pay task title and due date follow',
   ok and p.amount = 275 and n = 1, coalesce(msg, p.amount::text || ' ' || n));

 -- S1: a direct delete of the visit (as a licensing seat, or by cascade as owner) cannot drop a penalty accounting is paying
 perform pg_temp.as_user(TL); perform set_config('role', 'authenticated', true);
 begin delete from public.facility_licensing_visit where id = v; ok := false; exception when sqlstate '42501' then ok := true; end;
 reset role;
 insert into pg_temp.res values ('a direct visit delete cannot drop a ready-to-pay penalty', ok, null);
 begin delete from public.facility_licensing_visit where id = v; ok := false; exception when sqlstate '42501' then ok := true; end;
 select count(*) into n from public.facility_visit_civil_penalty where id = pid;
 insert into pg_temp.res values ('even an owner cascade cannot drop it', ok and n = 1, n::text);

 -- pay it the right way; the paid penalty is still kept on a delete attempt
 perform pg_temp.as_user(AC); perform set_config('role', 'authenticated', true);
 r := public.civil_penalty_mark_paid(pid, '2026-12-01', 'check 202');
 reset role;
 select * into p from public.facility_visit_civil_penalty where id = pid;
 select count(*) into n from public.task where id = p.pay_task_id and status = 'approved';
 insert into pg_temp.res values ('Mark paid records it and closes the pay task', p.status = 'paid' and n = 1, p.status || ' ' || n);
 begin delete from public.facility_licensing_visit where id = v; ok := false; exception when sqlstate '42501' then ok := true; end;
 insert into pg_temp.res values ('a paid penalty cannot be dropped by a cascade', ok, null);
end $$;

-- 13. second review (2026-12-29): re-imposing after accounting had it; a live penalty blocks a visit delete
do $$ declare r jsonb; v uuid; pid uuid; p record; ok boolean; n int;
  F1 uuid := 'f1000000-0000-0000-0000-000000000001'; EX uuid := 'a0000000-0000-0000-0000-000000000001';
  OV uuid := 'a0000000-0000-0000-0000-000000000005'; TL uuid := 'a0000000-0000-0000-0000-000000000003';
begin
 perform pg_temp.as_user(OV); perform set_config('role', 'authenticated', true);
 r := public.facility_visit_save(F1, null, jsonb_build_object('visit_date','2027-08-01','visit_agency','licensing','cited',false,
        'civil_penalty', jsonb_build_object('imposed',true,'amount','300','due_date','2027-09-01')), '[]'::jsonb);
 reset role;
 v := (r->>'visit_id')::uuid; pid := (r->>'civil_penalty_id')::uuid;
 -- awaiting invoice: neither the delete function nor a direct delete can drop it
 perform pg_temp.as_user(TL); perform set_config('role', 'authenticated', true);
 r := public.facility_visit_delete(v);
 begin delete from public.facility_licensing_visit where id = v; ok := false; exception when sqlstate '42501' then ok := true; end;
 reset role;
 select count(*) into n from public.facility_visit_civil_penalty where id = pid;
 insert into pg_temp.res values ('a penalty awaiting its invoice blocks a visit delete (function and direct)',
   not (r->>'ok')::boolean and ok and n = 1, r::text);
 update public.task set status = 'approved' where id = (select mail_task_id from public.facility_visit_civil_penalty where id = pid);
 perform pg_temp.as_user(EX); perform set_config('role', 'authenticated', true);
 perform public.facility_visit_save(F1, v, jsonb_build_object('visit_date','2027-08-01','visit_agency','licensing','cited',false,
   'civil_penalty', jsonb_build_object('imposed',false)), '[]'::jsonb);
 perform pg_temp.as_user(OV);
 begin perform public.facility_visit_save(F1, v, jsonb_build_object('visit_date','2027-08-01','visit_agency','licensing','cited',false,
     'civil_penalty', jsonb_build_object('imposed',true,'amount','5','due_date','2026-12-31')), '[]'::jsonb); ok := false;
 exception when sqlstate '42501' then ok := true; end;
 reset role;
 select * into p from public.facility_visit_civil_penalty where id = pid;
 insert into pg_temp.res values ('overseer cannot put back a penalty that already went to accounting',
   ok and p.status = 'cancelled' and p.amount = 300, p.status || ' ' || p.amount);
 -- taken off (cancelled), the visit can be deleted
 perform pg_temp.as_user(TL); perform set_config('role', 'authenticated', true);
 r := public.facility_visit_delete(v);
 reset role;
 insert into pg_temp.res values ('once the penalty is taken off the visit can be deleted', (r->>'ok')::boolean, r::text);
end $$;

-- 9. grants
set local role anon;
do $$ declare ok boolean; begin
 begin perform * from public.civil_penalty_list(); ok := false; exception when sqlstate '42501' then ok := true; end;
 insert into pg_temp.res values ('anon cannot run the payout list', ok, null);
end $$;
reset role;
select name, case when ok then 'PASS' else 'FAIL' end as r, coalesce(detail,'') from res order by 2 desc, 1;
select 'FAILS=' || count(*) filter (where not ok) from res;
rollback;
