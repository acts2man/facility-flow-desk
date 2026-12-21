-- Checks for 20261221223100 (hand-made Maintenance requests). Real signed-in roles; each block raises on failure.
\set ON_ERROR_STOP 1
reset role;
select public.ck((select relrowsecurity from pg_class where relname='maintenance_request_route'), 'maintenance_request_route has row security');
select public.ck(not has_table_privilege('authenticated','public.maintenance_request_route','select'), 'signed-in users cannot read maintenance_request_route');
select public.ck(not has_table_privilege('authenticated','public.maintenance_request_route','insert'), 'signed-in users cannot write maintenance_request_route');
select public.ck(not has_function_privilege('anon','public.maintenance_request_route_get(uuid)','execute'), 'anon cannot run route_get');
select public.ck(not has_function_privilege('authenticated','public.maintenance__routes()','execute'), 'signed-in users cannot run the internal routes list');
select public.ck((select proconfig::text like '%pg_temp%' from pg_proc where proname = 'maintenance_request_route_get'), 'route_get search_path ends with pg_temp');

-- caregiver
set role authenticated; select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-0000000000d1',false);
select public.ck_denied($$select public.maintenance_request_route_get('00000000-0000-0000-0000-00000000b001')$$, 'caregiver: request route');
select public.ck_denied($$select public.maintenance_set_fixed_by('00000000-0000-0000-0000-00000000b001','self')$$, 'caregiver: route a request');

-- Pio
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-0000000000a1',false);
select public.ck((select count(*) from jsonb_array_elements(public.maintenance_repair_list('open')->'repairs') r where r->>'kind'='request') = 2, 'repair list: the 2 open requests (closed one and plain task left out)');
select public.ck((select r->'request_photo_urls' from jsonb_array_elements(public.maintenance_repair_list('open')->'repairs') r where r->>'task_id'='00000000-0000-0000-0000-00000000b001')
  = '["https://x.supabase.co/storage/v1/object/public/task-attachments/b001/1-IMG_1.jpeg"]'::jsonb, 'repair list: request pictures only (the PDF attachment is left out)');
select public.ck((select (r->>'urgent')::boolean and r->>'note' = 'Step is loose' and r->>'item_label' = 'Home 9- entrance of home'
  from jsonb_array_elements(public.maintenance_repair_list('open')->'repairs') r where r->>'task_id'='00000000-0000-0000-0000-00000000b001'), 'repair list: request title, description and urgent');
select public.ck((select r->>'home_number' is null from jsonb_array_elements(public.maintenance_repair_list('open')->'repairs') r where r->>'task_id'='00000000-0000-0000-0000-00000000b002'), 'repair list: request with no home is listed');
select public.ck((select count(*) from jsonb_array_elements(public.maintenance_repair_list('closed')->'repairs') r where r->>'kind'='request') = 1, 'repair list: closed request under Closed');
select public.ck(public.maintenance_request_route_get('00000000-0000-0000-0000-00000000b001')->>'fixed_by' is null, 'route_get: nobody picked yet');
select public.ck(public.maintenance_request_route_get('00000000-0000-0000-0000-00000000b004')->>'ok' = 'false', 'route_get: a plain task is not a request');
select public.ck(public.maintenance_set_fixed_by('00000000-0000-0000-0000-00000000b004','self')->>'ok' = 'false', 'set_fixed_by: a plain task is refused');
select public.ck(public.maintenance_set_fixed_by('00000000-0000-0000-0000-00000000b003','self')->>'error' = 'That request is already closed.', 'set_fixed_by: closed request refused');
select public.ck(public.maintenance_set_fixed_by('00000000-0000-0000-0000-00000000b001','vendor',
  public.proof_vendor_id('CJ the bug guy'))->>'ok' = 'true', 'Pio: request to CJ the bug guy');
select public.ck(public.maintenance_request_route_get('00000000-0000-0000-0000-00000000b001')->>'vendor_name' = 'CJ the bug guy', 'route_get: shows the vendor');
select public.ck(public.maintenance_set_fixed_by('00000000-0000-0000-0000-00000000b002','vendor', null, 'JOE''S plumbing')->>'ok' = 'true', 'Pio: no-home request to the Other vendor');
select public.ck((select (v->>'open_jobs')::int from jsonb_array_elements(public.maintenance_vendor_queue()->'vendors') v where v->>'vendor_name'='CJ the bug guy') = 1, 'queue: CJ has the request');
select public.ck((select (v->>'open_jobs')::int from jsonb_array_elements(public.maintenance_vendor_queue()->'vendors') v where v->>'other_name' ilike 'joe%') = 2, 'queue: Other vendor has the walkthrough repair and the request');
select public.ck((public.maintenance_vendor_jobs(public.proof_vendor_id('CJ the bug guy'))->'jobs'->0->>'kind') = 'request', 'jobs: request job for CJ');
select public.ck((public.maintenance_vendor_jobs(public.proof_vendor_id('CJ the bug guy'))->'jobs'->0->>'home_address') = '1 Oak St', 'jobs: request home address');
select public.ck(jsonb_array_length(public.maintenance_vendor_jobs(public.proof_vendor_id('CJ the bug guy'))->'jobs'->0->'request_photo_urls') = 1, 'jobs: request picture for the PDF');
select public.ck((public.maintenance_vendor_jobs(null, 'joe''s plumbing')->'jobs'->1->>'task_id') = '00000000-0000-0000-0000-00000000b002', 'jobs: the no-home request comes last');
select public.ck((public.maintenance_work_order_record(null, 'Joe''s Plumbing', array['00000000-0000-0000-0000-00000000a001'::uuid,'00000000-0000-0000-0000-00000000b002'::uuid], 'download')->>'count')::int = 2,
  'work order: walkthrough repair + request on one order');
select public.ck(public.maintenance_request_route_get('00000000-0000-0000-0000-00000000b002')->>'vendor_sent_at' is not null, 'work order: request marked sent');
select public.ck((select o->'homes' @> '[{"home_name":"No home picked"}]'::jsonb from jsonb_array_elements(public.maintenance_work_order_list()->'orders') o order by (o->>'order_no')::int desc limit 1), 'work order list: "No home picked" entry');
select public.ck(public.maintenance_vendor_bill_record((select (o->>'id')::uuid from jsonb_array_elements(public.maintenance_work_order_list()->'orders') o order by (o->>'order_no')::int desc limit 1),
  '[{"facility_id":null,"amount":50},{"facility_id":null,"amount":5}]'::jsonb)->>'ok' = 'false', 'bill: no-home line twice refused');
select public.ck((public.maintenance_vendor_bill_record((select (o->>'id')::uuid from jsonb_array_elements(public.maintenance_work_order_list()->'orders') o order by (o->>'order_no')::int desc limit 1),
  '[{"facility_id":"00000000-0000-0000-0000-00000000f009","amount":100},{"facility_id":null,"amount":50}]'::jsonb)->>'total')::numeric = 150, 'bill: home + no-home lines, total $150');
select public.ck((public.maintenance_work_order_record(public.proof_vendor_id('CJ the bug guy'), null,
  array['00000000-0000-0000-0000-00000000b001'::uuid], 'share')->>'count')::int = 1, 'work order: CJ order for the request');
select public.ck(public.maintenance_vendor_bill_record((select (o->>'id')::uuid from jsonb_array_elements(public.maintenance_work_order_list()->'orders') o order by (o->>'order_no')::int desc limit 1),
  '[{"facility_id":null,"amount":50}]'::jsonb)->>'ok' = 'false', 'bill: no-home line refused when the order has no such job');
select public.ck(public.maintenance_set_fixed_by('00000000-0000-0000-0000-00000000b001','vendor', null, 'Ace Plumbing')->>'ok' = 'true', 'Pio: request moved to another vendor');
select public.ck(public.maintenance_request_route_get('00000000-0000-0000-0000-00000000b001')->>'vendor_sent_at' is null, 'another vendor clears "sent" on a request');
select public.ck(public.maintenance_set_fixed_by('00000000-0000-0000-0000-00000000b001', null)->>'ok' = 'true', 'Pio: clear the choice');
select public.ck(public.maintenance_request_route_get('00000000-0000-0000-0000-00000000b001')->>'fixed_by' is null, 'cleared');
reset role;
select public.ck((select description like '%No home picked: Sewer leaking (Smell by the back door)%' from public.task
  where title like 'Check %finished work order #%' order by created_at desc, title limit 1) or exists (select 1 from public.task
  where title like 'Check %finished work order #%' and description like '%No home picked: Sewer leaking (Smell by the back door)%'), 'follow-up lists the no-home request');
select public.ck(exists (select 1 from public.task where title like 'Pay vendor:%$150.00%' and description like '%Home 9 Oak: $100.00 (Furniture)%No home picked: $50.00 (Sewer leaking)%'), 'bill task: cost per home incl. no home');
select public.ck((select count(*) from public.task where id in ('00000000-0000-0000-0000-00000000b001','00000000-0000-0000-0000-00000000b002') and status = 'pending') = 2, 'request status untouched');
select public.ck((select count(*) from public.task_event where task_id = '00000000-0000-0000-0000-00000000b001' and event = 'repair_fixed_by') = 3, 'request: one task event per choice');
select public.ck((select count(*) from public.maintenance_request_route) = 2, 'one route row per routed request');
-- leadership
set role authenticated; select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-0000000000c1',false);
select public.ck(jsonb_array_length(public.maintenance_repair_list('open')->'repairs') = 4, 'leadership: 2 walkthrough repairs + 2 requests');
reset role;
-- Which walkthrough tasks are repairs (the LIC form follow-up is not).
insert into public.task (id, task_type, title, priority, assigned_to, assigned_by, facility_id)
  values ('00000000-0000-0000-0000-00000000c001','walkthrough_item','Resident file: LIC 602 (Out of date)','normal',
          '00000000-0000-0000-0000-0000000000b1','00000000-0000-0000-0000-0000000000b1','00000000-0000-0000-0000-00000000f009');
select public.ck(not has_function_privilege('anon','public.maintenance_repair_task_ids(uuid[])','execute'), 'anon cannot ask which tasks are repairs');
set role authenticated; select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-0000000000b1',false);
select public.ck(public.maintenance_repair_task_ids(array['00000000-0000-0000-0000-00000000a001'::uuid,'00000000-0000-0000-0000-00000000c001'::uuid,
  '00000000-0000-0000-0000-00000000b001'::uuid]) = array['00000000-0000-0000-0000-00000000a001'::uuid], 'repair ids: walkthrough repair yes, LIC form and request no');
select public.ck(public.maintenance_repair_task_ids('{}') = '{}', 'repair ids: empty list');
reset role;
