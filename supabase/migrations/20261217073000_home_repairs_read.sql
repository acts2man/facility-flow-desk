-- Care-home Maintenance tab: a read-only list of one home's repairs (walkthrough repairs and their state) for the people who
-- may see that home's repairs: leadership, Maintenance members, and the Administrator Overseer for her own homes.
-- Reuses maintenance_review_scope_ok() so nobody gains access that function does not already grant. Reads only; writes nothing.
-- Who can read: the three groups above, signed in only (anon refused). Who can write: nobody, this function changes no row.
create or replace function public.home_repairs_read(p_facility_id uuid, p_status text default 'open')
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $fn$
begin
  if auth.uid() is null or not public.maintenance_review_scope_ok(p_facility_id) then
    raise exception 'You do not have access to this.' using errcode = '42501';
  end if;
  if p_status not in ('open', 'closed', 'all') then
    return jsonb_build_object('ok', false, 'error', 'Use open, closed or all.');
  end if;
  return jsonb_build_object('ok', true, 'repairs', coalesce((
    select jsonb_agg(jsonb_build_object(
      'task_id', t.id, 'item_label', i.label, 'note', a.note, 'due_date', t.due_date, 'urgent', a.urgent,
      'status', t.status, 'created_at', t.created_at,
      'assigned_name', btrim(coalesce(au.first_name, '') || ' ' || coalesce(au.last_name, '')),
      'on_it_at', s.on_it_at,
      'on_it_by_name', btrim(coalesce(ou.first_name, '') || ' ' || coalesce(ou.last_name, '')),
      'photo_count', cardinality(a.photo_paths) + case when s.closed_photo_path is null then 0 else 1 end,
      'last_message', lc.body, 'last_message_at', lc.created_at, 'last_message_by', lc.author_name)
      order by a.urgent desc, t.due_date, t.created_at)
    from public.overseer_repair_state s
    join public.task t on t.id = s.task_id
    join public.walkthrough_answer a on a.id = s.answer_id
    join public.walkthrough_item i on i.id = a.item_id
    left join public.user_profile au on au.id = t.assigned_to
    left join public.user_profile ou on ou.id = s.on_it_by
    left join lateral (
      select c.body, c.created_at, btrim(coalesce(cu.first_name, '') || ' ' || coalesce(cu.last_name, '')) as author_name
        from public.task_comment c left join public.user_profile cu on cu.id = c.author_id
       where c.task_id = t.id order by c.created_at desc limit 1) lc on true
    where t.facility_id = p_facility_id
      and (p_status = 'all'
           or (p_status = 'open' and t.status in ('pending', 'rework', 'submitted'))
           or (p_status = 'closed' and t.status in ('approved', 'cancelled')))), '[]'::jsonb));
end
$fn$;

revoke all on function public.home_repairs_read(uuid, text) from public, anon;
grant execute on function public.home_repairs_read(uuid, text) to authenticated, service_role;
