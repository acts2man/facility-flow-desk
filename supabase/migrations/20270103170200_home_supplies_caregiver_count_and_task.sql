-- Supplies, part 2: a caregiver of the home may COUNT stock (and nothing else), and a low count puts one
-- "Approve supply order" task on the home's overseer (Home Director etc. when it has none). Depends on 20270103170100_home_supplies.sql.
-- Who: count_scope_ok = the people maintenance_review_scope_ok already allows, plus an ACTIVE login that
-- belongs to the home in user_facility_access. A counter sees only name / unit / last count (home_supply_count_list),
-- never orders, minimums or maximums; approving stays with the overseer / leadership scope.

create unique index if not exists uq_task_supply_order_once
  on public.task (source_entity_id, assigned_to) where task_type = 'supply_order';

create or replace function public.home_supply_count_scope_ok(p_facility uuid) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select auth.uid() is not null and (
    public.maintenance_review_scope_ok(p_facility)
    or exists (select 1 from public.user_profile up
                join public.user_facility_access uf on (uf.user_id = up.id or lower(uf.user_email) = lower(up.email))
               where up.id = auth.uid() and coalesce(up.is_active, false) and uf.facility_id = p_facility))
$$;

create or replace function public.home_supply_count_list(p_facility uuid) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if not public.home_supply_count_scope_ok(p_facility) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  return coalesce((select jsonb_agg(jsonb_build_object('id', i.id, 'name', i.name, 'unit', i.unit,
                    'on_hand', i.on_hand, 'counted_at', i.counted_at) order by i.sort_order, i.name)
                     from public.home_supply_item i where i.facility_id = p_facility and i.is_active), '[]'::jsonb);
end $$;

-- Internal: one open request per item + one task per recipient. Not callable by clients.
create or replace function public.home_supply_raise_request(p_item uuid, p_qty numeric) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare i public.home_supply_item%rowtype; v_req uuid; h record; r record;
begin
  select * into i from public.home_supply_item where id = p_item;
  insert into public.home_supply_request (item_id, facility_id, qty) values (p_item, i.facility_id, p_qty)
    on conflict (item_id) where status = 'requested' do update set qty = excluded.qty
    returning id into v_req;
  -- Recipients = the same rule the onboarding tasks use: the home's assignable overseer(s); if none, the Home
  -- Director(s), then Team Leads, then the app manager. Nobody is skipped.
  select f.home_number into h from public.facility f where f.id = i.facility_id;
  for r in select distinct user_id from public.staff_onboarding_recipients(i.facility_id, 'overseer') loop
    if not exists (select 1 from public.task where task_type = 'supply_order' and source_entity_id = v_req and assigned_to = r.user_id) then
      insert into public.task (title, description, acceptance_criteria, due_date, priority, source, task_type,
                               assigned_to, assigned_by, reviewer_id, status, source_entity_type, source_entity_id,
                               facility_id, last_activity_at)
      values ('Approve supply order - ' || i.name || ' (Home #' || coalesce(h.home_number, '?') || ')',
              i.name || ' is low. Open the home''s Supplies tab and approve or decline the order.',
              'Approve or decline the request on the Supplies tab.',
              (now() at time zone 'America/Los_Angeles')::date + 1, 'normal', 'auto', 'supply_order',
              r.user_id, r.user_id, r.user_id, 'pending', 'supply_order', v_req, i.facility_id, now());
    end if;
  end loop;
end $$;

create or replace function public.home_supply_count(p_item uuid, p_on_hand numeric) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare i public.home_supply_item%rowtype; v_need numeric;
begin
  select * into i from public.home_supply_item where id = p_item;
  if not found or not public.home_supply_count_scope_ok(i.facility_id) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  if p_on_hand is null or p_on_hand < 0 then raise exception 'count must be 0 or more' using errcode = '22023'; end if;
  update public.home_supply_item set on_hand = p_on_hand, counted_at = now(),
         counted_by = public.effective_actor_uuid(auth.uid()) where id = p_item;
  if p_on_hand < i.min_qty then
    v_need := i.max_qty - p_on_hand;
    if v_need <= 0 then v_need := i.min_qty - p_on_hand; end if;
    perform public.home_supply_raise_request(p_item, v_need);
    return jsonb_build_object('low', true);
  end if;
  update public.task set status = 'cancelled', closed_at = coalesce(closed_at, now())
   where task_type = 'supply_order' and status = 'pending'
     and source_entity_id in (select id from public.home_supply_request where item_id = p_item and status = 'requested');
  delete from public.home_supply_request where item_id = p_item and status = 'requested';
  return jsonb_build_object('low', false);
end $$;

-- One tap: "this is low". Assumes stock is about one under the minimum, so it asks for (max - (min - 1)), at least 1.
create or replace function public.home_supply_mark_low(p_item uuid) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare i public.home_supply_item%rowtype;
begin
  select * into i from public.home_supply_item where id = p_item;
  if not found or not public.home_supply_count_scope_ok(i.facility_id) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  perform public.home_supply_raise_request(p_item, greatest(i.max_qty - greatest(i.min_qty - 1, 0), 1));
  return jsonb_build_object('low', true);
end $$;

create or replace function public.home_supply_request_decide(p_request uuid, p_decision text) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare r public.home_supply_request%rowtype;
begin
  if p_decision not in ('approved','declined','received') then raise exception 'bad decision' using errcode = '22023'; end if;
  select * into r from public.home_supply_request where id = p_request;
  if not found or auth.uid() is null or not public.maintenance_review_scope_ok(r.facility_id) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  if (p_decision in ('approved','declined') and r.status <> 'requested') or (p_decision = 'received' and r.status <> 'approved') then
    raise exception 'request is already %', r.status using errcode = '22023';
  end if;
  update public.home_supply_request set status = p_decision, decided_by = public.effective_actor_uuid(auth.uid()), decided_at = now()
   where id = p_request;
  if p_decision in ('approved','declined') then
    update public.task set status = case when p_decision = 'approved' then 'approved' else 'cancelled' end,
           closed_at = coalesce(closed_at, now())
     where task_type = 'supply_order' and source_entity_id = p_request and status = 'pending';
  end if;
  if p_decision = 'received' then
    update public.home_supply_item set on_hand = max_qty, counted_at = now() where id = r.item_id;
  end if;
end $$;

revoke all on function public.home_supply_count_scope_ok(uuid) from public, anon, authenticated;
revoke all on function public.home_supply_count_list(uuid) from public, anon;
revoke all on function public.home_supply_count(uuid, numeric) from public, anon;
revoke all on function public.home_supply_request_decide(uuid, text) from public, anon;
grant execute on function public.home_supply_count_scope_ok(uuid) to service_role;
grant execute on function public.home_supply_count_list(uuid) to authenticated, service_role;
grant execute on function public.home_supply_count(uuid, numeric) to authenticated, service_role;
grant execute on function public.home_supply_request_decide(uuid, text) to authenticated, service_role;

revoke all on function public.home_supply_raise_request(uuid, numeric) from public, anon, authenticated;
grant execute on function public.home_supply_raise_request(uuid, numeric) to service_role;
revoke all on function public.home_supply_mark_low(uuid) from public, anon;
grant execute on function public.home_supply_mark_low(uuid) to authenticated, service_role;
