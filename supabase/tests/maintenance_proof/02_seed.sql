-- ids are fixed so the checks read well. Everything is made up.
insert into public.user_profile (id, email, first_name, last_name) values
 ('a0000000-0000-0000-0000-00000000000a','ova@example.com','Olive','Overseer-A'),
 ('a0000000-0000-0000-0000-00000000000b','ovb@example.com','Opal','Overseer-B'),
 ('c0000000-0000-0000-0000-000000000001','tl@example.com','Tess','TeamLead'),
 ('c0000000-0000-0000-0000-000000000002','tl2@example.com','Tom','TeamLead2'),
 ('d0000000-0000-0000-0000-000000000001','prim@example.com','Pat','Primary'),
 ('d0000000-0000-0000-0000-000000000002','mem2@example.com','Mo','Member2'),
 ('e0000000-0000-0000-0000-000000000001','hd@example.com','Hana','HomeDirector'),
 ('e0000000-0000-0000-0000-000000000002','exec@example.com','Ed','Exec'),
 ('e0000000-0000-0000-0000-000000000003','cg@example.com','Cam','Caregiver');
insert into public.functional_assignment (user_email, assigned_role) values
 ('ova@example.com','home_overseer'),('ovb@example.com','home_overseer'),('tl@example.com','compliance_manager'),('tl2@example.com','compliance_manager'),
 ('prim@example.com','home_admin'),('mem2@example.com','home_admin'),('hd@example.com','home_director'),('exec@example.com','executive_director'),('cg@example.com','caregiver');
insert into public.maintenance_group_member (user_id, is_primary, active) values
 ('d0000000-0000-0000-0000-000000000001', true, true), ('d0000000-0000-0000-0000-000000000002', false, true);
insert into public.facility (id, name, home_number) values ('f0000000-0000-0000-0000-000000000001', '#7 Maple Home', '7');
insert into public.overseer_portal_settings (key, value) values ('route_to_home_admin_enabled','false'),('urgent_email_enabled','false');

insert into public.walkthrough_item (id, category, label) values
 ('b0000000-0000-0000-0000-000000000001','maintenance','Leaking faucet'),('b0000000-0000-0000-0000-000000000002','shopping','Buy soap');
insert into public.walkthrough (id, overseer_id, status) values ('11111111-1111-1111-1111-111111111111', 'a0000000-0000-0000-0000-00000000000a', 'submitted');

-- tasks: S = ova's own (I'll handle it), O = ovb's, D = ova's already approved, P = ova's shopping task, F = forwarded to the Primary, M = forwarded to a non-Primary member
insert into public.task (id, task_type, title, status, assigned_to, assigned_by, facility_id) values
 ('aaaa0000-0000-0000-0000-000000000001','walkthrough_item','Leaking faucet','pending','a0000000-0000-0000-0000-00000000000a','a0000000-0000-0000-0000-00000000000a','f0000000-0000-0000-0000-000000000001'),
 ('aaaa0000-0000-0000-0000-000000000002','walkthrough_item','Leaking faucet','pending','a0000000-0000-0000-0000-00000000000b','a0000000-0000-0000-0000-00000000000b','f0000000-0000-0000-0000-000000000001'),
 ('aaaa0000-0000-0000-0000-000000000003','walkthrough_item','Leaking faucet','approved','a0000000-0000-0000-0000-00000000000a','a0000000-0000-0000-0000-00000000000a','f0000000-0000-0000-0000-000000000001'),
 ('aaaa0000-0000-0000-0000-000000000004','walkthrough_item','Buy soap','pending','a0000000-0000-0000-0000-00000000000a','a0000000-0000-0000-0000-00000000000a','f0000000-0000-0000-0000-000000000001'),
 ('aaaa0000-0000-0000-0000-000000000005','walkthrough_item','Leaking faucet','pending','d0000000-0000-0000-0000-000000000001','a0000000-0000-0000-0000-00000000000a','f0000000-0000-0000-0000-000000000001'),
 ('aaaa0000-0000-0000-0000-000000000006','walkthrough_item','Leaking faucet','pending','d0000000-0000-0000-0000-000000000002','a0000000-0000-0000-0000-00000000000a','f0000000-0000-0000-0000-000000000001'),
 ('aaaa0000-0000-0000-0000-000000000007','manual_task','A plain task','pending','a0000000-0000-0000-0000-00000000000a','a0000000-0000-0000-0000-00000000000a','f0000000-0000-0000-0000-000000000001');
insert into public.walkthrough_answer (id, walkthrough_id, item_id, task_id) values
 ('99990000-0000-0000-0000-000000000001','11111111-1111-1111-1111-111111111111','b0000000-0000-0000-0000-000000000001','aaaa0000-0000-0000-0000-000000000001'),
 ('99990000-0000-0000-0000-000000000002','11111111-1111-1111-1111-111111111111','b0000000-0000-0000-0000-000000000001','aaaa0000-0000-0000-0000-000000000002'),
 ('99990000-0000-0000-0000-000000000003','11111111-1111-1111-1111-111111111111','b0000000-0000-0000-0000-000000000001','aaaa0000-0000-0000-0000-000000000003'),
 ('99990000-0000-0000-0000-000000000004','11111111-1111-1111-1111-111111111111','b0000000-0000-0000-0000-000000000002','aaaa0000-0000-0000-0000-000000000004'),
 ('99990000-0000-0000-0000-000000000005','11111111-1111-1111-1111-111111111111','b0000000-0000-0000-0000-000000000001','aaaa0000-0000-0000-0000-000000000005'),
 ('99990000-0000-0000-0000-000000000006','11111111-1111-1111-1111-111111111111','b0000000-0000-0000-0000-000000000001','aaaa0000-0000-0000-0000-000000000006');
insert into public.overseer_repair_state (task_id, answer_id) values
 ('aaaa0000-0000-0000-0000-000000000005','99990000-0000-0000-0000-000000000005'),
 ('aaaa0000-0000-0000-0000-000000000006','99990000-0000-0000-0000-000000000006');

-- stored objects (as the table owner: owner is NULL). One per task, in the private bucket.
insert into storage.objects (bucket_id, name) values
 ('walkthrough-photos','aaaa0000-0000-0000-0000-000000000001/5a000000-0000-0000-0000-000000000001.jpg'),
 ('walkthrough-photos','aaaa0000-0000-0000-0000-000000000002/5a000000-0000-0000-0000-000000000002.jpg'),
 ('walkthrough-photos','aaaa0000-0000-0000-0000-000000000005/5a000000-0000-0000-0000-000000000005.jpg');
