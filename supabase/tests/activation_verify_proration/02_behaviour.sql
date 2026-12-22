\set ON_ERROR_STOP on
create temp table res(n text);
do $$
declare
  pp uuid; mc uuid; r1 uuid; r2 uuid; r3 uuid; p1 uuid; p2 uuid; p3 uuid; out jsonb; n int; a1 uuid; ok boolean;
  today date := date '2026-12-22';
begin
  insert into payer_alias(canonical) values ('mastercare_long_term') returning id into mc;
  insert into payer_alias(canonical) values ('kaiser') returning id into pp;
  -- r1: wrap approved 11/13, only December invoiced  -> MUST flag
  insert into resident(first_name,last_name) values ('A','One') returning id into r1;
  insert into billing_profile(resident_id,payer_alias_id,start_date,authorization_start_date,created_at) values (r1,mc,'2026-12-01','2026-11-13','2026-12-10') returning id into p1;
  insert into accounting_invoice(billing_profile_id,period_start,period_end) values (p1,'2026-12-01','2026-12-31');
  -- r2: invoice covers the start date -> must NOT flag
  insert into resident(first_name,last_name) values ('B','Two') returning id into r2;
  insert into billing_profile(resident_id,payer_alias_id,start_date,authorization_start_date,created_at) values (r2,mc,'2026-11-13','2026-11-13','2026-12-10') returning id into p2;
  insert into accounting_invoice(billing_profile_id,period_start,period_end) values (p2,'2026-11-13','2026-11-30'),(p2,'2026-12-01','2026-12-31');
  -- r3: Kaiser payer -> excluded, and an OLD legacy profile -> excluded
  insert into resident(first_name,last_name) values ('C','Three') returning id into r3;
  insert into billing_profile(resident_id,payer_alias_id,start_date,created_at) values (r3,pp,'2026-11-13','2026-12-10') returning id into p3;
  insert into resident(first_name,last_name) values ('D','Four') returning id into a1;
  insert into billing_profile(resident_id,payer_alias_id,start_date,created_at) values (a1,mc,'2025-03-01','2025-03-01');

  out := public.proration_gap_sweep(true, today);
  assert jsonb_array_length(out)=1, 'dry run should list exactly one profile, got '||out::text;
  assert (out->0->>'profile')::uuid = p1 and out->0->>'from'='2026-11-13' and out->0->>'to'='2026-11-30', 'wrong gap: '||out::text;
  select count(*) into n from task where task_type='proration_gap'; assert n=0, 'dry run must write nothing';
  select count(*) into n from accounting_invoice; assert n=3, 'must never touch invoices';

  perform public.proration_gap_sweep(false, today);
  select count(*) into n from task where task_type='proration_gap' and source_entity_id=p1 and assigned_to='00000000-0000-0000-0000-0000000000bb' and priority='high'; assert n=1, 'one high task for accountant';
  perform public.proration_gap_sweep(false, today);
  select count(*) into n from task where task_type='proration_gap'; assert n=1, 'idempotent: second run adds nothing';
  select count(*) into n from accounting_invoice; assert n=3, 'invoices untouched after real run';

  -- activation alert -> checklist task
  insert into system_alert(alert_type,resident_id,title) values ('accountant_verify_new_resident_billing', r1, 'x') returning id into a1;
  select count(*) into n from task where task_type='activation_verify_billing' and source_entity_id=a1 and description like '%BACK-PRORATE%' and assigned_to='00000000-0000-0000-0000-0000000000bb'; assert n=1, 'accountant checklist task';
  insert into system_alert(alert_type,resident_id,title) values ('rsc_verify_new_resident_setup', r1, 'y');
  select count(*) into n from task where task_type='activation_verify_setup' and assigned_to='00000000-0000-0000-0000-0000000000cc'; assert n=1, 'rsc checklist task';
  insert into system_alert(alert_type,resident_id,title) values ('something_else', r1, 'z');
  select count(*) into n from task; assert n=3, 'unrelated alert makes no task';
  insert into system_alert(alert_type,resident_id,title) values ('accountant_verify_new_resident_billing', null, 'no resident');
  select count(*) into n from task; assert n=3, 'alert without a resident makes no task and does not fail';
  raise notice 'ALL CHECKS PASSED';
end $$;
