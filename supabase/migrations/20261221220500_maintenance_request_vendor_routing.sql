-- Vendor routing for hand-made Maintenance requests (owner request 2026-12-21).
-- Migration 20261221201500 gave walkthrough repairs (overseer_repair_state) a "Who's fixing this?" choice and vendor work orders.
-- A Maintenance request someone types on the Tasks page (task_type 'maintenance_request') has no walkthrough answer, so it was
-- left out. This adds the same choice and work orders for those requests:
--   * maintenance_request_route: one row per routed request (who fixes it, the vendor, when it was sent). RLS on, no client privilege.
--   * maintenance_set_fixed_by now also accepts an open Maintenance request (same signature, same people).
--   * maintenance_request_route_get: the current choice for one request (Tasks page).
--   * The repair list, vendor queue, vendor jobs, work order record, work order list and bill now read both kinds.
--     A request's photos are its own picture attachments; a request with no home shows as "No home picked".
-- overseer_repair_state and every walkthrough repair function not listed here are unchanged. Nothing here pays a vendor, sends an
-- email or touches a money table. The request task's status, assignee and due date are not changed.

create table if not exists public.maintenance_request_route (
  task_id uuid primary key references public.task(id) on delete cascade,
  fixed_by text check (fixed_by in ('self', 'vendor')),
  maint_vendor_id uuid references public.maintenance_vendor(id) on delete restrict,
  vendor_other_name text check (vendor_other_name is null or length(vendor_other_name) <= 80),
  fixed_by_set_at timestamptz,
  fixed_by_set_by uuid,
  vendor_sent_at timestamptz,
  work_order_id uuid references public.maintenance_work_order(id) on delete set null,
  created_at timestamptz not null default now()
);
alter table public.maintenance_request_route enable row level security;
revoke all on public.maintenance_request_route from public, anon, authenticated;

-- Both kinds of routed job in one list. Internal: called only from the SECURITY DEFINER functions below.
create or replace function public.maintenance__routes()
returns table (task_id uuid, kind text, fixed_by text, maint_vendor_id uuid, vendor_other_name text,
               vendor_sent_at timestamptz, work_order_id uuid)
language sql stable set search_path = public, pg_temp as $$
  select s.task_id, 'repair'::text, s.fixed_by, s.maint_vendor_id, s.vendor_other_name, s.vendor_sent_at, s.work_order_id
    from public.overseer_repair_state s
  union all
  select r.task_id, 'request'::text, r.fixed_by, r.maint_vendor_id, r.vendor_other_name, r.vendor_sent_at, r.work_order_id
    from public.maintenance_request_route r
$$;
revoke all on function public.maintenance__routes() from public, anon, authenticated;

-- The picture attachments of a task (jpg, png, webp), as stored links. The caller signs them; storage decides who may open each.
create or replace function public.maintenance__task_image_urls(p_attachments jsonb) returns jsonb
language sql immutable set search_path = public, pg_temp as $$
  select coalesce(jsonb_agg(x->>'url'), '[]'::jsonb)
    from jsonb_array_elements(case when jsonb_typeof(p_attachments) = 'array' then p_attachments else '[]'::jsonb end) x
   where jsonb_typeof(x) = 'object' and coalesce(x->>'url', '') ~* '\.(jpe?g|png|webp)(\?.*)?$'
$$;
revoke all on function public.maintenance__task_image_urls(jsonb) from public, anon, authenticated;

-- Who fixes this repair or request: 'self', 'vendor' (a listed vendor or a typed Other name), or null to clear.
-- Picking a different vendor clears "sent"; picking the same vendor again keeps it. Walkthrough repairs behave exactly as before.
create or replace function public.maintenance_set_fixed_by(p_task_id uuid, p_fixed_by text, p_vendor_id uuid default null, p_other_name text default null)
returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $fn$
declare
  t public.task; v public.maintenance_vendor; v_kind text;
  v_other text := nullif(regexp_replace(btrim(coalesce(p_other_name, '')), '\s+', ' ', 'g'), '');
  c_fixed text; c_vendor uuid; c_other text; c_sent timestamptz; c_wo uuid;
  n_fixed text; n_vendor uuid; n_other text; n_sent timestamptz; n_wo uuid;
  v_same boolean; v_detail text; v_thing text;
begin
  if not coalesce(public.maintenance__can_route(), false) then raise exception 'You do not have access to this.' using errcode = '42501'; end if;
  if p_fixed_by is not null and p_fixed_by not in ('self', 'vendor') then
    return jsonb_build_object('ok', false, 'error', 'Choose I''ll handle it or a vendor.');
  end if;

  if exists (select 1 from public.overseer_repair_state where task_id = p_task_id) then
    v_kind := 'repair'; v_thing := 'repair';
    select s.fixed_by, s.maint_vendor_id, s.vendor_other_name, s.vendor_sent_at, s.work_order_id
      into c_fixed, c_vendor, c_other, c_sent, c_wo
      from public.overseer_repair_state s where s.task_id = p_task_id for update;
    select * into t from public.task where id = p_task_id;
  else
    select * into t from public.task where id = p_task_id;
    if not found or t.task_type is distinct from 'maintenance_request' then
      return jsonb_build_object('ok', false, 'error', 'That repair was not found.');
    end if;
    v_kind := 'request'; v_thing := 'request';
  end if;
  if not coalesce(public.maintenance_review_scope_ok(t.facility_id), false) then raise exception 'You do not have access to this.' using errcode = '42501'; end if;
  if t.status not in ('pending', 'rework', 'submitted') then
    return jsonb_build_object('ok', false, 'error', 'That ' || v_thing || ' is already closed.');
  end if;
  if v_kind = 'request' then
    insert into public.maintenance_request_route (task_id) values (p_task_id) on conflict (task_id) do nothing;
    select r.fixed_by, r.maint_vendor_id, r.vendor_other_name, r.vendor_sent_at, r.work_order_id
      into c_fixed, c_vendor, c_other, c_sent, c_wo
      from public.maintenance_request_route r where r.task_id = p_task_id for update;
  end if;

  if p_fixed_by = 'vendor' then
    if p_vendor_id is not null then
      select * into v from public.maintenance_vendor where id = p_vendor_id;
      if not found or not v.is_active then return jsonb_build_object('ok', false, 'error', 'Pick a vendor from the list.'); end if;
      v_other := null;
    elsif v_other is null then
      return jsonb_build_object('ok', false, 'error', 'Pick a vendor, or choose Other and type the name.');
    elsif length(v_other) > 80 then
      return jsonb_build_object('ok', false, 'error', 'Keep the vendor name to 80 characters.');
    end if;
    v_same := c_fixed = 'vendor' and c_vendor is not distinct from p_vendor_id
              and public.maintenance__vendor_key(c_other) is not distinct from public.maintenance__vendor_key(v_other);
    n_fixed := 'vendor'; n_vendor := p_vendor_id; n_other := v_other;
    n_sent := case when v_same then c_sent end; n_wo := case when v_same then c_wo end;
    v_detail := 'Fixed by vendor: ' || coalesce(v.name, v_other);
  else
    n_fixed := p_fixed_by; n_vendor := null; n_other := null; n_sent := null; n_wo := null;
    v_detail := case when p_fixed_by = 'self' then 'Fixed by: Maintenance (in house)' else 'Who fixes it: cleared' end;
  end if;

  if v_kind = 'repair' then
    update public.overseer_repair_state
       set fixed_by = n_fixed, maint_vendor_id = n_vendor, vendor_other_name = n_other,
           fixed_by_set_at = case when n_fixed is null then null else now() end,
           fixed_by_set_by = case when n_fixed is null then null else public.effective_actor_uuid(auth.uid()) end,
           vendor_sent_at = n_sent, work_order_id = n_wo
     where task_id = p_task_id;
  else
    update public.maintenance_request_route
       set fixed_by = n_fixed, maint_vendor_id = n_vendor, vendor_other_name = n_other,
           fixed_by_set_at = case when n_fixed is null then null else now() end,
           fixed_by_set_by = case when n_fixed is null then null else public.effective_actor_uuid(auth.uid()) end,
           vendor_sent_at = n_sent, work_order_id = n_wo
     where task_id = p_task_id;
  end if;
  insert into public.task_event (task_id, event, actor_id, detail)
  values (p_task_id, 'repair_fixed_by', public.effective_actor_uuid(auth.uid()), v_detail);
  return jsonb_build_object('ok', true, 'fixed_by', n_fixed, 'maint_vendor_id', n_vendor, 'vendor_other_name', n_other);
end $fn$;
revoke all on function public.maintenance_set_fixed_by(uuid, text, uuid, text) from public, anon;
grant execute on function public.maintenance_set_fixed_by(uuid, text, uuid, text) to authenticated, service_role;

-- The current "who fixes it" for one Maintenance request (the Tasks page). Same people as the repair queue.
create or replace function public.maintenance_request_route_get(p_task_id uuid) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $fn$
declare t public.task; r public.maintenance_request_route; v public.maintenance_vendor;
begin
  if not coalesce(public.maintenance__can_route(), false) then raise exception 'You do not have access to this.' using errcode = '42501'; end if;
  select * into t from public.task where id = p_task_id;
  if not found or t.task_type is distinct from 'maintenance_request' then
    return jsonb_build_object('ok', false, 'error', 'That request was not found.');
  end if;
  if not coalesce(public.maintenance_review_scope_ok(t.facility_id), false) then raise exception 'You do not have access to this.' using errcode = '42501'; end if;
  select * into r from public.maintenance_request_route where task_id = p_task_id;
  if r.maint_vendor_id is not null then select * into v from public.maintenance_vendor where id = r.maint_vendor_id; end if;
  return jsonb_build_object('ok', true, 'task_id', t.id, 'kind', 'request', 'status', t.status, 'facility_id', t.facility_id,
    'fixed_by', r.fixed_by, 'maint_vendor_id', r.maint_vendor_id, 'vendor_other_name', r.vendor_other_name,
    'vendor_name', coalesce(v.name, r.vendor_other_name), 'vendor_payment_note', v.payment_note,
    'vendor_sent_at', r.vendor_sent_at, 'work_order_id', r.work_order_id);
end $fn$;
revoke all on function public.maintenance_request_route_get(uuid) from public, anon;
grant execute on function public.maintenance_request_route_get(uuid) to authenticated, service_role;

-- Every vendor (listed or Other) that has open jobs, repairs and requests together.
create or replace function public.maintenance_vendor_queue() returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $fn$
begin
  if not coalesce(public.maintenance__can_route(), false) then raise exception 'You do not have access to this.' using errcode = '42501'; end if;
  return jsonb_build_object('ok', true, 'vendors', coalesce((
    select jsonb_agg(row_to_json(q)::jsonb order by q.vendor_name)
    from (
      select s.maint_vendor_id as vendor_id,
             case when s.maint_vendor_id is null then min(s.vendor_other_name) end as other_name,
             coalesce(min(v.name), min(s.vendor_other_name)) as vendor_name,
             min(v.payment_note) as payment_note,
             count(*) as open_jobs,
             count(*) filter (where s.vendor_sent_at is null) as not_sent
        from public.maintenance__routes() s
        join public.task t on t.id = s.task_id
        left join public.maintenance_vendor v on v.id = s.maint_vendor_id
       where s.fixed_by = 'vendor' and t.status in ('pending', 'rework', 'submitted')
         and public.maintenance_review_scope_ok(t.facility_id)
       group by s.maint_vendor_id, case when s.maint_vendor_id is null then public.maintenance__vendor_key(s.vendor_other_name) end
    ) q), '[]'::jsonb));
end $fn$;
revoke all on function public.maintenance_vendor_queue() from public, anon;
grant execute on function public.maintenance_vendor_queue() to authenticated, service_role;

-- One vendor's open jobs for a work order. A request's label is its title, its note is its description, its photos are its picture
-- attachments (request_photo_urls); a request with no home has no home fields.
create or replace function public.maintenance_vendor_jobs(p_vendor_id uuid default null, p_other_name text default null) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $fn$
declare v_key text := public.maintenance__vendor_key(p_other_name); v public.maintenance_vendor;
begin
  if not coalesce(public.maintenance__can_route(), false) then raise exception 'You do not have access to this.' using errcode = '42501'; end if;
  if p_vendor_id is null and v_key is null then return jsonb_build_object('ok', false, 'error', 'Pick a vendor.'); end if;
  if p_vendor_id is not null then select * into v from public.maintenance_vendor where id = p_vendor_id; end if;
  return jsonb_build_object('ok', true,
    'vendor', jsonb_build_object('id', v.id, 'name', coalesce(v.name, btrim(p_other_name)), 'specialty', v.specialty,
                                 'payment_note', v.payment_note, 'contact_email', v.contact_email, 'contact_phone', v.contact_phone),
    'jobs', coalesce((
      select jsonb_agg(jsonb_build_object('task_id', t.id, 'kind', s.kind, 'facility_id', t.facility_id, 'home_number', f.home_number,
        'home_name', regexp_replace(f.name, '^#\d+\s*', ''), 'home_address', f.address, 'home_phone', f.phone,
        'item_label', coalesce(i.label, t.title), 'note', case when s.kind = 'repair' then a.note else t.description end,
        'urgent', case when s.kind = 'repair' then coalesce(a.urgent, false) else t.priority = 'urgent' end,
        'due_date', t.due_date, 'large_due', rs.large_due, 'plan', rs.plan, 'plan_note', rs.plan_note, 'vendor_sent_at', s.vendor_sent_at,
        'photo_paths', to_jsonb(coalesce(a.photo_paths, '{}'::text[])),
        'request_photo_urls', case when s.kind = 'request' then public.maintenance__task_image_urls(t.attachments) else '[]'::jsonb end)
        order by nullif(regexp_replace(coalesce(f.home_number, ''), '\D', '', 'g'), '')::int nulls last,
                 (case when s.kind = 'repair' then coalesce(a.urgent, false) else t.priority = 'urgent' end) desc, t.due_date)
      from public.maintenance__routes() s
      join public.task t on t.id = s.task_id
      left join public.overseer_repair_state rs on rs.task_id = s.task_id and s.kind = 'repair'
      left join public.walkthrough_answer a on a.id = rs.answer_id
      left join public.walkthrough_item i on i.id = a.item_id
      left join public.facility f on f.id = t.facility_id
     where s.fixed_by = 'vendor' and t.status in ('pending', 'rework', 'submitted')
       and public.maintenance_review_scope_ok(t.facility_id)
       and ((p_vendor_id is not null and s.maint_vendor_id = p_vendor_id)
            or (p_vendor_id is null and s.maint_vendor_id is null and public.maintenance__vendor_key(s.vendor_other_name) = v_key))), '[]'::jsonb));
end $fn$;
revoke all on function public.maintenance_vendor_jobs(uuid, text) from public, anon;
grant execute on function public.maintenance_vendor_jobs(uuid, text) to authenticated, service_role;

-- Record that a work order went to the vendor. Every task must be an open repair or request routed to THIS vendor and inside the
-- caller's scope, or nothing is written.
create or replace function public.maintenance_work_order_record(p_vendor_id uuid, p_other_name text, p_task_ids uuid[], p_sent_via text)
returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $fn$
declare
  v_key text := public.maintenance__vendor_key(p_other_name); v_ids uuid[]; v_ok int; v_order public.maintenance_work_order;
  v_name text; v_lines text; v_follow uuid;
begin
  if not coalesce(public.maintenance__can_route(), false) then raise exception 'You do not have access to this.' using errcode = '42501'; end if;
  if p_sent_via is null or p_sent_via not in ('download', 'share', 'print', 'email') then
    return jsonb_build_object('ok', false, 'error', 'Say how the work order was sent.');
  end if;
  if p_vendor_id is null and v_key is null then return jsonb_build_object('ok', false, 'error', 'Pick a vendor.'); end if;
  select array_agg(distinct x) into v_ids from unnest(coalesce(p_task_ids, '{}'::uuid[])) x where x is not null;
  if v_ids is null or cardinality(v_ids) = 0 then return jsonb_build_object('ok', false, 'error', 'Pick at least one job.'); end if;
  if cardinality(v_ids) > 200 then return jsonb_build_object('ok', false, 'error', 'Too many jobs on one work order.'); end if;
  select count(*) into v_ok
    from public.maintenance__routes() s join public.task t on t.id = s.task_id
   where s.task_id = any(v_ids) and s.fixed_by = 'vendor' and t.status in ('pending', 'rework', 'submitted')
     and public.maintenance_review_scope_ok(t.facility_id)
     and ((p_vendor_id is not null and s.maint_vendor_id = p_vendor_id)
          or (p_vendor_id is null and s.maint_vendor_id is null and public.maintenance__vendor_key(s.vendor_other_name) = v_key));
  if v_ok <> cardinality(v_ids) then
    return jsonb_build_object('ok', false, 'error', 'Some of those jobs are no longer open for this vendor. Reload and try again.');
  end if;
  insert into public.maintenance_work_order (maint_vendor_id, vendor_other_name, task_ids, sent_via, created_by)
  values (p_vendor_id, case when p_vendor_id is null then btrim(p_other_name) end, v_ids, p_sent_via, public.effective_actor_uuid(auth.uid()))
  returning * into v_order;
  update public.overseer_repair_state set vendor_sent_at = now(), work_order_id = v_order.id where task_id = any(v_ids);
  update public.maintenance_request_route set vendor_sent_at = now(), work_order_id = v_order.id where task_id = any(v_ids);
  insert into public.task_event (task_id, event, actor_id, detail)
  select x, 'repair_work_order', public.effective_actor_uuid(auth.uid()), 'Sent to vendor on work order #' || v_order.order_no
    from unnest(v_ids) x;

  -- 7-day follow-up for the person who sent it: did the vendor finish?
  select coalesce(v.name, btrim(p_other_name)) into v_name from (select 1) one left join public.maintenance_vendor v on v.id = p_vendor_id;
  select string_agg('- ' || case when f.id is null then 'No home picked'
                                 else 'Home ' || coalesce(f.home_number, '?') || ' ' || regexp_replace(coalesce(f.name, ''), '^#\d+\s*', '') end
                    || ': ' || coalesce(i.label, t.title, 'repair')
                    || coalesce(' (' || nullif(btrim(case when s.kind = 'repair' then a.note else t.description end), '') || ')', ''), E'\n'
                    order by nullif(regexp_replace(coalesce(f.home_number, ''), '\D', '', 'g'), '')::int nulls last)
    into v_lines
    from public.maintenance__routes() s join public.task t on t.id = s.task_id
    left join public.overseer_repair_state rs on rs.task_id = s.task_id and s.kind = 'repair'
    left join public.walkthrough_answer a on a.id = rs.answer_id left join public.walkthrough_item i on i.id = a.item_id
    left join public.facility f on f.id = t.facility_id
   where s.task_id = any(v_ids);
  insert into public.task (task_type, title, description, acceptance_criteria, due_date, assigned_to, assigned_by, priority, source, status,
                           source_entity_type, source_entity_id)
  values ('task', 'Check ' || v_name || ' finished work order #' || v_order.order_no,
          'Work order #' || v_order.order_no || ' went to ' || v_name || ' with ' || cardinality(v_ids) || ' job(s):' || E'\n' || coalesce(v_lines, ''),
          'Each job is fixed (close it with a photo on the repair) or has a new date from the vendor.',
          (now() at time zone 'America/Los_Angeles')::date + 7, auth.uid(), public.effective_actor_uuid(auth.uid()), 'normal', 'auto', 'pending',
          'maintenance_work_order', v_order.id::text)
  returning id into v_follow;
  insert into public.task_event (task_id, event, to_status, actor_id, detail)
  values (v_follow, 'created', 'pending', public.effective_actor_uuid(auth.uid()), 'Vendor follow-up, from work order #' || v_order.order_no);
  update public.maintenance_work_order set followup_task_id = v_follow where id = v_order.id;
  return jsonb_build_object('ok', true, 'order_no', v_order.order_no, 'work_order_id', v_order.id, 'count', cardinality(v_ids),
                            'followup_task_id', v_follow);
end $fn$;
revoke all on function public.maintenance_work_order_record(uuid, text, uuid[], text) from public, anon;
grant execute on function public.maintenance_work_order_record(uuid, text, uuid[], text) to authenticated, service_role;

-- The repair queue list: walkthrough repairs exactly as before (20261221201500), then the Maintenance requests (kind 'request').
-- A request row carries its title as item_label, its description as note, its picture attachments as request_photo_urls, and the
-- routing columns; it has no walkthrough photos, plan, "on it" or question state.
create or replace function public.maintenance_repair_list(p_status text default 'open') returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if not (public.overseer__is_leadership() or public.overseer__is_member()) then raise exception 'You do not have access to this.' using errcode = '42501'; end if;
  if p_status not in ('open', 'closed', 'all') then return jsonb_build_object('ok', false, 'error', 'Use open, closed or all.'); end if;
  return jsonb_build_object('ok', true, 'repairs', coalesce((
    select jsonb_agg(jsonb_build_object('task_id', t.id, 'facility_id', t.facility_id, 'home_number', f.home_number,
      'home_name', regexp_replace(f.name, '^#\d+\s*', ''), 'item_label', i.label, 'note', a.note, 'due_date', t.due_date,
      'urgent', a.urgent, 'status', t.status, 'assigned_to', t.assigned_to,
      'assigned_name', btrim(coalesce(au.first_name, '') || ' ' || coalesce(au.last_name, '')),
      'on_it_at', s.on_it_at, 'on_it_by_name', btrim(coalesce(ou.first_name, '') || ' ' || coalesce(ou.last_name, '')),
      'photo_count', cardinality(a.photo_paths) + case when s.closed_photo_path is null then 0 else 1 end, 'created_at', t.created_at,
      'mine', t.assigned_to = auth.uid(),
      'question_state', case when qs.asked_at is null then 'none' when qs.answered_at is null then 'waiting' else 'answered' end,
      'question_asked_at', qs.asked_at, 'question_answered_at', qs.answered_at,
      'large_item', s.large_item, 'large_due', s.large_due, 'plan', s.plan, 'plan_note', s.plan_note, 'purchase_task_id', s.purchase_task_id)
      || jsonb_build_object('fixed_by', s.fixed_by, 'maint_vendor_id', s.maint_vendor_id, 'vendor_other_name', s.vendor_other_name,
      'vendor_name', coalesce(mv.name, s.vendor_other_name), 'vendor_payment_note', mv.payment_note, 'vendor_sent_at', s.vendor_sent_at,
      'photo_paths', to_jsonb(coalesce(a.photo_paths, '{}'::text[])), 'closed_photo_path', s.closed_photo_path,
      'suggested_vendor_id', sv.id, 'suggested_vendor_name', sv.name, 'kind', 'repair')
      order by a.urgent desc, t.due_date, t.created_at)
    from public.overseer_repair_state s
    join public.task t on t.id = s.task_id
    join public.walkthrough_answer a on a.id = s.answer_id
    join public.walkthrough_item i on i.id = a.item_id
    join public.facility f on f.id = t.facility_id
    left join public.maintenance_vendor mv on mv.id = s.maint_vendor_id
    left join public.maintenance_vendor sv on sv.id = public.maintenance__suggest_vendor(a.item_id)
    left join public.user_profile au on au.id = t.assigned_to
    left join public.user_profile ou on ou.id = s.on_it_by
    left join lateral (
      select q.created_at as asked_at,
             (select min(c.created_at) from public.task_comment c
               where c.task_id = t.id and c.author_id = t.assigned_by and c.created_at > q.created_at) as answered_at
        from public.task_comment q where q.task_id = t.id and q.kind = 'question'
       order by q.created_at desc limit 1) qs on true
    where public.maintenance_review_scope_ok(t.facility_id)
      and (p_status = 'all' or (p_status = 'open' and t.status in ('pending', 'rework', 'submitted'))
           or (p_status = 'closed' and t.status in ('approved', 'cancelled')))), '[]'::jsonb)
  || coalesce((
    select jsonb_agg(jsonb_build_object('task_id', t.id, 'kind', 'request', 'facility_id', t.facility_id, 'home_number', f.home_number,
      'home_name', regexp_replace(f.name, '^#\d+\s*', ''), 'item_label', t.title, 'note', t.description, 'due_date', t.due_date,
      'urgent', t.priority = 'urgent', 'status', t.status, 'assigned_to', t.assigned_to,
      'assigned_name', btrim(coalesce(au.first_name, '') || ' ' || coalesce(au.last_name, '')),
      'created_at', t.created_at, 'mine', t.assigned_to = auth.uid(),
      'photo_count', jsonb_array_length(public.maintenance__task_image_urls(t.attachments)),
      'request_photo_urls', public.maintenance__task_image_urls(t.attachments), 'photo_paths', '[]'::jsonb,
      'fixed_by', r.fixed_by, 'maint_vendor_id', r.maint_vendor_id, 'vendor_other_name', r.vendor_other_name,
      'vendor_name', coalesce(mv.name, r.vendor_other_name), 'vendor_payment_note', mv.payment_note, 'vendor_sent_at', r.vendor_sent_at)
      order by t.priority = 'urgent' desc, t.due_date, t.created_at)
    from public.task t
    left join public.maintenance_request_route r on r.task_id = t.id
    left join public.facility f on f.id = t.facility_id
    left join public.maintenance_vendor mv on mv.id = r.maint_vendor_id
    left join public.user_profile au on au.id = t.assigned_to
    where t.task_type = 'maintenance_request'
      and not exists (select 1 from public.overseer_repair_state s2 where s2.task_id = t.id)
      and public.maintenance_review_scope_ok(t.facility_id)
      and (p_status = 'all' or (p_status = 'open' and t.status in ('pending', 'rework', 'submitted'))
           or (p_status = 'closed' and t.status in ('approved', 'cancelled')))), '[]'::jsonb));
end $$;
revoke all on function public.maintenance_repair_list(text) from public, anon;
grant execute on function public.maintenance_repair_list(text) to authenticated, service_role;

-- Recent work orders, as before, plus a "No home picked" entry in homes when a job on the order has no home (so it can be billed).
create or replace function public.maintenance_work_order_list() returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $fn$
begin
  if not coalesce(public.maintenance__can_route(), false) then raise exception 'You do not have access to this.' using errcode = '42501'; end if;
  return jsonb_build_object('ok', true, 'orders', coalesce((
    select jsonb_agg(jsonb_build_object('id', w.id, 'order_no', w.order_no, 'vendor_id', w.maint_vendor_id,
      'vendor_name', coalesce(v.name, w.vendor_other_name), 'payment_note', v.payment_note, 'sent_via', w.sent_via,
      'created_at', w.created_at, 'job_count', cardinality(w.task_ids), 'followup_task_id', w.followup_task_id,
      'bill_total', b.total, 'bill_task_id', b.task_id, 'bill_at', b.created_at,
      'homes', coalesce((select jsonb_agg(distinct jsonb_build_object('facility_id', f.id, 'home_number', f.home_number,
                  'home_name', regexp_replace(coalesce(f.name, ''), '^#\d+\s*', '')))
                  from public.task t join public.facility f on f.id = t.facility_id where t.id = any(w.task_ids)), '[]'::jsonb)
               || case when exists (select 1 from public.task t where t.id = any(w.task_ids) and t.facility_id is null)
                       then jsonb_build_array(jsonb_build_object('facility_id', null, 'home_number', null, 'home_name', 'No home picked'))
                       else '[]'::jsonb end)
      order by w.created_at desc)
    from public.maintenance_work_order w
    left join public.maintenance_vendor v on v.id = w.maint_vendor_id
    left join public.maintenance_vendor_bill b on b.work_order_id = w.id
   where w.created_at > now() - interval '90 days'
     and exists (select 1 from public.task t where t.id = any(w.task_ids) and public.maintenance_review_scope_ok(t.facility_id))), '[]'::jsonb));
end $fn$;
revoke all on function public.maintenance_work_order_list() from public, anon;
grant execute on function public.maintenance_work_order_list() to authenticated, service_role;

-- "Vendor finished: send the bill to accounting", as before, plus: a line with facility_id null is the "No home picked" jobs on the
-- order (allowed only when the order has one), and a request's title names the job. Still ONE task for accounting; no money table.
create or replace function public.maintenance_vendor_bill_record(p_work_order_id uuid, p_lines jsonb, p_note text default null)
returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $fn$
declare
  w public.maintenance_work_order; v public.maintenance_vendor; v_name text; v_total numeric(12, 2) := 0; v_line jsonb;
  v_fid uuid; v_amt numeric; v_desc text := ''; v_home text; v_items text; v_acct uuid; v_fallback boolean; v_task uuid; v_bill uuid;
  v_note text := nullif(btrim(coalesce(p_note, '')), ''); v_seen uuid[] := '{}'; v_seen_none boolean := false;
begin
  if not coalesce(public.maintenance__can_route(), false) then raise exception 'You do not have access to this.' using errcode = '42501'; end if;
  select * into w from public.maintenance_work_order where id = p_work_order_id for update;
  if not found then return jsonb_build_object('ok', false, 'error', 'That work order was not found.'); end if;
  if not exists (select 1 from public.task t where t.id = any(w.task_ids) and public.maintenance_review_scope_ok(t.facility_id)) then
    raise exception 'You do not have access to this.' using errcode = '42501';
  end if;
  if exists (select 1 from public.maintenance_vendor_bill where work_order_id = w.id) then
    return jsonb_build_object('ok', false, 'error', 'Accounting already has the bill for this work order.');
  end if;
  if p_lines is null or jsonb_typeof(p_lines) <> 'array' or jsonb_array_length(p_lines) = 0 then
    return jsonb_build_object('ok', false, 'error', 'Type what the vendor charged for at least one home.');
  end if;
  if v_note is not null and length(v_note) > 500 then return jsonb_build_object('ok', false, 'error', 'Keep the note to 500 characters.'); end if;
  if w.maint_vendor_id is not null then select * into v from public.maintenance_vendor where id = w.maint_vendor_id; end if;
  v_name := coalesce(v.name, w.vendor_other_name);

  for v_line in select * from jsonb_array_elements(p_lines) loop
    begin
      v_fid := (v_line->>'facility_id')::uuid; v_amt := round((v_line->>'amount')::numeric, 2);
    exception when others then return jsonb_build_object('ok', false, 'error', 'Each line needs a home and an amount.'); end;
    if v_amt is null or v_amt <= 0 or v_amt > 100000 then
      return jsonb_build_object('ok', false, 'error', 'Each amount must be more than $0 and at most $100,000.');
    end if;
    v_home := null; v_items := null;
    if v_fid is null then
      if v_seen_none then return jsonb_build_object('ok', false, 'error', 'Each home can appear only once.'); end if;
      v_seen_none := true;
      select 'No home picked', string_agg(coalesce(i.label, t.title, 'repair'), '; ')
        into v_home, v_items
        from public.task t
        left join public.walkthrough_answer a on a.task_id = t.id left join public.walkthrough_item i on i.id = a.item_id
       where t.id = any(w.task_ids) and t.facility_id is null
      having count(*) > 0;
    else
      if v_fid = any(v_seen) then return jsonb_build_object('ok', false, 'error', 'Each home can appear only once.'); end if;
      v_seen := v_seen || v_fid;
      select 'Home ' || coalesce(f.home_number, '?') || ' ' || regexp_replace(coalesce(f.name, ''), '^#\d+\s*', ''),
             string_agg(coalesce(i.label, t.title, 'repair'), '; ')
        into v_home, v_items
        from public.task t join public.facility f on f.id = t.facility_id
        left join public.walkthrough_answer a on a.task_id = t.id left join public.walkthrough_item i on i.id = a.item_id
       where t.id = any(w.task_ids) and t.facility_id = v_fid
       group by f.home_number, f.name;
    end if;
    if v_home is null then return jsonb_build_object('ok', false, 'error', 'A home on the bill is not on this work order.'); end if;
    v_total := v_total + v_amt;
    v_desc := v_desc || E'\n- ' || v_home || ': $' || to_char(v_amt, 'FM999,990.00') || ' (' || v_items || ')';
  end loop;

  select a.user_id, a.is_fallback into v_acct, v_fallback from public.coverage_lapse_accounting_assignee() a(user_id, is_fallback) limit 1;
  insert into public.task (task_type, title, description, acceptance_criteria, due_date, assigned_to, assigned_by, priority, source, status,
                           source_entity_type, source_entity_id)
  values ('task', 'Pay vendor: ' || v_name || ' $' || to_char(v_total, 'FM999,990.00') || ' (work order #' || w.order_no || ')',
          'Maintenance says ' || v_name || ' finished work order #' || w.order_no || '. Cost per home:' || v_desc
          || E'\n\nTotal: $' || to_char(v_total, 'FM999,990.00')
          || coalesce(E'\nHow to pay: ' || v.payment_note, '')
          || coalesce(E'\nNote from maintenance: ' || v_note, ''),
          'The vendor is paid the way the note says, coded to each home, and the payment is recorded in the CRM.',
          (now() at time zone 'America/Los_Angeles')::date + 3, v_acct, public.effective_actor_uuid(auth.uid()), 'normal', 'auto', 'pending',
          'maintenance_work_order', w.id::text)
  returning id into v_task;
  insert into public.task_event (task_id, event, to_status, actor_id, detail)
  values (v_task, 'created', 'pending', public.effective_actor_uuid(auth.uid()),
          'Pay the vendor, from work order #' || w.order_no || case when coalesce(v_fallback, false) then ' (no accounting login found; sent to the owner seat)' else '' end);
  insert into public.maintenance_vendor_bill (work_order_id, lines, total, note, task_id, created_by)
  values (w.id, p_lines, v_total, v_note, v_task, public.effective_actor_uuid(auth.uid()))
  returning id into v_bill;
  return jsonb_build_object('ok', true, 'bill_id', v_bill, 'task_id', v_task, 'total', v_total);
end $fn$;
revoke all on function public.maintenance_vendor_bill_record(uuid, jsonb, text) from public, anon;
grant execute on function public.maintenance_vendor_bill_record(uuid, jsonb, text) to authenticated, service_role;

-- ---------------------------------------------------------------------------------------------------------------------------------
-- Which walkthrough tasks are REPAIRS. Most walkthrough tasks are the overseer's own follow-ups (resident files such as LIC 602 /
-- 603A / 625, caregiver lists, posters); only the ones that have an overseer_repair_state row went to Maintenance. The screens used
-- to call every walkthrough task a repair. maintenance_repair_task_ids(ids) answers which of the given task ids are repairs, for
-- the tasks the caller can already read (row security on task decides; the function runs as the caller). The one-id helper runs as
-- its owner because signed-in users cannot read overseer_repair_state; it says only yes or no.
-- ---------------------------------------------------------------------------------------------------------------------------------
create or replace function public.maintenance__is_repair_task(p_task_id uuid) returns boolean
  language sql stable security definer set search_path = public, pg_temp
as $$ select exists (select 1 from public.overseer_repair_state s where s.task_id = p_task_id) $$;
revoke all on function public.maintenance__is_repair_task(uuid) from public, anon;
grant execute on function public.maintenance__is_repair_task(uuid) to authenticated, service_role;

create or replace function public.maintenance_repair_task_ids(p_task_ids uuid[]) returns uuid[]
  language plpgsql stable security invoker set search_path = public, pg_temp
as $$
begin
  if auth.uid() is null then raise exception 'You do not have access to this.' using errcode = '42501'; end if;
  if p_task_ids is null or cardinality(p_task_ids) = 0 then return '{}'::uuid[]; end if;
  if cardinality(p_task_ids) > 500 then raise exception 'Ask for at most 500 tasks at a time.' using errcode = '22023'; end if;
  return coalesce((select array_agg(t.id) from public.task t
    where t.id = any(p_task_ids) and t.task_type = 'walkthrough_item' and public.maintenance__is_repair_task(t.id)), '{}'::uuid[]);
end $$;
revoke all on function public.maintenance_repair_task_ids(uuid[]) from public, anon;
grant execute on function public.maintenance_repair_task_ids(uuid[]) to authenticated, service_role;
