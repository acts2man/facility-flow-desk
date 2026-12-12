-- Rollback for 20261212190200_overseer_today_carry_over.
-- Kept OUTSIDE supabase/migrations on purpose: it is never applied by a deploy.
-- Puts public.overseer_today(uuid) back to the definition read from live on 2026-12-12 (md5(prosrc) c62fd833e93dc6eeadcd98a21245cdc1).
-- CREATE OR REPLACE keeps the owner and the grants (authenticated, service_role, postgres; no anon).
create or replace function public.overseer_today(p_facility_id uuid default null) returns jsonb
language plpgsql stable security definer set search_path to 'public'
as $function$
declare v_over boolean := public.overseer__is_overseer(); v_lead boolean := public.overseer__is_leadership(); v_today date := public.overseer__today();
        v_ws date := public.overseer__week_start(public.overseer__today()); v_open boolean := public.overseer__portal_open();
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
      select jsonb_agg(jsonb_build_object('facility_id', f.id, 'home_number', f.home_number, 'name', regexp_replace(f.name, '^#\d+\s*', ''),
        'walkthrough', coalesce((select jsonb_build_object('id', w.id, 'status', w.status, 'week_start', w.week_start)
            from public.walkthrough w where w.facility_id = f.id and w.week_start = v_ws and w.status <> 'cancelled'
              and (v_lead or w.overseer_id = auth.uid()) order by w.created_at desc limit 1),
          jsonb_build_object('id', null, 'status', 'none', 'week_start', v_ws)),
        'open_tasks', (select count(*) from public.task t where t.task_type = 'walkthrough_item' and t.facility_id = f.id
            and t.status in ('pending', 'rework', 'submitted') and (v_lead or t.assigned_to = auth.uid())),
        'overdue_tasks', (select count(*) from public.task t where t.task_type = 'walkthrough_item' and t.facility_id = f.id
            and t.status in ('pending', 'rework') and t.due_date < v_today and (v_lead or t.assigned_to = auth.uid())))
        order by f.home_number::int)
      from public.facility f
      where f.facility_type = 'main' and f.status = 'active' and f.home_number ~ '^\d+$'
        and (p_facility_id is null or f.id = p_facility_id)
        and (v_lead or f.id in (select public.overseer__my_homes()))), '[]'::jsonb),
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
