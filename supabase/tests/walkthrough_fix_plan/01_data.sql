insert into public.facility values ('00000000-0000-0000-0000-00000000f001','16');
insert into public.user_profile (id,email,is_active,first_name) values
 ('00000000-0000-0000-0000-0000000000b1','ov@x',true,'Ov'),('00000000-0000-0000-0000-0000000000c1','hd@x',true,'HD'),
 ('00000000-0000-0000-0000-0000000000d1','other@x',true,'Other');
insert into public.functional_assignment values ('hd@x','home_director');
insert into public.walkthrough_item (id,code,label,category,sort) values
 ('00000000-0000-0000-0000-00000000e001','K1','Fridge dated','cleaning',1),
 ('00000000-0000-0000-0000-00000000e002','M1','Smoke detector works','maintenance',2),
 ('00000000-0000-0000-0000-00000000e003','R1','Nails trimmed','resident_care',3),
 ('00000000-0000-0000-0000-00000000e004','F1','CPR current','files',4),
 ('00000000-0000-0000-0000-00000000e005','M2','Door closes','maintenance',5),
 ('00000000-0000-0000-0000-00000000e006','K2','Counters clean','cleaning',6);
insert into public.walkthrough (id,facility_id,overseer_id,walkthrough_date,status,arrival_at,departure_at) values
 ('00000000-0000-0000-0000-0000000000aa','00000000-0000-0000-0000-00000000f001','00000000-0000-0000-0000-0000000000b1','2026-12-21','draft',now(),now());
insert into public.walkthrough_answer (walkthrough_id,item_id,status,resident_label,maintenance_route) values
 ('00000000-0000-0000-0000-0000000000aa','00000000-0000-0000-0000-00000000e001','needs_attention',null,null),
 ('00000000-0000-0000-0000-0000000000aa','00000000-0000-0000-0000-00000000e002','not_met',null,'self'),
 ('00000000-0000-0000-0000-0000000000aa','00000000-0000-0000-0000-00000000e003','needs_attention','Candy',null),
 ('00000000-0000-0000-0000-0000000000aa','00000000-0000-0000-0000-00000000e004','not_met',null,null),
 ('00000000-0000-0000-0000-0000000000aa','00000000-0000-0000-0000-00000000e005','needs_attention',null,'refer'),
 ('00000000-0000-0000-0000-0000000000aa','00000000-0000-0000-0000-00000000e006','met',null,null);
