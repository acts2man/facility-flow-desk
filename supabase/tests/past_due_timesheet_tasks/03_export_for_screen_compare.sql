-- Export for src/lib/__tests__/pastDueScreenRule.test.js: the rows the SCREEN would load, and what the DATABASE rule produced.
-- Read-only. Only shifts at the overseers' homes, and only the timecards of the staff who have such a shift (keeps the document small enough to read from a live run). Ids and dates only: no caregiver names, no pay, no phone. Prints ONE json document.
-- Works on the throwaway fixture (the wrapper script runs it) and, unchanged, on a read-only copy of live data.
create or replace function pg_temp.export_for_screen_compare() returns jsonb language plpgsql as $$
declare
  v_today date := (now() at time zone 'America/Los_Angeles')::date;
  v_periods jsonb; v_lo date; v_hi date; v_over jsonb := '[]'::jsonb; r record; v_homes uuid[]; v_ids jsonb; v_all uuid[] := '{}';
begin
  select coalesce(jsonb_agg(jsonb_build_object('id', pp.id, 'start', pp.period_start, 'end', pp.period_end, 'status', pp.status)
                            order by pp.period_start), '[]'),
         min(pp.period_start), max(pp.period_end)
    into v_periods, v_lo, v_hi
    from public.pay_period pp
   where (pp.status = 'open' and pp.period_start <= v_today) or (v_today between pp.period_start and pp.period_end);

  for r in
    select up.id, lower(up.email) as email
      from public.user_profile up
     where coalesce(up.is_active, false) and not coalesce(up.exclude_from_task_assignment, false)
       and exists (select 1 from public.functional_assignment fa
                    where lower(fa.user_email) = lower(up.email) and public.normalize_role(fa.assigned_role) = 'home_overseer')
     order by 2
  loop
    perform set_config('request.jwt.claims', json_build_object('sub', r.id)::text, true);
    v_homes := array(select public.overseer__my_homes());
    v_all := v_all || v_homes;
    perform set_config('request.jwt.claims', '', true);
    select coalesce(jsonb_agg(g.schedule_assignment_id order by g.schedule_assignment_id), '[]')
      into v_ids
      from public.generate_past_due_timesheet_tasks(true) g
     where g.assignee_email = r.email and g.schedule_assignment_id is not null;
    v_over := v_over || jsonb_build_object('email', r.email, 'homes', to_jsonb(v_homes), 'db_ids', v_ids);
  end loop;

  return jsonb_build_object(
    'now_ms', (extract(epoch from now()) * 1000)::bigint,
    'periods', v_periods,
    'overseers', v_over,
    'shifts', (select coalesce(jsonb_agg(jsonb_build_object('id', sa.id, 'staff_id', sa.staff_id, 'facility_id', sa.facility_id,
                      'service_date', sa.service_date, 'shift_start', sa.shift_start, 'shift_end', sa.shift_end, 'status', sa.status)), '[]')
                 from public.schedule_assignment sa where sa.service_date between v_lo and v_hi and sa.facility_id = any(v_all)),
    'timecards', (select coalesce(jsonb_agg(jsonb_build_object('id', tc.id, 'staff_id', tc.staff_id, 'facility_id', tc.facility_id,
                      'work_date', tc.work_date, 'schedule_assignment_id', tc.schedule_assignment_id)), '[]')
                 from public.timecard tc where tc.work_date between v_lo and v_hi
                    and tc.staff_id in (select sa.staff_id from public.schedule_assignment sa
                                         where sa.service_date between v_lo and v_hi and sa.facility_id = any(v_all) and sa.staff_id is not null)));
end $$;
select pg_temp.export_for_screen_compare()::text;
