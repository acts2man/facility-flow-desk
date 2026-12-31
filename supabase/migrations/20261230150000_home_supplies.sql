-- Home supplies: min / max per item per home, counts, and order requests the overseer approves.
-- Who: reads and writes go only through the functions below, each gated by maintenance_review_scope_ok(home)
-- (the home's overseer, leadership, Maintenance members). Tables have RLS on and no client grant.
-- No money, no purchase: an approved request is a list for the person who shops.

create table if not exists public.home_supply_item (
  id           uuid primary key default gen_random_uuid(),
  facility_id  uuid not null references public.facility(id) on delete cascade,
  name         text not null check (length(btrim(name)) between 1 and 120),
  unit         text not null default 'each' check (length(unit) <= 30),
  min_qty      numeric not null default 0 check (min_qty >= 0),
  max_qty      numeric not null default 0 check (max_qty >= min_qty),
  store        text not null default 'Walmart' check (length(store) <= 60),
  on_hand      numeric check (on_hand is null or on_hand >= 0),
  counted_at   timestamptz,
  counted_by   uuid,
  is_active    boolean not null default true,
  sort_order   int not null default 0,
  created_at   timestamptz not null default now()
);
create unique index if not exists home_supply_item_name_uq on public.home_supply_item (facility_id, lower(btrim(name))) where is_active;

create table if not exists public.home_supply_request (
  id          uuid primary key default gen_random_uuid(),
  item_id     uuid not null references public.home_supply_item(id) on delete cascade,
  facility_id uuid not null references public.facility(id) on delete cascade,
  qty         numeric not null check (qty > 0),
  status      text not null default 'requested' check (status in ('requested','approved','declined','received')),
  requested_at timestamptz not null default now(),
  decided_by  uuid,
  decided_at  timestamptz
);
create unique index if not exists home_supply_request_open_uq on public.home_supply_request (item_id) where status = 'requested';

alter table public.home_supply_item enable row level security;
alter table public.home_supply_request enable row level security;
revoke all on public.home_supply_item, public.home_supply_request from public, anon, authenticated;

create or replace function public.home_supply_list(p_facility uuid) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if auth.uid() is null or not public.maintenance_review_scope_ok(p_facility) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', i.id, 'name', i.name, 'unit', i.unit, 'min_qty', i.min_qty, 'max_qty', i.max_qty, 'store', i.store,
      'on_hand', i.on_hand, 'counted_at', i.counted_at, 'is_active', i.is_active,
      'low', (i.on_hand is not null and i.on_hand < i.min_qty),
      'request', (select jsonb_build_object('id', r.id, 'qty', r.qty, 'status', r.status)
                    from public.home_supply_request r
                   where r.item_id = i.id and (r.status in ('requested','approved')) order by r.requested_at desc limit 1))
      order by i.sort_order, i.name)
    from public.home_supply_item i where i.facility_id = p_facility and i.is_active), '[]'::jsonb);
end $$;

create or replace function public.home_supply_item_save(p_facility uuid, p_id uuid, p_name text, p_unit text,
  p_min numeric, p_max numeric, p_store text, p_active boolean) returns uuid
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_id uuid;
begin
  if auth.uid() is null or not public.maintenance_review_scope_ok(p_facility) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  if p_id is null then
    insert into public.home_supply_item (facility_id, name, unit, min_qty, max_qty, store)
    values (p_facility, btrim(p_name), coalesce(nullif(btrim(p_unit),''),'each'), p_min, p_max, coalesce(nullif(btrim(p_store),''),'Walmart'))
    returning id into v_id;
  else
    update public.home_supply_item set name = btrim(p_name), unit = coalesce(nullif(btrim(p_unit),''),'each'),
           min_qty = p_min, max_qty = p_max, store = coalesce(nullif(btrim(p_store),''),'Walmart'),
           is_active = coalesce(p_active, true)
     where id = p_id and facility_id = p_facility returning id into v_id;
    if v_id is null then raise exception 'item not found in this home' using errcode = '42501'; end if;
  end if;
  return v_id;
end $$;

-- A count sets on_hand. Below the minimum: one open request for (max - on_hand). At or above: an open request is dropped.
create or replace function public.home_supply_count(p_item uuid, p_on_hand numeric) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare i public.home_supply_item%rowtype; v_need numeric;
begin
  select * into i from public.home_supply_item where id = p_item;
  if not found or auth.uid() is null or not public.maintenance_review_scope_ok(i.facility_id) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  if p_on_hand is null or p_on_hand < 0 then raise exception 'count must be 0 or more' using errcode = '22023'; end if;
  update public.home_supply_item set on_hand = p_on_hand, counted_at = now(),
         counted_by = public.effective_actor_uuid(auth.uid()) where id = p_item;
  if p_on_hand < i.min_qty then
    v_need := i.max_qty - p_on_hand;
    if v_need <= 0 then v_need := i.min_qty - p_on_hand; end if;
    insert into public.home_supply_request (item_id, facility_id, qty) values (p_item, i.facility_id, v_need)
      on conflict (item_id) where status = 'requested' do update set qty = excluded.qty;
    return jsonb_build_object('low', true, 'order_qty', v_need);
  end if;
  delete from public.home_supply_request where item_id = p_item and status = 'requested';
  return jsonb_build_object('low', false);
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
  if p_decision = 'received' then
    update public.home_supply_item set on_hand = max_qty, counted_at = now() where id = r.item_id;
  end if;
end $$;

create or replace function public.home_supply_seed(p_facility uuid) returns int
language plpgsql security definer set search_path = public, pg_temp as $$
declare n int;
begin
  if auth.uid() is null or not public.maintenance_review_scope_ok(p_facility) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  with s(name, unit, mn, mx, so) as (values
    ('Laundry soap','bottle',1,3,1),('Dish soap','bottle',1,3,2),('Disposable gloves','box',2,6,3),
    ('Paper towels','roll',6,18,4),('Toilet paper','roll',12,36,5),('Trash bags','box',1,3,6),
    ('Hand soap','bottle',2,6,7),('Hand sanitizer','bottle',2,6,8),('Disinfectant wipes','tub',2,6,9),
    ('Adult briefs','pack',2,6,10),('Bleach','bottle',1,2,11),('Sponges','pack',1,3,12))
  insert into public.home_supply_item (facility_id, name, unit, min_qty, max_qty, sort_order)
  select p_facility, name, unit, mn, mx, so from s
  on conflict (facility_id, lower(btrim(name))) where is_active do nothing;
  get diagnostics n = row_count;
  return n;
end $$;

revoke all on function public.home_supply_list(uuid) from public, anon;
revoke all on function public.home_supply_item_save(uuid, uuid, text, text, numeric, numeric, text, boolean) from public, anon;
revoke all on function public.home_supply_count(uuid, numeric) from public, anon;
revoke all on function public.home_supply_request_decide(uuid, text) from public, anon;
revoke all on function public.home_supply_seed(uuid) from public, anon;
grant execute on function public.home_supply_list(uuid) to authenticated, service_role;
grant execute on function public.home_supply_item_save(uuid, uuid, text, text, numeric, numeric, text, boolean) to authenticated, service_role;
grant execute on function public.home_supply_count(uuid, numeric) to authenticated, service_role;
grant execute on function public.home_supply_request_decide(uuid, text) to authenticated, service_role;
grant execute on function public.home_supply_seed(uuid) to authenticated, service_role;

-- Launch switch (meeting 2026-12: launch supplies together with the menu, not before). Ships OFF; the screens show
-- "not open yet" while it is false. Turn on (owner's go): update public.overseer_rule set value = 'true'::jsonb, updated_at = now() where key = 'page_open.supplies';
insert into public.overseer_rule (key, value) values ('page_open.supplies', 'false'::jsonb) on conflict (key) do nothing;

create or replace function public.home_supply_enabled() returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select auth.uid() is not null and coalesce((select value in ('true'::jsonb, '"true"'::jsonb) from public.overseer_rule where key = 'page_open.supplies'), false)
$$;
revoke all on function public.home_supply_enabled() from public, anon;
grant execute on function public.home_supply_enabled() to authenticated, service_role;
