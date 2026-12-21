-- Checks run as real signed-in roles (SET ROLE authenticated + the JWT sub claim). Each block raises on failure.
\set ON_ERROR_STOP 1
create or replace function public.ck(p_ok boolean, p_name text) returns void language plpgsql as $$
begin if not coalesce(p_ok, false) then raise exception 'FAIL  %', p_name; end if; raise notice 'PASS  %', p_name; end $$;
grant execute on function public.ck(boolean, text) to authenticated;
create or replace function public.ck_denied(p_sql text, p_name text) returns void language plpgsql as $$
begin execute p_sql; raise exception 'FAIL  % (was allowed)', p_name;
exception when insufficient_privilege then raise notice 'PASS  % (42501)', p_name; end $$;
grant execute on function public.ck_denied(text, text) to authenticated;

-- structure
select public.ck((select relrowsecurity from pg_class where relname='maintenance_vendor'), 'maintenance_vendor has row security');
select public.ck((select relrowsecurity from pg_class where relname='maintenance_work_order'), 'maintenance_work_order has row security');
select public.ck(not has_table_privilege('authenticated','public.maintenance_vendor','select'), 'signed-in users cannot read maintenance_vendor directly');
select public.ck(not has_table_privilege('anon','public.maintenance_work_order','select'), 'anon cannot read maintenance_work_order');
select public.ck(not has_function_privilege('anon','public.maintenance_set_fixed_by(uuid,text,uuid,text)','execute'), 'anon cannot run set_fixed_by');
select public.ck((select count(*) from public.maintenance_vendor) = 4, 'four vendors seeded');
select public.ck((select vendor_id from public.maintenance_vendor where name='Cesar Salas') = '5da38684-9837-4460-bb05-336472645915', 'Cesar Salas linked to his vendor row');

-- caregiver (no role) is refused everywhere
set role authenticated; select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-0000000000d1',false);
select public.ck_denied($$select public.maintenance_vendor_list()$$, 'caregiver: vendor list');
select public.ck_denied($$select public.maintenance_set_fixed_by('00000000-0000-0000-0000-00000000a001','self')$$, 'caregiver: set fixed by');
select public.ck_denied($$select public.maintenance_vendor_queue()$$, 'caregiver: vendor queue');
select public.ck_denied($$select public.maintenance_work_order_record(null,'x',array['00000000-0000-0000-0000-00000000a001'::uuid],'download')$$, 'caregiver: record work order');
select public.ck_denied($$select public.walkthrough_task_photos('00000000-0000-0000-0000-00000000a001')$$, 'caregiver: photos of a task she cannot see');
select public.ck_denied($$select public.maintenance_repair_list('open')$$, 'caregiver: repair list');

-- overseer who raised it can see the task photos
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-0000000000b1',false);
select public.ck(public.walkthrough_task_photos('00000000-0000-0000-0000-00000000a001')->'photo_paths' = '["w1/a.jpg","w1/b.jpg"]'::jsonb, 'overseer: sees the 2 walkthrough photos on her task');
select public.ck_denied($$select public.maintenance_vendor_list()$$, 'overseer: vendor list');

-- Pio (Maintenance member)
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-0000000000a1',false);
select public.ck(jsonb_array_length(public.maintenance_vendor_list()->'vendors') = 4, 'Pio: four vendors listed');
select public.ck((public.maintenance_vendor_list()->'vendors'->0->>'name') = 'CJ the bug guy', 'Pio: list in Troy''s order');
select public.ck(public.maintenance_set_fixed_by('00000000-0000-0000-0000-00000000a001','self')->>'fixed_by' = 'self', 'Pio: I''ll handle it');
select public.ck(public.maintenance_set_fixed_by('00000000-0000-0000-0000-00000000a001','vendor')->>'ok' = 'false', 'Pio: vendor without a name is refused');
select public.ck(public.maintenance_set_fixed_by('00000000-0000-0000-0000-00000000a001','fly')->>'ok' = 'false', 'Pio: unknown choice is refused');
select public.ck(public.maintenance_set_fixed_by('00000000-0000-0000-0000-00000000a003','self')->>'ok' = 'false', 'Pio: closed repair is refused');
select public.ck(public.maintenance_set_fixed_by('00000000-0000-0000-0000-00000000a001','vendor', null, '  Joe''s   Plumbing ')->>'vendor_other_name' = 'Joe''s Plumbing', 'Pio: Other with a typed name (spaces tidied)');
select public.ck(public.maintenance_set_fixed_by('00000000-0000-0000-0000-00000000a002','vendor', null, 'joe''s plumbing')->>'ok' = 'true', 'Pio: second job to the same Other vendor');
select public.ck(jsonb_array_length(public.maintenance_vendor_queue()->'vendors') = 1, 'queue: the two Other spellings group as one vendor');
select public.ck((public.maintenance_vendor_queue()->'vendors'->0->>'open_jobs')::int = 2, 'queue: that vendor has 2 open jobs');
select public.ck(jsonb_array_length(public.maintenance_vendor_jobs(null, 'JOE''S PLUMBING')->'jobs') = 2, 'jobs: both jobs come back for the vendor');
select public.ck((public.maintenance_vendor_jobs(null, 'joe''s plumbing')->'jobs'->0->>'home_number') = '9', 'jobs: ordered by home number (9 before 31)');
select public.ck((public.maintenance_vendor_jobs(null, 'joe''s plumbing')->'jobs'->0->>'home_address') = '1 Oak St', 'jobs: home address included');
select public.ck((public.maintenance_vendor_jobs(null, 'joe''s plumbing')->'jobs'->0->'photo_paths') = '["w1/a.jpg","w1/b.jpg"]'::jsonb, 'jobs: photos included');

-- work order
select public.ck(public.maintenance_work_order_record(null, 'Joe''s Plumbing', array['00000000-0000-0000-0000-00000000a001'::uuid,'00000000-0000-0000-0000-00000000a003'::uuid], 'download')->>'ok' = 'false',
  'work order: refused when one job is closed (nothing written)');
select public.ck(public.maintenance_work_order_record(null, 'Joe''s Plumbing', array['00000000-0000-0000-0000-00000000a001'::uuid], 'fax')->>'ok' = 'false', 'work order: unknown send method refused');
reset role;
select public.ck((select count(*) from public.maintenance_work_order) = 0, 'work order: refusals wrote nothing');
set role authenticated;
select public.ck((public.maintenance_work_order_record(null, 'joe''s plumbing', array['00000000-0000-0000-0000-00000000a001'::uuid,'00000000-0000-0000-0000-00000000a002'::uuid], 'share')->>'count')::int = 2, 'work order: recorded for 2 jobs');
select public.ck((public.maintenance_vendor_queue()->'vendors'->0->>'not_sent')::int = 0, 'queue: both jobs now marked sent');
select public.ck((public.maintenance_repair_list('open')->'repairs'->0->>'vendor_sent_at') is not null, 'repair list: sent date shows');
select public.ck(public.maintenance_set_fixed_by('00000000-0000-0000-0000-00000000a002','vendor', null, 'JOE''S PLUMBING')->>'ok' = 'true', 'same vendor re-picked');
reset role;
select public.ck((select vendor_sent_at is not null from public.overseer_repair_state where task_id='00000000-0000-0000-0000-00000000a002'), 'same vendor re-picked keeps "sent"');
set role authenticated;
select public.ck(public.maintenance_set_fixed_by('00000000-0000-0000-0000-00000000a002','vendor', (select id from public.maintenance_vendor_list() v, jsonb_array_elements(v->'vendors') e(x) cross join lateral (select (e.x->>'id')::uuid id) i where e.x->>'name'='Cesar Salas'))->>'ok' = 'true', 'switch to Cesar Salas');
reset role;
select public.ck((select vendor_sent_at is null and work_order_id is null and vendor_other_name is null from public.overseer_repair_state where task_id='00000000-0000-0000-0000-00000000a002'), 'different vendor clears "sent"');
select public.ck((select count(*) from public.task_event where event='repair_work_order') = 2, 'one task event per job on the work order');
select public.ck((select status from public.task where id='00000000-0000-0000-0000-00000000a001') = 'pending', 'task status untouched');
set role authenticated;
-- repair list carries the new keys and photos
select public.ck((public.maintenance_repair_list('open')->'repairs'->0) ? 'photo_paths', 'repair list: photo paths returned');
select public.ck(public.maintenance_vendor_save(null, 'Other')->>'ok' = 'false', 'vendor save: "Other" refused as a name');
select public.ck(public.maintenance_vendor_save(null, 'cj the bug guy')->>'ok' = 'false', 'vendor save: duplicate name refused');
select public.ck(public.maintenance_vendor_save(null, 'Ace Plumbing', 'Plumbing', 'Check')->>'ok' = 'true', 'vendor save: new vendor added');
-- scope: Pio loses Home 31
reset role; delete from public.proof_scope where facility_id='00000000-0000-0000-0000-00000000f031'; set role authenticated;
select public.ck_denied($$select public.maintenance_set_fixed_by('00000000-0000-0000-0000-00000000a002','self')$$, 'Pio: a home outside his scope is refused');
select public.ck(jsonb_array_length(public.maintenance_vendor_jobs(null, 'joe''s plumbing')->'jobs') = 1, 'jobs: a home outside his scope is left out');
-- leadership sees all
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-0000000000c1',false);
select public.ck(jsonb_array_length(public.maintenance_repair_list('open')->'repairs') = 2, 'leadership: both open repairs');
select public.ck(public.walkthrough_task_photos('00000000-0000-0000-0000-00000000a002')->'photo_paths' = '["w2/c.jpg"]'::jsonb, 'leadership: task photos');
reset role;

-- extras: follow-up task, suggestion, bill, overseer tab
reset role;
select public.ck((select count(*) from public.task where source_entity_type='maintenance_work_order' and title like 'Check %finished work order #%') = 1, 'work order: one 7-day follow-up task');
select public.ck((select due_date - (now() at time zone 'America/Los_Angeles')::date from public.task where title like 'Check %finished work order #%') = 7, 'follow-up due in 7 days');
select public.ck((select assigned_to from public.task where title like 'Check %finished work order #%') = '00000000-0000-0000-0000-0000000000a1', 'follow-up goes to the sender');
select public.ck((select description like '%Home 9 Oak: Furniture (torn)%' from public.task where title like 'Check %finished work order #%'), 'follow-up lists the jobs');
set role authenticated; select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-0000000000c1',false);
select public.ck((select r->>'suggested_vendor_name' from jsonb_array_elements(public.maintenance_repair_list('open')->'repairs') r where r->>'item_label'='Fridge') = 'Cesar Salas', 'suggestion: fridge item suggests Cesar Salas');
select public.ck(jsonb_array_length(public.maintenance_work_order_list()->'orders') = 1, 'work order list: one order');
select public.ck(public.maintenance_vendor_bill_record((select (o->>'id')::uuid from jsonb_array_elements(public.maintenance_work_order_list()->'orders') o), '[]'::jsonb)->>'ok' = 'false', 'bill: empty lines refused');
select public.ck(public.maintenance_vendor_bill_record((select (o->>'id')::uuid from jsonb_array_elements(public.maintenance_work_order_list()->'orders') o),
  '[{"facility_id":"00000000-0000-0000-0000-00000000f009","amount":-5}]'::jsonb)->>'ok' = 'false', 'bill: negative amount refused');
select public.ck(public.maintenance_vendor_bill_record((select (o->>'id')::uuid from jsonb_array_elements(public.maintenance_work_order_list()->'orders') o),
  '[{"facility_id":"00000000-0000-0000-0000-0000000000a1","amount":5}]'::jsonb)->>'ok' = 'false', 'bill: home not on the order refused');
select public.ck((public.maintenance_vendor_bill_record((select (o->>'id')::uuid from jsonb_array_elements(public.maintenance_work_order_list()->'orders') o),
  '[{"facility_id":"00000000-0000-0000-0000-00000000f009","amount":120},{"facility_id":"00000000-0000-0000-0000-00000000f031","amount":80.5}]'::jsonb, 'Invoice 44')->>'total')::numeric = 200.50, 'bill: total $200.50');
select public.ck(public.maintenance_vendor_bill_record((select (o->>'id')::uuid from jsonb_array_elements(public.maintenance_work_order_list()->'orders') o),
  '[{"facility_id":"00000000-0000-0000-0000-00000000f009","amount":1}]'::jsonb)->>'ok' = 'false', 'bill: second bill for the same order refused');
reset role;
select public.ck((select assigned_to from public.task where title like 'Pay vendor:%') = '00000000-0000-0000-0000-0000000000e1', 'bill: task goes to accounting');
select public.ck((select description like '%Home 9 Oak: $120.00 (Furniture)%Home 31 Elm: $80.50 (Fridge)%Total: $200.50%' from public.task where title like 'Pay vendor:%'), 'bill: task lists cost per home and total');
set role authenticated; select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-0000000000a1',false);
reset role; insert into public.proof_scope values ('00000000-0000-0000-0000-0000000000a1','00000000-0000-0000-0000-00000000f009'); set role authenticated;
select public.ck((public.home_repairs_read('00000000-0000-0000-0000-00000000f009','open')->'repairs'->0->>'vendor_name') = 'Joe''s Plumbing', 'overseer tab: shows the vendor');
select public.ck((public.home_repairs_read('00000000-0000-0000-0000-00000000f009','open')->'repairs'->0->>'vendor_sent_at') is not null, 'overseer tab: shows when it was sent');
select public.ck(not (public.home_repairs_read('00000000-0000-0000-0000-00000000f009','open')->'repairs'->0 ? 'vendor_payment_note'), 'overseer tab: no payment note');
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-0000000000d1',false);
select public.ck_denied($$select public.maintenance_vendor_bill_record(gen_random_uuid(), '[]'::jsonb)$$, 'caregiver: bill');
select public.ck_denied($$select public.maintenance_work_order_list()$$, 'caregiver: work order list');
reset role;
