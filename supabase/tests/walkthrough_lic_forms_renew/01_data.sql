insert into public.facility values ('00000000-0000-0000-0000-00000000f001','16');
insert into public.user_profile (id,email,is_active,first_name) values
 ('00000000-0000-0000-0000-0000000000b1','ov@x',true,'Ov'),('00000000-0000-0000-0000-0000000000c1','hd@x',true,'HD');
insert into public.functional_assignment values ('hd@x','home_director');
insert into public.walkthrough_item (id,code,label,category,sort,section,per_resident) values
 ('00000000-0000-0000-0000-00000000e001','K1','Fridge dated','cleaning',1,'kitchen_dining',false),
 ('00000000-0000-0000-0000-00000000e002','M1','Door closes and latches','maintenance',2,'kitchen_dining',false),
 ('00000000-0000-0000-0000-00000000e003','M2','Faucet drips','maintenance',3,'kitchen_dining',false);
insert into public.walkthrough (id,facility_id,overseer_id,walkthrough_date,status,arrival_at,departure_at) values
 ('00000000-0000-0000-0000-0000000000aa','00000000-0000-0000-0000-00000000f001','00000000-0000-0000-0000-0000000000b1','2026-12-21','draft',now(),now());
