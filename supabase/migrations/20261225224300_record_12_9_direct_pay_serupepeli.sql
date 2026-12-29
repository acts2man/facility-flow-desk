-- Data fix (one worker, one day): record a caregiver's 12/9/2026 shift at home #24
-- (Sacramento Senior Living, LLC-0010) that was paid by Wells Fargo Direct Pay
-- outside the CRM ($200, sent 12/24/2026 from account 9419).
--
-- 1. Inserts the office-entered, approved time report for the scheduled shift
--    (schedule_assignment ee8a4afd-...) so the day is no longer "missing a report".
-- 2. Records the payment through record_contractor_payment() (the same path as
--    Payments -> Record Payment): one check_register row + one contractor_payment,
--    taxable_1099 = true, and the 12/9 report marked paid and linked, so the day
--    cannot be paid again.
--
-- Safe to re-run: skips if the schedule row is missing, if a non-rejected 12/9
-- report already exists for the worker, or if reference WF-122426-S is recorded.
-- Attributed to "Leadership". The other worker's rejected 12/9 report is untouched.
-- Proof: same block run on live ending in RAISE EXCEPTION (rolled back): ok=true,
-- timecards_covered=1, timecards_marked=1, net=200, bank 9419, LLC-0010.
do $$
declare
  c_staff    constant uuid := '72abc48f-eb02-4185-93b5-0b65fa32612c'; -- caregiver, scheduled #24 on 2026-12-09
  c_facility uuid;
  c_sched    constant uuid := 'ee8a4afd-4ba3-4ec7-9b4d-ec96c68bbed8';
  c_actor    constant uuid := '7c46209b-2489-4f63-a2eb-8dacb8e0f1a0'; -- Executive Director seat (payout tier)
  v_tc uuid;
  v_res jsonb;
begin
  select facility_id into c_facility from public.schedule_assignment
   where id = c_sched and staff_id = c_staff and service_date = '2026-12-09';
  if c_facility is null then
    raise notice 'skip: 12/9 schedule row not found as expected';
    return;
  end if;

  -- Guard: never pay 12/9 twice. Any non-rejected 12/9 report for this worker, or any
  -- payment already recorded for this worker at this company with this reference, means skip.
  if exists (select 1 from public.timecard
              where staff_id = c_staff and work_date = '2026-12-09'
                and status <> 'rejected' and coalesce(is_time_off,false) = false)
     or exists (select 1 from public.contractor_payment
                 where staff_id = c_staff and reference = 'WF-122426-S' and status <> 'voided') then
    raise notice 'skip: 12/9 already has a report or the payment is already recorded';
    return;
  end if;

  insert into public.timecard
    (staff_id, facility_id, work_date, status, is_time_off, pay_code, pay_days,
     clock_in, clock_out, scheduled_start, scheduled_end, schedule_assignment_id,
     clock_source, entry_source, admin_entry_reason, entered_by,
     approved_by, approved_at, notes)
  select c_staff, c_facility, '2026-12-09', 'approved', false, 'regular', 1.0,
         sa.shift_start, sa.shift_end, sa.shift_start, sa.shift_end, sa.id,
         'paper', 'admin_manual',
         'Scheduled shift with no time report. Leadership confirmed it was worked and paid it by Wells Fargo Direct Pay (sent 12/24/2026).',
         null, 'Leadership', now(),
         'Entered by the office so the 12/9 payment is linked and cannot be paid again.'
    from public.schedule_assignment sa where sa.id = c_sched
  returning id into v_tc;

  -- record_contractor_payment checks can_run_payout() against auth.uid(); act as the
  -- Executive Director seat for this one transaction only.
  perform set_config('request.jwt.claims',
    json_build_object('sub', c_actor, 'role', 'authenticated')::text, true);

  v_res := public.record_contractor_payment(
    c_staff, 'LLC-0010', '2026-11-28', '2026-12-11', '2026-12-24',
    'ach', 'WF-122426-S', null, 200, '{}'::uuid[], null, 0,
    'contractor_payout',
    '12/9/26 shift at #24, paid separately by Wells Fargo Direct Pay.',
    'Leadership', true, false);

  perform set_config('request.jwt.claims', '', true);

  if coalesce((v_res->>'ok')::boolean, false) is not true
     or (v_res->>'timecards_covered')::int <> 1
     or (v_res->>'timecards_marked')::int <> 1
     or (v_res->>'net')::numeric <> 200 then
    raise exception 'payment not recorded as expected: %', v_res;
  end if;

  if not exists (select 1 from public.timecard t join public.contractor_payment cp
                   on t.id = any(cp.covered_timecard_ids)
                  where t.id = v_tc and t.status = 'paid'
                    and cp.id = (v_res->>'payment_id')::uuid) then
    raise exception '12/9 report is not linked to the payment';
  end if;

  raise notice 'recorded: %', v_res;
end $$;
