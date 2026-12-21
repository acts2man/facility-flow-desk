-- Data fix (leadership decision 2026-12-21): a stationed administrator at home #28
-- worked Fri 2026-12-05, but that shift was removed from the board on 2026-12-02
-- (with 12/3 and 12/4, which were later re-added) and never put back, so no link,
-- no report and no pay. Re-create the shift and an approved office-entered report
-- so the day appears on Payout Preview. Guarded: no-op if a shift or a timecard
-- already exists for that person on that date.
do $$
declare
  v_staff uuid := '76e613f3-9944-4ee3-976c-a42b4241c60c';
  v_fac   uuid := 'e4a9d097-b679-43d1-acb4-37be5e262d34';
  v_sa    uuid;
begin
  if exists (select 1 from public.schedule_assignment where staff_id = v_staff and service_date = '2026-12-05')
     or exists (select 1 from public.timecard where staff_id = v_staff and work_date = '2026-12-05') then
    raise notice 'Dec 5 shift or report already exists; nothing done';
    return;
  end if;
  if not exists (select 1 from public.staff where id = v_staff and status = 'active')
     or not exists (select 1 from public.facility where id = v_fac) then
    raise notice 'staff or home not found; nothing done';
    return;
  end if;

  insert into public.schedule_assignment
    (staff_id, facility_id, service_date, shift_start, shift_end, slot, status, source, source_name, match_confidence,
     break_1_start, break_1_end, break_2_start, break_2_end, break_3_start, break_3_end)
  select v_staff, v_fac, '2026-12-05', '2026-12-05 07:00:00-08', '2026-12-06 06:59:00-08', 3, 'scheduled', 'manual',
         trim(s.first_name || ' ' || s.last_name), 'exact',
         '09:30', '10:30', '14:00', '15:00', '18:00', '19:00'
    from public.staff s where s.id = v_staff
  returning id into v_sa;

  insert into public.timecard
    (staff_id, facility_id, work_date, schedule_assignment_id, clock_in, clock_out, scheduled_start, scheduled_end,
     break1_out, break1_in, break2_out, break2_in, break3_out, break3_in,
     pay_code, pay_days, status, approved_at, entry_source, clock_source, admin_entry_reason, notes)
  values
    (v_staff, v_fac, '2026-12-05', v_sa, '2026-12-05 07:00:00-08', '2026-12-06 06:59:00-08',
     '2026-12-05 07:00:00-08', '2026-12-06 06:59:00-08',
     '09:30', '10:30', '14:00', '15:00', '18:00', '19:00',
     'regular', 1, 'approved', now(), 'admin_manual', 'manual',
     'Entered by System at Leadership''s direction: worked 12/5; shift was removed from the board on 12/2 and never restored.',
     'Leadership confirmed this day is paid.');

  raise notice 'Dec 5 shift % and approved report created', v_sa;
end $$;
