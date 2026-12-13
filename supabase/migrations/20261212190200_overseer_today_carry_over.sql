-- Overseer Today list: a home whose walkthrough was due on the PREVIOUS work day and is still not submitted is flagged
-- carried_over, and goes to the top of the list. ONE day only. Rollback: supabase/rollbacks/20261212190200_rollback_overseer_today_carry_over.sql.
--
-- WHAT WAS ALREADY TRUE (read from live 2026-12-12): overseer_today() has no weekday logic. A home with no submitted walkthrough this
-- week stays listed all week with status 'none' or 'draft', in home-number order. Nothing in it moves an unfinished home up, and when
-- Monday rolls over, last week's unfinished draft drops out of the list (the lookup is "walkthrough with week_start = this Monday").
--
-- WHAT THIS ADDS (additive keys on each home, and the order of the list; every other key and the 'tasks' list are unchanged):
--   carried_over  true when ALL of these hold:
--                   * the home has no SUBMITTED walkthrough this week (none or draft; a cancelled one does not count, as before),
--                   * the walkthrough's due day this week is today's PREVIOUS work day. The due day is overseer__duty_due('walkthrough', Monday),
--                     the same function the duty engine uses (rule rhythm.walkthrough: weekday 1, holiday shift 'next'); no second copy of
--                     the date rule. The previous work day is prev_work_day_on_or_before(today - 1), so weekends and holidays are skipped.
--                   * today is after the due day.
--                 So a Monday miss is carried on Tuesday and ONLY on Tuesday (Wednesday's previous work day is Tuesday, not the due day).
--                 If Monday is a holiday the due day moves to Tuesday and the carry is on Wednesday.
--   carried_from  the due day (a date) when carried_over is true, else null.
--   order         carried homes first, then by home number (the old order).
-- A walkthrough 'draft' is "started" and keeps status 'draft'; the screen words it "Finish it". No table, trigger, cron job or other function changes.
-- Same grants as before (CREATE OR REPLACE keeps them: authenticated, service_role, postgres; no anon).

create or replace function public.overseer_today(p_facility_id uuid default null) returns jsonb
language plpgsql stable security definer set search_path to 'public'
as $function$
declare v_over boolean := public.overseer__is_overseer(); v_lead boolean := public.overseer__is_leadership(); v_today date := public.overseer__today();
        v_ws date := public.overseer__week_start(public.overseer__today()); v_open boolean := public.overseer__portal_open();
        v_due date := public.overseer__duty_due('walkthrough', public.overseer__week_start(public.overseer__today()));
        v_prev date := public.prev_work_day_on_or_before(public.overseer__today() - 1);
begin
  if not (v_over or v_lead) then raise exception 'You do not have access to this.' using errcode = '42501'; end if;
  if p_facility_id is not null and not (v_lead or public.overseer__home_ok(p_facility_id)) then
    raise exception 'This home is not assigned to you.' using errcode = '42501';
  end if;
  if v_over and not v_open then
    return jsonb_build_object('ok', true, 'today', v_today, 'portal_open', false, 'homes', '[]'::jsonb,
      'tasks', coalesce((select jsonb_agg(jsonb_build_object('title', i.label, 'category', i.category, 'urgent', a.urgent, 'is_practice', true, 'status', 'practice'))
         from public.walkthrough w join public.walkthrough_answer a on a.walkthrough_id = w.id join public.walkthrough_item i on i.id = a.item_id
         where w.overseer_id = auth.uid() and w.is_practice and w.status = 'submitted' and a.status in ('needs_attention', 'not_met')), '[]'::jsonb));
  end if;
  return jsonb_build_object('ok', true, 'today', v_today, 'portal_open', v_open,
    'homes', coalesce((
      select jsonb_agg(x.j order by x.carried desc, x.hn)
      from (
        select f.home_number::int as hn,
               (coalesce(w0.status, 'none') <> 'submitted' and v_due is not null and v_today > v_due and v_prev = v_due) as carried,
               jsonb_build_object('facility_id', f.id, 'home_number', f.home_number, 'name', regexp_replace(f.name, '^#\d+\s*', ''),
                 'walkthrough', coalesce(case when w0.id is not null then jsonb_build_object('id', w0.id, 'status', w0.status, 'week_start', w0.week_start) end,
                   jsonb_build_object('id', null, 'status', 'none', 'week_start', v_ws)),
                 'carried_over', (coalesce(w0.status, 'none') <> 'submitted' and v_due is not null and v_today > v_due and v_prev = v_due),
                 'carried_from', case when (coalesce(w0.status, 'none') <> 'submitted' and v_due is not null and v_today > v_due and v_prev = v_due) then v_due end,
                 'open_tasks', (select count(*) from public.task t where t.task_type = 'walkthrough_item' and t.facility_id = f.id
                     and t.status in ('pending', 'rework', 'submitted') and (v_lead or t.assigned_to = auth.uid())),
                 'overdue_tasks', (select count(*) from public.task t where t.task_type = 'walkthrough_item' and t.facility_id = f.id
                     and t.status in ('pending', 'rework') and t.due_date < v_today and (v_lead or t.assigned_to = auth.uid()))) as j
          from public.facility f
          left join lateral (select w.id, w.status, w.week_start from public.walkthrough w
                              where w.facility_id = f.id and w.week_start = v_ws and w.status <> 'cancelled'
                                and (v_lead or w.overseer_id = auth.uid()) order by w.created_at desc limit 1) w0 on true
         where f.facility_type = 'main' and f.status = 'active' and f.home_number ~ '^\d+$'
           and (p_facility_id is null or f.id = p_facility_id)
           and (v_lead or f.id in (select public.overseer__my_homes()))) x), '[]'::jsonb),
    'tasks', coalesce((
      select jsonb_agg(jsonb_build_object('id', t.id, 'title', t.title, 'category', i.category, 'due_date', t.due_date,
        'urgent', coalesce(a.urgent, false), 'status', t.status, 'facility_id', t.facility_id, 'home_number', f.home_number, 'is_practice', false)
        order by t.due_date, t.created_at)
      from public.task t
      join public.walkthrough_answer a on a.task_id = t.id
      join public.walkthrough_item i on i.id = a.item_id
      join public.facility f on f.id = t.facility_id
      where t.task_type = 'walkthrough_item' and t.status in ('pending', 'rework', 'submitted')
        and (p_facility_id is null or t.facility_id = p_facility_id)
        and (v_lead or t.assigned_to = auth.uid())), '[]'::jsonb));
end $function$;

-- Same grants live has today (read 2026-12-12: postgres, authenticated, service_role). Stated here so the definer-grants guard can see it.
revoke all on function public.overseer_today(uuid) from public, anon;
grant execute on function public.overseer_today(uuid) to authenticated, service_role;
