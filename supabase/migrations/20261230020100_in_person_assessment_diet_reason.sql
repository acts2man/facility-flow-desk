-- Placement (full) assessment: same diet choices as the resident record. diet_type already exists (text, no CHECK;
-- old rows hold labels such as 'Mechanical soft', normalized on screen). Adds the reason and the food texture.
alter table public.in_person_assessment
  add column if not exists diet_reason text,
  add column if not exists food_texture text;
alter table public.in_person_assessment drop constraint if exists in_person_assessment_diet_reason_check;
alter table public.in_person_assessment add constraint in_person_assessment_diet_reason_check
  check (diet_reason is null or diet_reason in ('', 'doctor_ordered','religious','personal_choice'));
alter table public.in_person_assessment drop constraint if exists in_person_assessment_food_texture_check;
alter table public.in_person_assessment add constraint in_person_assessment_food_texture_check
  check (food_texture is null or food_texture in ('', 'regular','soft','pureed','liquid'));

-- Extra diet choices that can be combined with the main diet: organic foods and "other" (with text), a store the
-- resident will not eat from (the shopping list step reads it), and whether placement says the diet is in their rate.
-- Recording only: nothing here creates a charge (docs/HOME_DIET_BILLING_PLAN.md).
alter table public.in_person_assessment
  add column if not exists diet_extras text[], add column if not exists diet_other_text text,
  add column if not exists diet_store_avoid text, add column if not exists diet_in_rate text;
alter table public.resident
  add column if not exists diet_extras text[], add column if not exists diet_other_text text,
  add column if not exists diet_store_avoid text, add column if not exists diet_in_rate text;
do $$ declare t text; begin
  foreach t in array array['in_person_assessment','resident'] loop
    execute format('alter table public.%I drop constraint if exists %I', t, t || '_diet_extras_check');
    execute format('alter table public.%I add constraint %I check (diet_extras is null or diet_extras <@ array[''organic'',''other'']::text[])', t, t || '_diet_extras_check');
    execute format('alter table public.%I drop constraint if exists %I', t, t || '_diet_in_rate_check');
    execute format('alter table public.%I add constraint %I check (diet_in_rate is null or diet_in_rate in (''yes'',''no''))', t, t || '_diet_in_rate_check');
    execute format('alter table public.%I drop constraint if exists %I', t, t || '_diet_text_len_check');
    execute format('alter table public.%I add constraint %I check (coalesce(char_length(diet_other_text),0) <= 300 and coalesce(char_length(diet_store_avoid),0) <= 100)', t, t || '_diet_text_len_check');
  end loop;
end $$;

drop function if exists public.home_diet_save(uuid, uuid, text, text, text[], text, date);
drop function if exists public.home_diet_save(uuid, uuid, text, text, text[], text, date, text);

create or replace function public.home_diet_list(p_facility_id uuid)
returns jsonb
language plpgsql stable security definer
set search_path = public, pg_temp
as $$
begin
  if auth.uid() is null or not public.maintenance_review_scope_ok(p_facility_id) then
    raise exception 'Not allowed for this home' using errcode = '42501';
  end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', r.id, 'first_name', r.first_name, 'last_name', r.last_name, 'room_number', rm.room_number,
      'diet_type', r.diet_type, 'diet_reason', r.diet_reason, 'food_texture', r.food_texture,
      'diet_extras', coalesce(to_jsonb(r.diet_extras), '[]'::jsonb), 'diet_other_text', r.diet_other_text,
      'diet_store_avoid', r.diet_store_avoid, 'diet_in_rate', r.diet_in_rate,
      'food_allergies', coalesce(to_jsonb(r.food_allergies), '[]'::jsonb),
      'allergies_text', r.allergies, 'diet_note', r.diet_note, 'diet_order_date', r.diet_order_date,
      'diet_updated_at', r.diet_updated_at) order by rm.room_number, r.last_name, r.first_name)
    from public.assignment a
    join public.bed b on b.id = a.bed_id
    join public.room rm on rm.id = b.room_id
    join public.resident r on r.id = a.resident_id
    where a.status = 'active' and rm.facility_id = p_facility_id
      and r.status = 'active' and coalesce(r.is_soft_deleted, false) = false), '[]'::jsonb);
end $$;

-- diet_in_rate is placement's answer and is not changed here.
create or replace function public.home_diet_save(
  p_facility_id uuid, p_resident_id uuid, p_diet_type text, p_food_texture text,
  p_food_allergies text[], p_diet_note text, p_order_date date, p_diet_reason text default null,
  p_diet_extras text[] default null, p_diet_other_text text default null, p_diet_store_avoid text default null
) returns jsonb
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare v_allergies text[]; v_extras text[];
begin
  if auth.uid() is null or not public.maintenance_review_scope_ok(p_facility_id) then
    raise exception 'Not allowed for this home' using errcode = '42501';
  end if;
  if not exists (
    select 1 from public.assignment a join public.bed b on b.id = a.bed_id join public.room rm on rm.id = b.room_id
    where a.status = 'active' and a.resident_id = p_resident_id and rm.facility_id = p_facility_id) then
    raise exception 'That resident is not placed in this home' using errcode = '42501';
  end if;
  select coalesce(array_agg(distinct btrim(x)) filter (where btrim(x) <> ''), '{}') into v_allergies
  from unnest(coalesce(p_food_allergies, '{}')) x;
  if cardinality(v_allergies) > 30 then raise exception 'Too many allergies listed' using errcode = '22023'; end if;
  select coalesce(array_agg(distinct x) filter (where x in ('organic','other')), '{}') into v_extras
  from unnest(coalesce(p_diet_extras, '{}')) x;
  update public.resident set
    diet_type = nullif(btrim(p_diet_type), ''),
    diet_reason = nullif(btrim(p_diet_reason), ''),
    food_texture = nullif(btrim(p_food_texture), ''),
    diet_extras = v_extras,
    diet_other_text = case when 'other' = any(v_extras) then nullif(btrim(p_diet_other_text), '') else null end,
    diet_store_avoid = nullif(btrim(p_diet_store_avoid), ''),
    food_allergies = v_allergies,
    diet_note = nullif(btrim(p_diet_note), ''),
    diet_order_date = p_order_date,
    diet_updated_at = now(),
    diet_updated_by = public.effective_actor_uuid(auth.uid())
  where id = p_resident_id;
  return jsonb_build_object('ok', true);
end $$;

revoke all on function public.home_diet_list(uuid) from public, anon;
revoke all on function public.home_diet_save(uuid, uuid, text, text, text[], text, date, text, text[], text, text) from public, anon;
grant execute on function public.home_diet_list(uuid) to authenticated, service_role;
grant execute on function public.home_diet_save(uuid, uuid, text, text, text[], text, date, text, text[], text, text) to authenticated, service_role;
