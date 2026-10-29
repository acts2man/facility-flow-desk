-- Behaviour proofs for 20261029132011_discharge_edit_and_do_not_readmit.sql.
-- Throwaway cluster only (scripts/verify-discharge-edit-sql.sh).
\set ON_ERROR_STOP on

-- ── People and places ───────────────────────────────────────────────────────
insert into public.user_profile (id, email, first_name, last_name) values
  ('a0000000-0000-0000-0000-000000000001', 'rsc@example.test',  'Rita', 'Coordinator'),
  ('a0000000-0000-0000-0000-000000000002', 'ed@example.test',   'Ed',   'Director'),
  ('a0000000-0000-0000-0000-000000000003', 'acct@example.test', 'Ann',  'Accounting'),
  ('7c46209b-2489-4f63-a2eb-8dacb8e0f1a0', 'exec@example.test', 'Bed',  'LeaseExec');
insert into public.functional_assignment values
  ('rsc@example.test', 'resident_services_coordinator'),
  ('ed@example.test',  'executive_director'),
  ('acct@example.test','accounting_manager');
insert into public.app_config values ('task_department_default_accounting', 'acct@example.test');
insert into public.facility values ('f0000000-0000-0000-0000-000000000001', '#7 Home One', 'LLC-0001');
insert into public.bed values ('b0000000-0000-0000-0000-000000000001', 'occupied', now()),
                              ('b0000000-0000-0000-0000-000000000002', 'occupied', now());
insert into public.payer_alias values
  ('e0000000-0000-0000-0000-000000000001', 'MasterCare Long-Term', 'reverse', false, 'usage_based', false);

-- R1: active, open stay, active assignment, arrears profile, open hold,
-- active bed-lease payout rate with an unpaid October obligation.
insert into public.resident (id, first_name, last_name, status, llc_id, assigned_facility_id, assigned_bed_id, move_in_date)
values ('c0000000-0000-0000-0000-000000000001', 'Rose', 'One', 'active', 'LLC-0001',
        'f0000000-0000-0000-0000-000000000001', 'b0000000-0000-0000-0000-000000000001', '2026-09-01');
insert into public.resident_stay (resident_id, stay_number, move_in_date, facility_id, is_current)
values ('c0000000-0000-0000-0000-000000000001', 1, '2026-09-01', 'f0000000-0000-0000-0000-000000000001', true);
insert into public.assignment (id, resident_id, bed_id, start_date, status)
values ('d0000000-0000-0000-0000-000000000001', 'c0000000-0000-0000-0000-000000000001',
        'b0000000-0000-0000-0000-000000000001', '2026-09-01', 'active');
insert into public.billing_profile values
  ('90000000-0000-0000-0000-000000000001', 'c0000000-0000-0000-0000-000000000001',
   'e0000000-0000-0000-0000-000000000001', 'MasterCare Long-Term', 3000, 'monthly', 'active', true, '2026-09-01', null);
insert into public.accounting_invoice (resident_id, billing_profile_id, payer_alias_id, number, period_start, period_end, total, balance, status)
values ('c0000000-0000-0000-0000-000000000001', '90000000-0000-0000-0000-000000000001',
        'e0000000-0000-0000-0000-000000000001', 'LLC-0001-INV-2026-0001', '2026-09-01', '2026-09-30', 3000, 3000, 'open');
insert into public.resident_hold_event (resident_id, status, hold_start)
values ('c0000000-0000-0000-0000-000000000001', 'active', '2026-10-08 10:00-07');
insert into public.bed_lease_payout_rate (resident_id, facility_id, monthly_payout, effective_start, status)
values ('c0000000-0000-0000-0000-000000000001', 'f0000000-0000-0000-0000-000000000001', 1000, '2026-09-01', 'active');
insert into public.bed_lease_payout_obligation (resident_id, service_month, amount_owed, status)
values ('c0000000-0000-0000-0000-000000000001', '2026-10-01', 1000, 'unpaid');

-- R2: already discharged with a BLANK date (the 14-resident case). Set as the
-- owner with the escape hatch on, so no review task exists yet.
begin;
select set_config('app.suppress_discharge_task', 'on', true);
insert into public.resident (id, first_name, last_name, status, llc_id, assigned_facility_id)
values ('c0000000-0000-0000-0000-000000000002', 'Sam', 'Two', 'active', 'LLC-0001', 'f0000000-0000-0000-0000-000000000001');
update public.resident set status = 'discharged' where id = 'c0000000-0000-0000-0000-000000000002';
commit;
insert into public.resident_stay (resident_id, stay_number, move_in_date, is_current)
values ('c0000000-0000-0000-0000-000000000002', 1, '2026-06-01', true);
insert into public.assignment (resident_id, bed_id, start_date, end_date, status)
values ('c0000000-0000-0000-0000-000000000002', 'b0000000-0000-0000-0000-000000000002', '2026-06-01', '2026-08-15', 'completed');
insert into public.billing_profile values
  ('90000000-0000-0000-0000-000000000002', 'c0000000-0000-0000-0000-000000000002',
   'e0000000-0000-0000-0000-000000000001', 'MasterCare Long-Term', 3000, 'monthly', 'inactive', false, '2026-06-01', '2026-08-15');

-- R3: a plain active resident discharged through the normal dialog path.
insert into public.resident (id, first_name, last_name, status, llc_id, assigned_facility_id)
values ('c0000000-0000-0000-0000-000000000003', 'Tia', 'Three', 'active', 'LLC-0001', 'f0000000-0000-0000-0000-000000000001');
insert into public.resident_stay (resident_id, stay_number, move_in_date, is_current, discharge_date)
values ('c0000000-0000-0000-0000-000000000003', 1, '2025-01-01', false, '2025-06-30');
insert into public.resident_stay (resident_id, stay_number, move_in_date, is_current)
values ('c0000000-0000-0000-0000-000000000003', 2, '2026-07-01', true);

-- Sign in as the resident services coordinator (not an exec).
select set_config('request.jwt.claim.sub', 'a0000000-0000-0000-0000-000000000001', false),
       set_config('request.jwt.claims', '{"email":"rsc@example.test"}', false);
set role authenticated;

-- ── T4: Discharge dialog path closes the stay ──────────────────────────────
select public.discharge_resident('c0000000-0000-0000-0000-000000000003', '2026-10-01', 'family', '2026-10-01', 'Moved in with son');
do $$
declare s record; n int;
begin
  select * into s from public.resident_stay where resident_id = 'c0000000-0000-0000-0000-000000000003' and stay_number = 2;
  if s.is_current or s.discharge_date is distinct from '2026-10-01' or s.discharge_reason is distinct from 'Moved in with son' then
    raise exception 'FAIL T4: stay 2 not closed: % % %', s.is_current, s.discharge_date, s.discharge_reason;
  end if;
  select discharge_date into s from public.resident_stay where resident_id = 'c0000000-0000-0000-0000-000000000003' and stay_number = 1;
  if s.discharge_date <> '2025-06-30' then raise exception 'FAIL T4: earlier closed stay was touched'; end if;
  select count(*) into n from public.resident_note where resident_id = 'c0000000-0000-0000-0000-000000000003';
  if n <> 0 then raise exception 'FAIL: the date-change trigger fired on the discharge itself (% notes)', n; end if;
  select count(*) into n from public.task where task_type = 'discharge_billing_review' and source_entity_id = 'c0000000-0000-0000-0000-000000000003';
  if n <> 1 then raise exception 'FAIL: refactored billing review trigger made % tasks', n; end if;
  raise notice 'ok T4: discharge_resident closes the open stay (date + reason, is_current=false); older stay untouched; one review task; no change note';
end $$;

-- ── Discharge R1 on 10/10 through the normal path ───────────────────────────
select public.discharge_resident('c0000000-0000-0000-0000-000000000001', '2026-10-10', 'family', '2026-10-10', 'Went home');
reset role;
-- The review task was closed by accounting before the date is corrected.
update public.task set status = 'approved', closed_at = now()
 where task_type = 'discharge_billing_review' and source_entity_id = 'c0000000-0000-0000-0000-000000000001';
create table public.snap as
select (select count(*) from public.accounting_invoice where resident_id = 'c0000000-0000-0000-0000-000000000001') as inv_n,
       (select string_agg(number || ':' || total || ':' || balance || ':' || status, ',' order by number)
          from public.accounting_invoice where resident_id = 'c0000000-0000-0000-0000-000000000001') as inv,
       (select count(*) from public.final_invoice_call) as calls,
       (select string_agg(md5(h::text), ',') from public.resident_hold_event h) as holds,
       (select string_agg(md5(o::text), ',') from public.bed_lease_payout_obligation o) as obligations,
       (select string_agg(md5(r::text), ',') from public.bed_lease_payout_rate r) as rates,
       (select string_agg(md5(b::text), ',' order by id) from public.bed b) as beds;
grant select on public.snap to authenticated;
set role authenticated;

-- ── Refusals ────────────────────────────────────────────────────────────────
do $$ begin
  begin perform public.edit_resident_discharge('c0000000-0000-0000-0000-000000000001', '2099-01-01', 'family', null);
        raise exception 'FAIL: future date accepted';
  exception when sqlstate '22023' then raise notice 'ok: future date refused (%)', sqlerrm; end;
  begin perform public.edit_resident_discharge('c0000000-0000-0000-0000-000000000001', '2026-08-01', 'family', null);
        raise exception 'FAIL: date before move-in accepted';
  exception when sqlstate '22023' then raise notice 'ok: before move-in refused (%)', sqlerrm; end;
  begin perform public.edit_resident_discharge('c0000000-0000-0000-0000-000000000001', '2026-10-05', 'deceased', null);
        raise exception 'FAIL: deceased type on a discharged resident accepted';
  exception when sqlstate '22023' then raise notice 'ok: type deceased refused while status is discharged'; end;
end $$;

-- ── T1 / T2 / T3: edit R1 10/10 → 10/05 ─────────────────────────────────────
select public.edit_resident_discharge('c0000000-0000-0000-0000-000000000001', '2026-10-05', 'family', 'Corrected: left on the 5th');
do $$
declare r record; s record; n int; t record; sn record;
begin
  select * into sn from public.snap;
  select discharge_date, discharge_type, discharge_reason, status into r
    from public.resident where id = 'c0000000-0000-0000-0000-000000000001';
  if r.discharge_date <> '2026-10-05' or r.discharge_type <> 'family' or r.discharge_reason <> 'Corrected: left on the 5th' or r.status <> 'discharged' then
    raise exception 'FAIL T1: resident = %', r;
  end if;
  select * into s from public.resident_stay where resident_id = 'c0000000-0000-0000-0000-000000000001';
  if s.is_current or s.discharge_date <> '2026-10-05' or s.discharge_reason <> 'Corrected: left on the 5th' then
    raise exception 'FAIL T1: stay = % % %', s.is_current, s.discharge_date, s.discharge_reason;
  end if;
  raise notice 'ok T1: resident date/type/reason and the latest stay show 10/05 + new reason, is_current=false';

  select end_date, status into r from public.assignment where id = 'd0000000-0000-0000-0000-000000000001';
  if r.end_date <> '2026-10-05' or r.status <> 'completed' then raise exception 'FAIL T2: assignment = %', r; end if;
  select end_date, status, billing_active into r from public.billing_profile where id = '90000000-0000-0000-0000-000000000001';
  if r.end_date <> '2026-10-05' or r.status <> 'inactive' or r.billing_active then raise exception 'FAIL T2: profile = %', r; end if;
  select count(*) into n from public.accounting_invoice where resident_id = 'c0000000-0000-0000-0000-000000000001';
  if n <> sn.inv_n
     or (select string_agg(number || ':' || total || ':' || balance || ':' || status, ',' order by number)
           from public.accounting_invoice where resident_id = 'c0000000-0000-0000-0000-000000000001') is distinct from sn.inv
     or (select count(*) from public.final_invoice_call) <> sn.calls then
    raise exception 'FAIL T2: invoices changed or final invoicing re-ran';
  end if;
  if (select string_agg(md5(h::text), ',') from public.resident_hold_event h) is distinct from sn.holds
     or (select string_agg(md5(o::text), ',') from public.bed_lease_payout_obligation o) is distinct from sn.obligations
     or (select string_agg(md5(x::text), ',') from public.bed_lease_payout_rate x) is distinct from sn.rates
     or (select string_agg(md5(b::text), ',' order by id) from public.bed b) is distinct from sn.beds then
    raise exception 'FAIL T2: a hold, payout, rate or bed row changed';
  end if;
  raise notice 'ok T2: assignment + profile end 10/05, profile still inactive; % invoice(s) unchanged, no new final-invoice call; holds/payouts/rates/beds unchanged', n;

  select * into t from public.task where task_type = 'discharge_billing_review' and source_entity_id = 'c0000000-0000-0000-0000-000000000001';
  if t.status <> 'pending' or t.closed_at is not null
     or t.description not like 'DISCHARGE DATE CHANGED 10/10/2026 → 10/05/2026 on % by Rita Coordinator. Re-verify final billing against the new date.%' then
    raise exception 'FAIL T3: task = % / %', t.status, left(t.description, 140);
  end if;
  if t.priority <> 'high' then raise exception 'FAIL T3: priority % (final arrears invoice runs past 10/05)', t.priority; end if;
  select count(*) into n from public.task_event where task_id = t.id and event = 'discharge_date_changed'
     and from_status = 'approved' and to_status = 'pending';
  if n <> 1 then raise exception 'FAIL T3: task_event count %', n; end if;
  select count(*) into n from public.resident_note
   where resident_id = 'c0000000-0000-0000-0000-000000000001' and note_type = 'administrative'
     and body = 'Discharge date changed from 10/10/2026 to 10/05/2026 by Rita Coordinator. Reason: Corrected: left on the 5th.'
     and author_user_id = 'a0000000-0000-0000-0000-000000000001';
  if n <> 1 then raise exception 'FAIL T3: administrative note missing'; end if;
  select count(*) into n from public.system_alert where context_key = 'task_assigned_' || t.id and resolved_at is null;
  if n <> 1 then raise exception 'FAIL T3: open task alert count %', n; end if;
  raise notice 'ok T3: review task reopened (approved → pending, high) with the DISCHARGE DATE CHANGED line, task_event, alert; Administrative note written';

  select count(*) into n from public.task
   where resident_id = 'c0000000-0000-0000-0000-000000000001' and priority = 'high'
     and assigned_to = '7c46209b-2489-4f63-a2eb-8dacb8e0f1a0'
     and title = 'ACTION NEEDED: discharge date changed 10/10/2026 → 10/05/2026 — Rose One'
     and description like '%bed-lease payouts were stopped at the old date. Open Bed Lease → #7 Home One → Stop Payouts with the new date and check for overpayment.';
  if n <> 1 then raise exception 'FAIL: bed-lease action task count %', n; end if;
  raise notice 'ok: bed-lease action task for the exec; Stop Payouts NOT re-run (rate/obligations unchanged)';
end $$;

-- Changing only the reason (same date) fires nothing new.
select public.edit_resident_discharge('c0000000-0000-0000-0000-000000000001', '2026-10-05', 'family', 'Left on the 5th with daughter');
do $$ declare n int; begin
  select count(*) into n from public.resident_note where resident_id = 'c0000000-0000-0000-0000-000000000001';
  if n <> 1 then raise exception 'FAIL: same-date edit wrote a note (% notes)', n; end if;
  if (select discharge_reason from public.resident_stay where resident_id = 'c0000000-0000-0000-0000-000000000001') <> 'Left on the 5th with daughter' then
    raise exception 'FAIL: stay reason not updated';
  end if;
  raise notice 'ok: reason-only edit updates resident + stay, no note/task';
end $$;

-- ── Blank old date: R2 gets its first date ──────────────────────────────────
select public.edit_resident_discharge('c0000000-0000-0000-0000-000000000002', '2026-08-15', 'other', null);
do $$ declare n int; t record; begin
  if (select end_date from public.assignment where resident_id = 'c0000000-0000-0000-0000-000000000002') <> '2026-08-15'
     or (select end_date from public.billing_profile where id = '90000000-0000-0000-0000-000000000002') <> '2026-08-15' then
    raise exception 'FAIL: blank-date edit moved assignment/profile';
  end if;
  if exists (select 1 from public.resident_stay where resident_id = 'c0000000-0000-0000-0000-000000000002'
              and (is_current or discharge_date <> '2026-08-15' or discharge_reason <> 'other')) then
    raise exception 'FAIL: R2 stay not closed';
  end if;
  select count(*) into n from public.resident_note where resident_id = 'c0000000-0000-0000-0000-000000000002'
     and body = 'Discharge date changed from blank to 08/15/2026 by Rita Coordinator. Reason: —.';
  if n <> 1 then raise exception 'FAIL: blank → date note missing'; end if;
  select * into t from public.task where task_type = 'discharge_billing_review' and source_entity_id = 'c0000000-0000-0000-0000-000000000002';
  if t.id is null or t.status <> 'pending' or t.description not like 'DISCHARGE DATE CHANGED blank → 08/15/2026 %'
     or t.description not like '%effective 2026-08-15%' then
    raise exception 'FAIL: review task not created from the new date: %', left(coalesce(t.description,'<none>'), 200);
  end if;
  select count(*) into n from public.task_event where task_id = t.id;
  if n < 2 then raise exception 'FAIL: created + discharge_date_changed events expected, got %', n; end if;
  raise notice 'ok: blank old date → assignment/profile untouched, stay closed, note "from blank", review task created from the new date';
end $$;

-- ── T5 / T6: Do Not Readmit ─────────────────────────────────────────────────
do $$ begin
  begin perform public.set_resident_do_not_readmit('c0000000-0000-0000-0000-000000000001', '   ');
        raise exception 'FAIL: flag without reason accepted';
  exception when sqlstate '22023' then raise notice 'ok: flag without a reason refused'; end;
end $$;
select public.set_resident_do_not_readmit('c0000000-0000-0000-0000-000000000001', 'Assaulted staff 10/04');
do $$ declare r record; begin
  select do_not_readmit, do_not_readmit_reason, do_not_readmit_set_by, do_not_readmit_set_at into r
    from public.resident where id = 'c0000000-0000-0000-0000-000000000001';
  if not r.do_not_readmit or r.do_not_readmit_reason <> 'Assaulted staff 10/04'
     or r.do_not_readmit_set_by <> 'rsc@example.test' or r.do_not_readmit_set_at is null then
    raise exception 'FAIL T5: %', r;
  end if;
  raise notice 'ok T5: set_resident_do_not_readmit → flag, reason, set_by=email, set_at';
end $$;

-- Direct client write (Edit Resident path): reason required, who/when stamped by the DB.
do $$ begin
  begin update public.resident set do_not_readmit = true where id = 'c0000000-0000-0000-0000-000000000002';
        raise exception 'FAIL: direct flag without reason accepted';
  exception when sqlstate '22023' then raise notice 'ok: direct flag without a reason refused'; end;
end $$;
update public.resident set do_not_readmit = true, do_not_readmit_reason = 'Family threats',
       do_not_readmit_set_by = 'spoofed', do_not_readmit_set_at = '2000-01-01'
 where id = 'c0000000-0000-0000-0000-000000000002';
do $$ declare r record; begin
  select do_not_readmit_set_by, do_not_readmit_set_at into r from public.resident where id = 'c0000000-0000-0000-0000-000000000002';
  if r.do_not_readmit_set_by <> 'rsc@example.test' or r.do_not_readmit_set_at < now() - interval '1 minute' then
    raise exception 'FAIL: stamp not forced: %', r;
  end if;
  raise notice 'ok: a direct flag write gets set_by/set_at from the database, not the client';
end $$;

do $$ begin
  begin update public.resident set do_not_readmit = false where id = 'c0000000-0000-0000-0000-000000000001';
        raise exception 'FAIL: non-exec direct clear accepted';
  exception when sqlstate '42501' then raise notice 'ok T6: non-exec direct clear refused'; end;
  begin perform public.clear_resident_do_not_readmit('c0000000-0000-0000-0000-000000000001', 'Reviewed');
        raise exception 'FAIL: non-exec clear RPC accepted';
  exception when sqlstate '42501' then raise notice 'ok T6: non-exec Remove flag refused'; end;
end $$;

-- Executive Director.
reset role;
select set_config('request.jwt.claim.sub', 'a0000000-0000-0000-0000-000000000002', false),
       set_config('request.jwt.claims', '{"email":"ed@example.test"}', false);
set role authenticated;
do $$ begin
  begin update public.resident set do_not_readmit = false where id = 'c0000000-0000-0000-0000-000000000001';
        raise exception 'FAIL: exec direct clear accepted (must go through Remove flag)';
  exception when sqlstate '42501' then raise notice 'ok: even an exec cannot clear by a direct write'; end;
  begin perform public.clear_resident_do_not_readmit('c0000000-0000-0000-0000-000000000001', ' ');
        raise exception 'FAIL: clear without reason accepted';
  exception when sqlstate '22023' then raise notice 'ok: Remove flag without a reason refused'; end;
end $$;
select public.clear_resident_do_not_readmit('c0000000-0000-0000-0000-000000000001', 'Board reviewed, cleared');
do $$ declare r record; n int; begin
  select do_not_readmit, do_not_readmit_reason, do_not_readmit_set_by, do_not_readmit_set_at into r
    from public.resident where id = 'c0000000-0000-0000-0000-000000000001';
  if r.do_not_readmit or r.do_not_readmit_reason is not null or r.do_not_readmit_set_by is not null or r.do_not_readmit_set_at is not null then
    raise exception 'FAIL T6: not cleared: %', r;
  end if;
  select count(*) into n from public.resident_note
   where resident_id = 'c0000000-0000-0000-0000-000000000001' and note_type = 'administrative'
     and body like 'Do Not Readmit flag removed by Ed Director on % PT. Reason: Board reviewed, cleared. Flag had been set by rsc@example.test on % with reason: Assaulted staff 10/04.'
     and author_user_id = 'a0000000-0000-0000-0000-000000000002';
  if n <> 1 then raise exception 'FAIL T6: removal note missing'; end if;
  raise notice 'ok T6: Executive Director Remove flag clears all four fields and writes the Administrative note';
end $$;
reset role;
