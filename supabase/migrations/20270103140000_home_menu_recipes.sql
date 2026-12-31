-- Home menus, step 2: the recipe library and the 14-day cycle menu (same for every home).
--
-- A meal can have up to 4 entries per day (slot_no), so a day can have more than one snack.
-- Who can read: any active login that holds a functional role (cooks are caregivers, overseers and leaders read it).
-- Who can write: primary role executive_director or app_manager only (one master menu, approved once).
-- Both tables are RLS-on with no policy and no client grant; every read and write goes through the functions below.

create table if not exists public.menu_recipe (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  meal_type text not null,
  steps text[] not null default '{}',
  video_url text,
  ingredients jsonb not null default '[]'::jsonb,
  swaps jsonb not null default '{}'::jsonb,
  allergens text[] not null default '{}',
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  updated_by uuid,
  constraint menu_recipe_name_check check (length(btrim(name)) between 1 and 120),
  constraint menu_recipe_meal_type_check check (meal_type in ('breakfast', 'lunch', 'dinner', 'snack')),
  constraint menu_recipe_video_check check (video_url is null or video_url ~* '^https://'),
  constraint menu_recipe_ingredients_check check (jsonb_typeof(ingredients) = 'array'),
  constraint menu_recipe_swaps_check check (jsonb_typeof(swaps) = 'object')
);

create table if not exists public.menu_cycle_slot (
  day_no int not null,
  meal_type text not null,
  slot_no int not null default 1,
  label text not null,
  recipe_id uuid references public.menu_recipe (id) on delete restrict,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  primary key (day_no, meal_type, slot_no),
  constraint menu_cycle_slot_slot_check check (slot_no between 1 and 4),
  constraint menu_cycle_slot_day_check check (day_no between 1 and 14),
  constraint menu_cycle_slot_meal_check check (meal_type in ('breakfast', 'lunch', 'dinner', 'snack')),
  constraint menu_cycle_slot_label_check check (length(btrim(label)) between 1 and 200)
);

alter table public.menu_recipe enable row level security;
alter table public.menu_cycle_slot enable row level security;
revoke all on public.menu_recipe from public, anon, authenticated;
revoke all on public.menu_cycle_slot from public, anon, authenticated;

create or replace function public.can_view_home_menu()
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1
    from public.user_profile up
    join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
    where up.id = auth.uid()
      and up.is_active
      and fa.assigned_role is not null
  );
$$;

create or replace function public.can_edit_home_menu()
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1
    from public.user_profile up
    join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
    where up.id = auth.uid()
      and up.is_active
      and fa.assigned_role in ('executive_director', 'app_manager')
  );
$$;

create or replace function public.menu_cycle_get()
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
begin
  if not public.can_view_home_menu() then
    raise exception 'Not allowed to view the home menu.' using errcode = '42501';
  end if;
  return jsonb_build_object(
    'can_edit', public.can_edit_home_menu(),
    'slots', coalesce((
      select jsonb_agg(jsonb_build_object('day_no', s.day_no, 'meal_type', s.meal_type, 'slot_no', s.slot_no,
                                          'label', s.label, 'recipe_id', s.recipe_id)
                       order by s.day_no, s.meal_type, s.slot_no)
      from public.menu_cycle_slot s), '[]'::jsonb),
    'recipes', coalesce((
      select jsonb_agg(jsonb_build_object('id', r.id, 'name', r.name, 'meal_type', r.meal_type,
                                          'steps', r.steps, 'video_url', r.video_url,
                                          'ingredients', r.ingredients, 'swaps', r.swaps,
                                          'allergens', r.allergens, 'is_active', r.is_active)
                       order by r.name)
      from public.menu_recipe r where r.is_active), '[]'::jsonb)
  );
end;
$$;

create or replace function public.menu_recipe_save(
  p_id uuid, p_name text, p_meal_type text, p_steps text[], p_video_url text,
  p_ingredients jsonb, p_swaps jsonb, p_allergens text[], p_is_active boolean default true)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_id uuid;
begin
  if not public.can_edit_home_menu() then
    raise exception 'Only an executive can edit the home menu.' using errcode = '42501';
  end if;
  if p_id is null then
    insert into public.menu_recipe (name, meal_type, steps, video_url, ingredients, swaps, allergens, is_active, updated_by)
    values (btrim(p_name), p_meal_type, coalesce(p_steps, '{}'), nullif(btrim(p_video_url), ''),
            coalesce(p_ingredients, '[]'::jsonb), coalesce(p_swaps, '{}'::jsonb), coalesce(p_allergens, '{}'),
            coalesce(p_is_active, true), public.effective_actor_uuid(auth.uid()))
    returning id into v_id;
  else
    update public.menu_recipe
       set name = btrim(p_name), meal_type = p_meal_type, steps = coalesce(p_steps, '{}'),
           video_url = nullif(btrim(p_video_url), ''), ingredients = coalesce(p_ingredients, '[]'::jsonb),
           swaps = coalesce(p_swaps, '{}'::jsonb), allergens = coalesce(p_allergens, '{}'),
           is_active = coalesce(p_is_active, true), updated_at = now(),
           updated_by = public.effective_actor_uuid(auth.uid())
     where id = p_id
    returning id into v_id;
    if v_id is null then
      raise exception 'Recipe not found.' using errcode = 'P0002';
    end if;
  end if;
  return v_id;
end;
$$;

create or replace function public.menu_slot_save(
  p_day_no int, p_meal_type text, p_label text, p_recipe_id uuid default null, p_slot_no int default 1)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if not public.can_edit_home_menu() then
    raise exception 'Only an executive can edit the home menu.' using errcode = '42501';
  end if;
  insert into public.menu_cycle_slot (day_no, meal_type, slot_no, label, recipe_id, updated_by)
  values (p_day_no, p_meal_type, coalesce(p_slot_no, 1), btrim(p_label), p_recipe_id, public.effective_actor_uuid(auth.uid()))
  on conflict (day_no, meal_type, slot_no) do update
    set label = excluded.label, recipe_id = excluded.recipe_id, updated_at = now(),
        updated_by = excluded.updated_by;
  return jsonb_build_object('ok', true, 'day_no', p_day_no, 'meal_type', p_meal_type, 'slot_no', coalesce(p_slot_no, 1));
end;
$$;

revoke all on function public.can_view_home_menu() from public, anon;
revoke all on function public.can_edit_home_menu() from public, anon;
revoke all on function public.menu_cycle_get() from public, anon;
revoke all on function public.menu_recipe_save(uuid, text, text, text[], text, jsonb, jsonb, text[], boolean) from public, anon;
revoke all on function public.menu_slot_save(int, text, text, uuid, int) from public, anon;
grant execute on function public.can_view_home_menu() to authenticated, service_role;
grant execute on function public.can_edit_home_menu() to authenticated, service_role;
grant execute on function public.menu_cycle_get() to authenticated, service_role;
grant execute on function public.menu_recipe_save(uuid, text, text, text[], text, jsonb, jsonb, text[], boolean) to authenticated, service_role;
grant execute on function public.menu_slot_save(int, text, text, uuid, int) to authenticated, service_role;

notify pgrst, 'reload schema';
