-- Throwaway-cluster proof for 20261231063700_maintenance_payout_queue (never run on live).
-- Run by scripts/verify-maintenance-payout-queue-sql.sh after the vendor-routing fixture and migration.
\set ON_ERROR_STOP on
alter table public.user_profile add column if not exists is_active boolean default true;
alter table public.vendor add column if not exists display_name text;
alter table public.task add column if not exists closed_at timestamptz, add column if not exists reviewed_at timestamptz,
  add column if not exists review_note text, add column if not exists updated_at timestamptz;
alter table public.task_event add column if not exists from_status text;
alter table public.task add column if not exists task_type text, add column if not exists source text,
  add column if not exists source_entity_type text, add column if not exists source_entity_id uuid;
create table if not exists public.facility_maintenance (id uuid primary key default gen_random_uuid(), facility_id uuid, vendor_id uuid,
  vendor_name text, category text, item_equipment text, problem_reported text, invoice_number text, invoice_amount numeric,
  status text not null default 'open', date_reported date, date_completed date, paid boolean not null default false, payment_date date,
  payment_method text, funding_source text, notes text, pay_task_id uuid, created_at timestamptz default now(), updated_at timestamptz default now());
create table public.proof_payout (user_id uuid primary key);
create table public.proof_ops (user_id uuid primary key);
create function public.can_run_payout() returns boolean language sql stable as $$
  select exists (select 1 from public.proof_payout where user_id = auth.uid()) $$;
create function public.can_use_facility_ops_records() returns boolean language sql stable as $$
  select exists (select 1 from public.proof_ops where user_id = auth.uid()) $$;
\i supabase/migrations/20261231063700_maintenance_payout_queue.sql
\i supabase/migrations/20261231063700_maintenance_payout_queue.sql

do $$
declare
  boss uuid := '00000000-0000-0000-0000-0000000000a1'; gone uuid := '00000000-0000-0000-0000-0000000000a2';
  ops uuid := '00000000-0000-0000-0000-0000000000a3'; nobody uuid := '00000000-0000-0000-0000-0000000000a4';
  f uuid := gen_random_uuid(); cj uuid; ce uuid; m1 uuid; m2 uuid; m3 uuid; m4 uuid; t1 uuid; w uuid; b uuid; tb uuid; tv uuid; m5 uuid; d date := (now() at time zone 'America/Los_Angeles')::date;
  r jsonb; q jsonb; ok boolean; n int;
begin
  insert into public.user_profile (id, is_active) values (boss, true), (gone, false), (ops, true), (nobody, true);
  insert into public.proof_payout values (boss), (gone);
  insert into public.proof_ops values (ops);
  insert into public.facility (id, name, home_number) values (f, '#12 Elm House', '12');
  select id into cj from public.maintenance_vendor where name = 'CJ the bug guy';
  select id into ce from public.maintenance_vendor where name = 'Cesar Salas';
  assert (select pay_method from public.maintenance_vendor where id = cj) = 'zelle', 'CJ seeded Zelle';
  assert (select pay_method from public.maintenance_vendor where id = ce) = 'check', 'Cesar seeded check';
  assert (select pay_method from public.maintenance_vendor where name = 'Jose Resendiz') = 'zelle', 'Jose seeded Zelle';

  m1 := gen_random_uuid();
  insert into public.task (title, assigned_to, task_type, source, source_entity_type, source_entity_id)
    values ('Pay vendor: CJ', '00000000-0000-0000-0000-0000000000e1', 'task', 'auto', 'facility_maintenance', m1) returning id into t1;
  insert into public.facility_maintenance (id, facility_id, maint_vendor_id, category, item_equipment, invoice_amount, pay_task_id, payment_method)
    values (m1, f, cj, 'Pest control', 'Ants', 150, t1, 'Zelle to the SSC Main account') ;
  -- an unrelated task that a hand-edited pay_task_id points at: Mark paid must NOT close it
  insert into public.task (title, task_type, source) values ('Civil penalty: pay', 'civil_penalty_payment', 'auto') returning id into tv;
  insert into public.facility_maintenance (facility_id, item_equipment, invoice_amount, pay_task_id) values (f, 'Hijack', 75, tv) returning id into m5;
  insert into public.facility_maintenance (facility_id, maint_vendor_id, category, item_equipment, invoice_amount)
    values (f, ce, 'Appliance replacement', 'Dryer', 600) returning id into m2;
  insert into public.facility_maintenance (facility_id, item_equipment, invoice_amount) values (f, 'No bill yet', null) returning id into m3;
  insert into public.facility_maintenance (facility_id, item_equipment, invoice_amount, status) values (f, 'Cancelled', 90, 'cancelled') returning id into m4;
  insert into public.maintenance_work_order (maint_vendor_id, task_ids, sent_via) values (cj, array[t1], 'download') returning id into w;
  insert into public.task (title, task_type, source, source_entity_type, source_entity_id)
    values ('Pay vendor: work order', 'task', 'auto', 'maintenance_work_order', w) returning id into tb;
  insert into public.maintenance_vendor_bill (work_order_id, lines, total, task_id)
    values (w, jsonb_build_array(jsonb_build_object('facility_id', f, 'amount', 200)), 200, tb) returning id into b;

  perform set_config('request.jwt.claim.sub', boss::text, true);
  set local role authenticated;
  q := public.maintenance_payout_queue(0);
  assert jsonb_array_length(q->'items') = 4, 'queue lists 3 unpaid log rows + 1 bill, not no-amount or cancelled: ' || (q->'items')::text;
  assert exists (select 1 from jsonb_array_elements(q->'items') x where x->>'id' = m1::text and x->>'pay_method' = 'zelle' and x->>'vendor' = 'CJ the bug guy'), 'log row carries vendor default Zelle';
  assert exists (select 1 from jsonb_array_elements(q->'items') x where x->>'id' = m2::text and x->>'pay_method' = 'check'), 'Cesar row default check';
  assert exists (select 1 from jsonb_array_elements(q->'items') x where x->>'kind' = 'bill' and x->>'pay_method' = 'zelle' and (x->>'amount')::numeric = 200), 'bill in queue';

  -- dry run writes nothing
  r := public.maintenance_payout_mark_paid('log', m1, 'zelle', (now() at time zone 'America/Los_Angeles')::date, 'ZC-1', true);
  assert (r->>'ok')::boolean and (r->>'dry_run')::boolean, 'dry run ok';
  reset role;
  assert not (select paid from public.facility_maintenance where id = m1), 'dry run did not mark paid';
  set local role authenticated;
  -- refusals, each with its own reason
  assert public.maintenance_payout_mark_paid('log', m1, 'bitcoin', d, null, false)->>'error' like 'Pick how%', 'bad method refused';
  assert public.maintenance_payout_mark_paid('log', m2, 'check', d, null, false)->>'error' = 'Type the check number.', 'check without number refused';
  assert public.maintenance_payout_mark_paid('log', m1, 'zelle', d + 5, null, false)->>'error' like 'Pick the date%', 'future date refused';
  assert public.maintenance_payout_mark_paid('log', m3, 'zelle', d - 1, null, false)->>'error' = 'This record has no amount owed.', 'no amount refused';
  assert public.maintenance_payout_mark_paid('log', m4, 'zelle', d - 1, null, false)->>'error' = 'This record is cancelled.', 'cancelled refused';
  assert public.maintenance_payout_mark_paid('log', m1, 'zelle', d - 1, repeat('x', 81), false)->>'error' like 'Keep the%', 'long reference refused';
  assert public.maintenance_payout_mark_paid('nope', m1, 'zelle', d - 1, null, false)->>'error' = 'Unknown item.', 'unknown kind refused';
  r := public.maintenance_payout_mark_paid('bill', b, 'zelle', d - 1, null, true);
  assert (r->>'dry_run')::boolean, 'bill dry run';
  reset role;
  assert (select paid_at is null from public.maintenance_vendor_bill where id = b), 'bill dry run wrote nothing';
  set local role authenticated;
  -- hand-edited link to an unrelated task: marked paid, the victim task stays open
  assert (public.maintenance_payout_mark_paid('log', m5, 'cash', d - 1, null, false)->>'ok')::boolean, 'hijack row marks paid';
  reset role;
  assert (select status from public.task where id = tv) = 'pending', 'unrelated task NOT closed';
  set local role authenticated;
  -- real
  r := public.maintenance_payout_mark_paid('log', m1, 'zelle', d - 1, 'ZC-1', false);
  assert (r->>'ok')::boolean, 'mark paid log: ' || r::text;
  assert not (public.maintenance_payout_mark_paid('log', m1, 'zelle', d - 1, null, false)->>'ok')::boolean, 'second mark refused';
  r := public.maintenance_payout_mark_paid('bill', b, 'zelle', d - 1, null, false);
  assert (r->>'ok')::boolean, 'mark paid bill: ' || r::text;
  assert public.maintenance_payout_mark_paid('bill', b, 'zelle', d - 1, null, false)->>'error' like '%already%', 'second bill mark refused';
  q := public.maintenance_payout_queue(0);
  assert jsonb_array_length(q->'items') = 1, 'only Cesar left unpaid';
  q := public.maintenance_payout_queue(30);
  assert jsonb_array_length(q->'items') = 4, 'paid ones come back with p_paid_days';
  reset role;
  assert (select paid and payment_method = 'zelle' and pay_reference = 'ZC-1' and paid_by = boss from public.facility_maintenance where id = m1), 'log row stamped';
  assert (select notes like '%How to pay (typed before Mark paid): Zelle to the SSC Main account%' from public.facility_maintenance where id = m1), 'old typed pay note kept';
  assert (select status from public.task where id = t1) = 'approved', 'log pay task closed';
  assert (select status from public.task where id = tb) = 'approved', 'bill pay task closed';
  assert (select count(*) from public.task_event where task_id in (t1, tb) and event = 'approved') = 2, 'one event each';
  set local role authenticated;
  -- reopen
  assert not (public.maintenance_payout_reopen('log', m1, '')->>'ok')::boolean, 'reopen needs a reason';
  assert (public.maintenance_payout_reopen('log', m1, 'Wrong row')->>'ok')::boolean, 'reopen ok';
  assert public.maintenance_payout_reopen('log', m2, 'not paid')->>'error' like '%not marked paid%', 'reopen of unpaid refused';
  assert (public.maintenance_payout_reopen('bill', b, 'Wrong bill')->>'ok')::boolean, 'reopen bill ok';
  assert jsonb_array_length(public.maintenance_payout_queue(0)->'items') = 3, 'back in the queue (m5 still paid)';
  reset role;
  assert (select pay_task_id is null from public.facility_maintenance where id = m1), 'undo unlinks the closed task';
  assert (select status from public.task where id = t1) = 'approved', 'closed task stays closed';
  update public.maintenance_vendor_bill set note = repeat('n', 480) where id = b;
  set local role authenticated;
  perform public.maintenance_payout_mark_paid('bill', b, 'zelle', d - 1, null, false);
  assert (public.maintenance_payout_reopen('bill', b, 'Again')->>'ok')::boolean, 'reopen at the note cap ok';
  reset role;
  assert (select note like 'nnnn%' and length(note) <= 500 from public.maintenance_vendor_bill where id = b), 'maintenance note start kept';
  set local role authenticated;
  -- vendor default
  assert (public.maintenance_vendor_set_pay_method(ce, 'ach')->>'ok')::boolean, 'set vendor pay method';
  assert not (public.maintenance_vendor_set_pay_method(ce, 'venmo')->>'ok')::boolean, 'bad vendor method refused';
  assert not (public.maintenance_vendor_set_pay_method(gen_random_uuid(), 'ach')->>'ok')::boolean, 'unknown vendor refused';
  assert jsonb_array_length(public.maintenance_vendor_pick_list()) >= 4, 'pick list for payout seat';

  -- inactive payout login refused
  perform set_config('request.jwt.claim.sub', gone::text, true);
  ok := false; begin perform public.maintenance_payout_queue(0); exception when sqlstate '42501' then ok := true; end;
  assert ok, 'inactive payout login refused';
  ok := false; begin perform public.maintenance_payout_reopen('log', m5, 'x'); exception when sqlstate '42501' then ok := true; end;
  assert ok, 'inactive payout login cannot undo';
  -- log seat: pick list yes, queue no
  perform set_config('request.jwt.claim.sub', ops::text, true);
  assert jsonb_array_length(public.maintenance_vendor_pick_list()) >= 4, 'pick list for log seat';
  ok := false; begin perform public.maintenance_payout_queue(0); exception when sqlstate '42501' then ok := true; end;
  assert ok, 'log seat cannot open the payout queue';
  ok := false; begin perform public.maintenance_payout_mark_paid('log', m2, 'check', d, '1', false); exception when sqlstate '42501' then ok := true; end;
  assert ok, 'log seat cannot mark paid';
  ok := false; begin perform public.maintenance_vendor_set_pay_method(ce, 'check'); exception when sqlstate '42501' then ok := true; end;
  assert ok, 'log seat cannot change vendor pay method';
  ok := false; begin perform public.maintenance_payout_reopen('log', m5, 'x'); exception when sqlstate '42501' then ok := true; end;
  assert ok, 'log seat cannot undo paid';
  -- nobody
  perform set_config('request.jwt.claim.sub', nobody::text, true);
  ok := false; begin perform public.maintenance_vendor_pick_list(); exception when sqlstate '42501' then ok := true; end;
  assert ok, 'other login refused pick list';
  ok := false; begin perform public.maintenance__close_pay_task(t1, 'facility_maintenance', m1, 'x'); exception when insufficient_privilege then ok := true; end;
  assert ok, 'internal close helper not callable';
  reset role; set local role anon;
  ok := false; begin perform public.maintenance_payout_queue(0); exception when insufficient_privilege then ok := true; end;
  assert ok, 'anon cannot execute the queue';
  reset role;
  raise notice 'ALL CHECKS PASSED';
end $$;
