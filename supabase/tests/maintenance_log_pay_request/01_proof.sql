-- Throwaway-cluster proof for 20261223114300 (never run on live). Run by scripts/verify-maintenance-log-pay-request-sql.sh.
\set ON_ERROR_STOP on
create table public.facility_document (id uuid primary key default gen_random_uuid(), document_type text);
create table public.facility_maintenance (id uuid primary key default gen_random_uuid(), facility_id uuid, vendor_id uuid, vendor_name text,
  item_equipment text, invoice_number text, invoice_amount numeric, paid boolean default false, payment_method text, funding_source text);
create table public.proof_ops (user_id uuid primary key);
create function public.can_use_facility_ops_records() returns boolean language sql stable as $$
  select exists (select 1 from public.proof_ops where user_id = auth.uid()) $$;
\i supabase/migrations/20261223114300_maintenance_log_pay_request.sql
\i supabase/migrations/20261223114300_maintenance_log_pay_request.sql
do $$
declare f uuid := gen_random_uuid(); m1 uuid; m2 uuid; m3 uuid; r jsonb; r2 jsonb; n int; ok boolean;
begin
  insert into public.facility (id, name, home_number) values (f, '#12 Elm House', '12');
  insert into public.proof_ops values ('00000000-0000-0000-0000-0000000000a1');
  insert into public.facility_maintenance (facility_id, vendor_name, item_equipment, invoice_number, invoice_amount, payment_method) values (f, 'CJ the bug guy', 'Pest control', 'A-1', 150, 'Zelle') returning id into m1;
  insert into public.facility_maintenance (facility_id, vendor_name, invoice_amount) values (f, 'No amount', null) returning id into m2;
  insert into public.facility_maintenance (facility_id, vendor_name, invoice_amount, paid) values (f, 'Paid already', 90, true) returning id into m3;
  perform set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000a1', false);
  set local role authenticated;
  r := public.maintenance_log_request_payment(m1);
  assert (r->>'ok')::boolean and not (r->>'already')::boolean, 'first call makes a task';
  r2 := public.maintenance_log_request_payment(m1);
  assert (r2->>'ok')::boolean and (r2->>'already')::boolean and r2->>'task_id' = r->>'task_id', 'second call returns the same task';
  reset role;
  select count(*) into n from public.task where source_entity_type = 'facility_maintenance' and source_entity_id = m1; assert n = 1, 'exactly one task';
  assert (select assigned_to from public.task where id = (r->>'task_id')::uuid) = '00000000-0000-0000-0000-0000000000e1', 'goes to accounting assignee';
  assert (select title from public.task where id = (r->>'task_id')::uuid) like 'Pay vendor: CJ the bug guy $150.00%', 'title';
  set local role authenticated;
  assert not (public.maintenance_log_request_payment(m2)->>'ok')::boolean, 'no amount refused';
  assert not (public.maintenance_log_request_payment(m3)->>'ok')::boolean, 'paid refused';
  perform set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000b2', false);
  ok := false; begin perform public.maintenance_log_request_payment(m1); exception when sqlstate '42501' then ok := true; end;
  assert ok, 'non-member refused';
  reset role; set local role anon;
  ok := false; begin perform public.maintenance_log_request_payment(m1); exception when insufficient_privilege then ok := true; end;
  assert ok, 'anon cannot execute';
  reset role;
  insert into public.facility_document (document_type) values ('payment_proof');
  ok := false; begin insert into public.facility_document (document_type) values ('bogus'); exception when check_violation then ok := true; end;
  assert ok, 'bogus doc type still refused';
  raise notice 'ALL CHECKS PASSED';
end $$;
