-- Seed: overseer A has homes 14 and 22 alone; home 7 has two overseers (A and B); C is excluded (home 5). Then checks.
insert into public.user_profile values
 ('a0000000-0000-0000-0000-000000000000','a@x',true,false,now()-interval '3 day'),
 ('b0000000-0000-0000-0000-000000000000','b@x',true,false,now()-interval '2 day'),
 ('c0000000-0000-0000-0000-000000000000','c@x',true,true ,now()),
 ('d0000000-0000-0000-0000-000000000000','admin@x',true,false,now()-interval '9 day');
insert into public.functional_assignment values ('a@x','home_overseer'),('b@x','home_overseer'),('c@x','home_overseer'),('admin@x','app_manager');
insert into public.facility values
 ('f0000000-0000-0000-0000-000000000014','active','main','14'),('f0000000-0000-0000-0000-000000000022','active','main','22'),
 ('f0000000-0000-0000-0000-000000000007','active','main','7'),('f0000000-0000-0000-0000-000000000005','active','main','5');
insert into public.overseer_home values
 ('a0000000-0000-0000-0000-000000000000','f0000000-0000-0000-0000-000000000014'),('a0000000-0000-0000-0000-000000000000','f0000000-0000-0000-0000-000000000022'),
 ('a0000000-0000-0000-0000-000000000000','f0000000-0000-0000-0000-000000000007'),('b0000000-0000-0000-0000-000000000000','f0000000-0000-0000-0000-000000000007'),
 ('c0000000-0000-0000-0000-000000000000','f0000000-0000-0000-0000-000000000005');
insert into public.resident values
 ('e0000000-0000-0000-0000-000000000001','Ann','Lee','f0000000-0000-0000-0000-000000000014'),
 ('e0000000-0000-0000-0000-000000000002','Bob','Ray','f0000000-0000-0000-0000-000000000014'),
 ('e0000000-0000-0000-0000-000000000003','Cy','Doe','f0000000-0000-0000-0000-000000000022'),
 ('e0000000-0000-0000-0000-000000000004','Di','Fox','f0000000-0000-0000-0000-000000000007');
insert into public.lic602_record values ('10000000-0000-0000-0000-000000000001','2026-12-05'),('10000000-0000-0000-0000-000000000003','2026-12-01'),('10000000-0000-0000-0000-000000000004','2026-12-01');
insert into public.lic603_record values ('20000000-0000-0000-0000-000000000001','2027-01-28');
insert into public.tb_test_record values ('30000000-0000-0000-0000-000000000002','2026-11-30');
insert into public.system_alert (alert_domain, context_key, resident_id, source_entity_type, source_entity_id) values
 ('compliance','lic602_expiry_expired_x','e0000000-0000-0000-0000-000000000001','lic602_record','10000000-0000-0000-0000-000000000001'),
 ('compliance','lic602_expiry_15_y'     ,'e0000000-0000-0000-0000-000000000001','lic602_record','10000000-0000-0000-0000-000000000001'), -- same form twice: one line
 ('compliance','lic603_expiry_30_x'     ,'e0000000-0000-0000-0000-000000000001','lic603_record','20000000-0000-0000-0000-000000000001'),
 ('compliance','tb_test_expired_x'      ,'e0000000-0000-0000-0000-000000000002','tb_test_record','30000000-0000-0000-0000-000000000002'),
 ('compliance','lic602_expiry_expired_z','e0000000-0000-0000-0000-000000000003','lic602_record','10000000-0000-0000-0000-000000000003'),
 ('compliance','lic602_expiry_expired_w','e0000000-0000-0000-0000-000000000004','lic602_record','10000000-0000-0000-0000-000000000004'), -- home with two overseers
 ('billing'   ,'lic602_expiry_expired_q','e0000000-0000-0000-0000-000000000002','lic602_record','10000000-0000-0000-0000-000000000001'); -- wrong domain
-- Cy Doe's 602 at home 22 is already on an open walkthrough task.
insert into public.task (title, description, task_type, status, facility_id, assigned_to)
values ('Resident file: LIC 602 (Out of date)', E'Home #22 walkthrough, Dec 21\nFor: Cy Doe\nx', 'walkthrough_item','pending','f0000000-0000-0000-0000-000000000022','a0000000-0000-0000-0000-000000000000');

do $$
declare n int; d text; t uuid;
begin
  -- 1. dry run writes nothing and proposes exactly one task (home 14)
  select count(*) into n from public.generate_overseer_form_renewal_tasks(true, '2026-12-29') where action = 'would create';
  if n <> 1 then raise exception 'FAIL 1: would create = %', n; end if;
  if exists (select 1 from public.task where task_type = 'overseer_form_renewals') then raise exception 'FAIL 1b: dry run wrote'; end if;
  raise notice 'PASS 1 dry run: 1 would create, nothing written';

  -- 2. real run: one task for home 14, 3 lines, due +5, reviewer = assignee, none for 22 (covered), 7 (two overseers), 5 (excluded)
  perform public.generate_overseer_form_renewal_tasks(false, '2026-12-29');
  select count(*) into n from public.task where task_type = 'overseer_form_renewals';
  if n <> 1 then raise exception 'FAIL 2: tasks = %', n; end if;
  select id, description into t, d from public.task where task_type = 'overseer_form_renewals'
    and facility_id = 'f0000000-0000-0000-0000-000000000014' and assigned_to = 'a0000000-0000-0000-0000-000000000000'
    and reviewer_id = assigned_to and due_date = '2027-01-03' and title = 'Resident forms to renew - Home #14'
    and assigned_by = 'd0000000-0000-0000-0000-000000000000';
  if t is null then raise exception 'FAIL 2b: task fields'; end if;
  if d not like '%- Ann Lee - LIC 602 expired Dec 5, 2026%' or d not like '%- Ann Lee - LIC 603A expires Jan 28, 2027%'
     or d not like '%- Bob Ray - TB test expired Nov 30, 2026%' or (length(d) - length(replace(d, chr(10)||'- ', ''))) / 3 <> 3
  then raise exception 'FAIL 2c: description %', d; end if;
  raise notice 'PASS 2 one task, home 14, 3 lines, covered/shared/excluded homes skipped';

  -- 3. re-run: nothing new, unchanged
  perform public.generate_overseer_form_renewal_tasks(false, '2026-12-29');
  select count(*) into n from public.task where task_type = 'overseer_form_renewals';
  if n <> 1 then raise exception 'FAIL 3: tasks = %', n; end if;
  raise notice 'PASS 3 re-run creates nothing';

  -- 4. Ann's 602 renewed (alerts resolved) -> list rewritten to 2 lines
  update public.system_alert set resolved_at = now() where context_key like 'lic602_expiry_%' and resident_id = 'e0000000-0000-0000-0000-000000000001';
  perform public.generate_overseer_form_renewal_tasks(false, '2026-12-30');
  select description into d from public.task where id = t;
  if d like '%LIC 602%' or d not like '%LIC 603A%' then raise exception 'FAIL 4: %', d; end if;
  raise notice 'PASS 4 list updates when a form is renewed';

  -- 5. everything renewed -> task closes itself, one task_event
  update public.system_alert set resolved_at = now() where resolved_at is null;
  perform public.generate_overseer_form_renewal_tasks(false, '2026-12-31');
  if (select status from public.task where id = t) <> 'approved' or (select closed_at from public.task where id = t) is null
  then raise exception 'FAIL 5: status'; end if;
  if (select count(*) from public.task_event where task_id = t and event = 'auto_closed') <> 1 then raise exception 'FAIL 5b'; end if;
  raise notice 'PASS 5 auto-close';

  -- 6. she marks done while forms remain -> no second task the same week, a new one next week
  insert into public.system_alert (alert_domain, context_key, resident_id, source_entity_type, source_entity_id)
  values ('compliance','tb_test_expired_n','e0000000-0000-0000-0000-000000000002','tb_test_record','30000000-0000-0000-0000-000000000002');
  -- same week as the closed one (week of Dec 28): skipped
  select count(*) into n from public.generate_overseer_form_renewal_tasks(false, '2027-01-01') where action like 'skipped: closed earlier%';
  if n <> 1 then raise exception 'FAIL 6: %', n; end if;
  select count(*) into n from public.generate_overseer_form_renewal_tasks(false, '2027-01-04') where action = 'created';
  if n <> 1 then raise exception 'FAIL 6b: next week created %', n; end if;
  raise notice 'PASS 6 one per home per week after Mark done';

  -- 7. refresh_compliance_alerts reports the step
  if public.refresh_compliance_alerts() not like '%form_renewal_tasks: %' then raise exception 'FAIL 7'; end if;
  raise notice 'PASS 7 daily job runs the step';

  -- 8. grants: nobody but the owner can run it
  if has_function_privilege('authenticated','public.generate_overseer_form_renewal_tasks(boolean,date)','execute')
     or has_function_privilege('anon','public.generate_overseer_form_renewal_tasks(boolean,date)','execute')
  then raise exception 'FAIL 8: grants'; end if;
  raise notice 'PASS 8 not executable by anon/authenticated';
  raise notice 'RESULT: 8 PASS, 0 FAIL';
end $$;
