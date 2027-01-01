-- People shaped like live: two Placement agents (main role), one RSC (main role), four logins holding Placement
-- or RSC only as a backup, one inactive Placement agent, one excluded backup.
insert into user_profile(id,email,is_active,exclude_from_task_assignment) values
 ('00000000-0000-0000-0000-0000000000a1','pa1@x',true,false),
 ('00000000-0000-0000-0000-0000000000a2','pa2@x',true,false),
 ('00000000-0000-0000-0000-0000000000a3','pa_off@x',false,false),
 ('00000000-0000-0000-0000-0000000000a4','rsc@x',true,false),
 ('00000000-0000-0000-0000-0000000000a5','acct@x',true,false),
 ('00000000-0000-0000-0000-0000000000a6','om@x',true,false),
 ('00000000-0000-0000-0000-0000000000a7','tl@x',true,false);
insert into functional_assignment values
 ('pa1@x','placement_agent','[]'),('pa2@x','placement_agent','[]'),('pa_off@x','placement_agent','[]'),
 ('rsc@x','resident_services_coordinator','["accounting_manager","placement_agent"]'),
 ('acct@x','accounting_manager','["resident_services_coordinator","placement_agent"]'),
 ('om@x','office_manager','["resident_services_coordinator","placement_agent","accounting_manager"]'),
 ('tl@x','compliance_manager','["resident_services_coordinator","placement_agent"]');
insert into facility values ('00000000-0000-0000-0000-0000000000f1','#13 Home','main','13');
insert into room values ('00000000-0000-0000-0000-0000000000c1','00000000-0000-0000-0000-0000000000f1','active','private','1');
insert into bed values ('00000000-0000-0000-0000-0000000000b1','00000000-0000-0000-0000-0000000000c1','occupied','A'),
                       ('00000000-0000-0000-0000-0000000000b2','00000000-0000-0000-0000-0000000000c1','occupied','B');
insert into resident(id,first_name,last_name,status) values
 ('00000000-0000-0000-0000-0000000000e1','Ann','Old','active'),
 ('00000000-0000-0000-0000-0000000000e2','Ben','Two','active');
insert into assignment(resident_id,bed_id,start_date) values
 ('00000000-0000-0000-0000-0000000000e1','00000000-0000-0000-0000-0000000000b1',current_date-60),
 ('00000000-0000-0000-0000-0000000000e2','00000000-0000-0000-0000-0000000000b2',current_date-60);
-- Plan P1 made under the OLD rule: six copies (2 Placement + RSC + 3 backups), like the Home #13 plan on live.
insert into backfill_plan values ('00000000-0000-0000-0000-0000000000d1','00000000-0000-0000-0000-0000000000b1',
  '00000000-0000-0000-0000-0000000000e1',current_date+13,'planned',null);
-- Plan P2 under the OLD rule, then Placement agent 2's copy is removed by hand, so the clean-up has to MOVE one.
insert into backfill_plan values ('00000000-0000-0000-0000-0000000000d2','00000000-0000-0000-0000-0000000000b2',
  '00000000-0000-0000-0000-0000000000e2',current_date+20,'planned',null);
delete from task where source_entity_id = '00000000-0000-0000-0000-0000000000d2' and assigned_to = '00000000-0000-0000-0000-0000000000a2';
-- One copy already closed: must stay closed and untouched.
update task set status = 'approved', review_note = 'done earlier'
 where source_entity_id = '00000000-0000-0000-0000-0000000000d1' and assigned_to = '00000000-0000-0000-0000-0000000000a7';
