-- Fix: the home Maintenance tab listed ANY task assigned to a Maintenance group member (e.g. a billing follow-up assigned to one of them).
-- Now only a repair plan's purchase task counts as an 'other maintenance task', and messages are limited to repairs and those purchase tasks.
-- Maintenance tab: every maintenance-side task at a home (walkthrough repairs stay in home_repairs_read), and a message box on any of them.
-- "Maintenance-side task" = a task at this home that is assigned to a Maintenance member, or is the "Buy new" task a repair plan opened.
-- Both functions are gated by maintenance_review_scope_ok(home): leadership and Maintenance members every home, an overseer her own.

create or replace function public.home_maintenance_tasks(p_facility_id uuid, p_status text default 'all')
returns jsonb
language plpgsql stable security definer
set search_path = public, pg_temp
as $fn$
begin
  if auth.uid() is null or not public.maintenance_review_scope_ok(p_facility_id) then
    raise exception 'You do not have access to this.' using errcode = '42501';
  end if;
  if p_status not in ('open', 'closed', 'all') then
    return jsonb_build_object('ok', false, 'error', 'Use open, closed or all.');
  end if;
  return jsonb_build_object('ok', true, 'tasks', coalesce((
    select jsonb_agg(jsonb_build_object(
      'task_id', t.id, 'title', t.title, 'description', t.description, 'status', t.status, 'due_date', t.due_date,
      'created_at', t.created_at,
      'assigned_name', btrim(coalesce(au.first_name, '') || ' ' || coalesce(au.last_name, '')),
      'is_buy_task', exists (select 1 from public.overseer_repair_state s where s.purchase_task_id = t.id),
      'last_message', lc.body, 'last_message_at', lc.created_at, 'last_message_by', lc.author_name)
      order by t.due_date nulls last, t.created_at desc)
    from public.task t
    left join public.user_profile au on au.id = t.assigned_to
    left join lateral (
      select c.body, c.created_at, btrim(coalesce(cu.first_name, '') || ' ' || coalesce(cu.last_name, '')) as author_name
        from public.task_comment c left join public.user_profile cu on cu.id = c.author_id
       where c.task_id = t.id order by c.created_at desc limit 1) lc on true
    where t.facility_id = p_facility_id
      and t.status is distinct from 'cancelled'
      and t.task_type is distinct from 'walkthrough_item'
      and not exists (select 1 from public.overseer_repair_state s where s.task_id = t.id)
      and (exists (select 1 from public.overseer_repair_state s where s.purchase_task_id = t.id))
      and (p_status = 'all'
           or (p_status = 'open' and t.status in ('pending', 'rework', 'submitted'))
           or (p_status = 'closed' and t.status in ('approved', 'cancelled')))), '[]'::jsonb));
end
$fn$;

-- Post a message on a walkthrough repair or its purchase task at a home the caller may see.
create or replace function public.home_task_post_message(p_task_id uuid, p_body text)
returns jsonb
language plpgsql security definer
set search_path = public, pg_temp
as $fn$
declare v_home uuid; v_ok boolean;
begin
  if auth.uid() is null then raise exception 'You do not have access to this.' using errcode = '42501'; end if;
  if p_body is null or btrim(p_body) = '' or char_length(p_body) > 2000 then
    return jsonb_build_object('ok', false, 'error', 'Type a message (up to 2000 characters).');
  end if;
  select t.facility_id,
         (exists (select 1 from public.overseer_repair_state s where s.task_id = t.id or s.purchase_task_id = t.id)
          )
    into v_home, v_ok
    from public.task t where t.id = p_task_id;
  if v_home is null or not coalesce(v_ok, false) or not public.maintenance_review_scope_ok(v_home) then
    raise exception 'You do not have access to this.' using errcode = '42501';
  end if;
  insert into public.task_comment (task_id, author_id, body) values (p_task_id, auth.uid(), btrim(p_body));
  update public.task set last_activity_at = now() where id = p_task_id;
  return jsonb_build_object('ok', true);
end
$fn$;

revoke all on function public.home_maintenance_tasks(uuid, text) from public, anon;
revoke all on function public.home_task_post_message(uuid, text) from public, anon;
grant execute on function public.home_maintenance_tasks(uuid, text) to authenticated, service_role;
grant execute on function public.home_task_post_message(uuid, text) to authenticated, service_role;
