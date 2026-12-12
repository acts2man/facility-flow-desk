-- Seed for the throwaway cluster. Everything is made up. Runs on top of the maintenance_proof seed (people, home 7, items).
insert into public.user_profile (id, email, first_name, last_name) values
 ('c0000000-0000-0000-0000-0000000000a1','am@example.com','Amy','AppManager'),
 ('a0000000-0000-0000-0000-00000000000c','ovm@example.com','Ola','OverseerAndBackup');
insert into public.functional_assignment (user_email, assigned_role) values ('am@example.com','app_manager'), ('ovm@example.com','home_overseer');
insert into public.maintenance_group_member (user_id, is_primary, active) values ('a0000000-0000-0000-0000-00000000000c', false, true);

insert into public.facility (id, name, home_number) values
 ('f0000000-0000-0000-0000-000000000002', '#8 Cedar Home', '8'),
 ('f0000000-0000-0000-0000-000000000005', '#5 Fifth Home', '5');
insert into public.user_facility_access (user_id, user_email, facility_id) values
 ('a0000000-0000-0000-0000-00000000000a','ova@example.com','f0000000-0000-0000-0000-000000000001'),
 ('a0000000-0000-0000-0000-00000000000b','ovb@example.com','f0000000-0000-0000-0000-000000000002'),
 ('a0000000-0000-0000-0000-00000000000c','ovm@example.com','f0000000-0000-0000-0000-000000000001');

-- the rules the sweep reads (values as they are on live, 2026-12-12)
insert into public.overseer_rule (key, value) values
 ('late_alert', '{"day1_role":"compliance_manager","day2_role":"home_director","day1_label":"Team Lead","day1_scope":"all","day2_label":"Home Director","day2_scope":"all"}'::jsonb),
 ('rhythm.walkthrough', '{"weekday":1,"holiday_shift":"next","late1":1,"late2":2}'::jsonb),
 ('walkthrough_late_start_week', '"2026-12-07"'::jsonb),
 ('late_alert_hour', '9'::jsonb)
on conflict (key) do nothing;

insert into public.proof_ids (k, v) values
 ('ova','a0000000-0000-0000-0000-00000000000a'),('ovb','a0000000-0000-0000-0000-00000000000b'),('ovm','a0000000-0000-0000-0000-00000000000c'),
 ('tl','c0000000-0000-0000-0000-000000000001'),('am','c0000000-0000-0000-0000-0000000000a1'),
 ('prim','d0000000-0000-0000-0000-000000000001'),('mem2','d0000000-0000-0000-0000-000000000002'),
 ('hd','e0000000-0000-0000-0000-000000000001'),('ex','e0000000-0000-0000-0000-000000000002'),('cg','e0000000-0000-0000-0000-000000000003'),
 ('h7','f0000000-0000-0000-0000-000000000001'),('h8','f0000000-0000-0000-0000-000000000002'),('h5','f0000000-0000-0000-0000-000000000005'),
 ('item_maint','b0000000-0000-0000-0000-000000000001'),('item_shop','b0000000-0000-0000-0000-000000000002'),
 ('wt','11111111-1111-1111-1111-111111111111');

-- new tasks. due 2026-12-10 is the Thursday that has just passed; tasks the cancel checks use are due in the future so no sweep counts them.
-- (the ten maintenance_proof tasks aaaa...01..07 already exist; 01 is ova's self repair at home 7, 02 is ovb's at home 7, 05 / 06 forwarded at home 7.)
update public.task set due_date = '2026-12-10' where id in ('aaaa0000-0000-0000-0000-000000000001','aaaa0000-0000-0000-0000-000000000002','aaaa0000-0000-0000-0000-000000000004','aaaa0000-0000-0000-0000-000000000005','aaaa0000-0000-0000-0000-000000000006','aaaa0000-0000-0000-0000-000000000007');
update public.task set due_date = '2026-12-31' where id = 'aaaa0000-0000-0000-0000-000000000003';

-- new tasks: (id suffix, assignee, creator, facility, item, status, due, submitted_at)
create temp table _t (n text, who uuid, byw uuid, fac uuid, item uuid, st text, due date, sub timestamptz, ttype text);
insert into _t select * from (values
 ('000008','a0000000-0000-0000-0000-00000000000b'::uuid,'a0000000-0000-0000-0000-00000000000b'::uuid,'f0000000-0000-0000-0000-000000000002'::uuid,'b0000000-0000-0000-0000-000000000001'::uuid,'pending','2026-12-10'::date,null::timestamptz,'walkthrough_item'),
 ('000009','d0000000-0000-0000-0000-000000000001'::uuid,'a0000000-0000-0000-0000-00000000000b'::uuid,'f0000000-0000-0000-0000-000000000002'::uuid,'b0000000-0000-0000-0000-000000000001'::uuid,'pending','2026-12-10'::date,null::timestamptz,'walkthrough_item'),
 ('000010','a0000000-0000-0000-0000-00000000000a'::uuid,'a0000000-0000-0000-0000-00000000000a'::uuid,'f0000000-0000-0000-0000-000000000001'::uuid,'b0000000-0000-0000-0000-000000000001'::uuid,'pending','2026-11-26'::date,null::timestamptz,'walkthrough_item'),
 ('000011','a0000000-0000-0000-0000-00000000000a'::uuid,'a0000000-0000-0000-0000-00000000000a'::uuid,'f0000000-0000-0000-0000-000000000001'::uuid,'b0000000-0000-0000-0000-000000000002'::uuid,'pending','2026-12-17'::date,null::timestamptz,'walkthrough_item'),
 ('000012','a0000000-0000-0000-0000-00000000000a'::uuid,'a0000000-0000-0000-0000-00000000000a'::uuid,'f0000000-0000-0000-0000-000000000005'::uuid,'b0000000-0000-0000-0000-000000000002'::uuid,'pending','2026-12-10'::date,null::timestamptz,'walkthrough_item'),
 ('000013','a0000000-0000-0000-0000-00000000000a'::uuid,'a0000000-0000-0000-0000-00000000000a'::uuid,'f0000000-0000-0000-0000-000000000001'::uuid,'b0000000-0000-0000-0000-000000000001'::uuid,'submitted','2026-12-10'::date,'2026-12-10 18:00:00+00'::timestamptz,'walkthrough_item'),
 ('000014','a0000000-0000-0000-0000-00000000000b'::uuid,'a0000000-0000-0000-0000-00000000000b'::uuid,'f0000000-0000-0000-0000-000000000002'::uuid,'b0000000-0000-0000-0000-000000000001'::uuid,'submitted','2026-12-10'::date,'2026-12-10 18:00:00+00'::timestamptz,'walkthrough_item'),
 ('000028','a0000000-0000-0000-0000-00000000000a'::uuid,'a0000000-0000-0000-0000-00000000000a'::uuid,'f0000000-0000-0000-0000-000000000005'::uuid,'b0000000-0000-0000-0000-000000000001'::uuid,'submitted','2026-12-10'::date,'2026-12-10 18:00:00+00'::timestamptz,'walkthrough_item'),
 ('000021','a0000000-0000-0000-0000-00000000000a'::uuid,'a0000000-0000-0000-0000-00000000000a'::uuid,'f0000000-0000-0000-0000-000000000001'::uuid,'b0000000-0000-0000-0000-000000000002'::uuid,'pending','2026-12-31'::date,null::timestamptz,'walkthrough_item'),
 ('000022','a0000000-0000-0000-0000-00000000000a'::uuid,'a0000000-0000-0000-0000-00000000000a'::uuid,'f0000000-0000-0000-0000-000000000001'::uuid,'b0000000-0000-0000-0000-000000000002'::uuid,'pending','2026-12-31'::date,null::timestamptz,'walkthrough_item'),
 ('000023','a0000000-0000-0000-0000-00000000000a'::uuid,'a0000000-0000-0000-0000-00000000000a'::uuid,'f0000000-0000-0000-0000-000000000001'::uuid,'b0000000-0000-0000-0000-000000000002'::uuid,'pending','2026-12-31'::date,null::timestamptz,'walkthrough_item'),
 ('000024','a0000000-0000-0000-0000-00000000000a'::uuid,'a0000000-0000-0000-0000-00000000000a'::uuid,'f0000000-0000-0000-0000-000000000001'::uuid,'b0000000-0000-0000-0000-000000000002'::uuid,'pending','2026-12-31'::date,null::timestamptz,'walkthrough_item'),
 ('000025','a0000000-0000-0000-0000-00000000000a'::uuid,'a0000000-0000-0000-0000-00000000000a'::uuid,'f0000000-0000-0000-0000-000000000001'::uuid,'b0000000-0000-0000-0000-000000000002'::uuid,'pending','2026-12-31'::date,null::timestamptz,'walkthrough_item'),
 ('000026','a0000000-0000-0000-0000-00000000000a'::uuid,'a0000000-0000-0000-0000-00000000000a'::uuid,'f0000000-0000-0000-0000-000000000001'::uuid,'b0000000-0000-0000-0000-000000000002'::uuid,'pending','2026-12-31'::date,null::timestamptz,'walkthrough_item'),
 ('000027','a0000000-0000-0000-0000-00000000000a'::uuid,'a0000000-0000-0000-0000-00000000000a'::uuid,'f0000000-0000-0000-0000-000000000001'::uuid,'b0000000-0000-0000-0000-000000000002'::uuid,'pending','2026-12-31'::date,null::timestamptz,'walkthrough_item')
) v(n, who, byw, fac, item, st, due, sub, ttype);
insert into public.task (id, task_type, title, status, assigned_to, assigned_by, facility_id, due_date, submitted_at, first_submitted_at)
 select ('aaaa0000-0000-0000-0000-' || lpad(n, 12, '0'))::uuid, ttype, 'Test item', st, who, byw, fac, due, sub, sub from _t;
insert into public.walkthrough_answer (id, walkthrough_id, item_id, task_id)
 select ('99990000-0000-0000-0000-' || lpad(n, 12, '0'))::uuid, '11111111-1111-1111-1111-111111111111', item, ('aaaa0000-0000-0000-0000-' || lpad(n, 12, '0'))::uuid from _t;
-- forwarded repairs (overseer_repair_state): the existing 05 / 06 plus 09 at home 8
insert into public.overseer_repair_state (task_id, answer_id) values ('aaaa0000-0000-0000-0000-000000000009', '99990000-0000-0000-0000-000000000009');
drop table _t;

-- a manual task that is overdue (not a walkthrough task: must never alert)
-- (aaaa...07 already exists, assigned to ova, due 2026-12-10)
-- an open alert about a cancel-test task, to see the cancel close it
insert into public.system_alert (alert_type, alert_domain, severity, context_key, title, source_entity_type, source_entity_id)
 values ('walkthrough_repair_unacknowledged', 'walkthrough', 'warning', 'seed:alert-for-c1', 'seed', 'task', 'aaaa0000-0000-0000-0000-000000000021');

insert into public.proof_ids (k, v) values
 ('t_self','aaaa0000-0000-0000-0000-000000000001'),('t_ova_at_h7_for_ovb','aaaa0000-0000-0000-0000-000000000002'),('t_done','aaaa0000-0000-0000-0000-000000000003'),
 ('t_shop','aaaa0000-0000-0000-0000-000000000004'),('t_ref7','aaaa0000-0000-0000-0000-000000000005'),('t_mem2','aaaa0000-0000-0000-0000-000000000006'),
 ('t_manual','aaaa0000-0000-0000-0000-000000000007'),('t_ovb','aaaa0000-0000-0000-0000-000000000008'),('t_ref8','aaaa0000-0000-0000-0000-000000000009'),
 ('t_old','aaaa0000-0000-0000-0000-000000000010'),('t_future','aaaa0000-0000-0000-0000-000000000011'),('t_h5','aaaa0000-0000-0000-0000-000000000012'),
 ('t_sub7','aaaa0000-0000-0000-0000-000000000013'),('t_sub5','aaaa0000-0000-0000-0000-000000000028'),('t_sub8','aaaa0000-0000-0000-0000-000000000014'),
 ('t_c1','aaaa0000-0000-0000-0000-000000000021'),('t_c2','aaaa0000-0000-0000-0000-000000000022'),('t_c3','aaaa0000-0000-0000-0000-000000000023'),
 ('t_c4','aaaa0000-0000-0000-0000-000000000024'),('t_c5','aaaa0000-0000-0000-0000-000000000025'),('t_c6','aaaa0000-0000-0000-0000-000000000026'),
 ('t_c7','aaaa0000-0000-0000-0000-000000000027');
