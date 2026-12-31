-- Several diets per resident (e.g. Renal + Diabetic), each with its own reason (doctor ordered / religious / personal choice).
-- resident.diet_type and resident.diet_reason stay as the "main" diet and "strongest reason" so anything reading them keeps working;
-- home_diet_save keeps them in step. Existing diets are carried over. One change to a busy table per file: fail fast if it is locked.
set local lock_timeout = '3s';

alter table public.resident
  add column if not exists diet_types text[],
  add column if not exists diet_reasons jsonb;

update public.resident set
  diet_types = array[diet_type],
  diet_reasons = case when diet_reason is not null then jsonb_build_object(diet_type, diet_reason) else '{}'::jsonb end
where diet_type is not null and diet_types is null;

alter table public.resident drop constraint if exists resident_diet_types_check;
alter table public.resident add constraint resident_diet_types_check
  check (diet_types is null or diet_types <@ array['regular','diabetic','low_sodium','renal','cardiac','vegetarian','vegan','halal','kosher','other']::text[]);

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
      'diet_types', coalesce(to_jsonb(r.diet_types), case when r.diet_type is not null then jsonb_build_array(r.diet_type) else '[]'::jsonb end),
      'diet_reasons', coalesce(r.diet_reasons, case when r.diet_type is not null and r.diet_reason is not null then jsonb_build_object(r.diet_type, r.diet_reason) else '{}'::jsonb end),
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

drop function if exists public.home_diet_save(uuid, uuid, text, text, text[], text, date, text, text[], text, text);

-- p_diet_types / p_diet_reasons (jsonb map diet -> reason) are the new inputs. diet_in_rate is placement's answer and is not changed here.
create or replace function public.home_diet_save(
  p_facility_id uuid, p_resident_id uuid, p_diet_type text, p_food_texture text,
  p_food_allergies text[], p_diet_note text, p_order_date date, p_diet_reason text default null,
  p_diet_extras text[] default null, p_diet_other_text text default null, p_diet_store_avoid text default null,
  p_diet_types text[] default null, p_diet_reasons jsonb default null
) returns jsonb
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare
  v_allergies text[]; v_extras text[]; v_types text[]; v_reasons jsonb := '{}'::jsonb; v_main text; v_main_reason text; t text; rs text;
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

  -- Old callers send one diet; new callers send the list. "Regular" only stands alone.
  select coalesce(array_agg(x order by o), '{}') into v_types from (
    select x, min(o) o from unnest(coalesce(p_diet_types, case when nullif(btrim(p_diet_type), '') is not null then array[btrim(p_diet_type)] else '{}'::text[] end))
      with ordinality as u(x, o) where btrim(x) <> '' group by x) s;
  if exists (select 1 from unnest(v_types) x where x <> all (array['regular','diabetic','low_sodium','renal','cardiac','vegetarian','vegan','halal','kosher','other'])) then
    raise exception 'Unknown diet' using errcode = '22023';
  end if;
  if cardinality(v_types) > 1 then
    select coalesce(array_agg(x order by o), '{}') into v_types from unnest(v_types) with ordinality u(x, o) where x <> 'regular';
  end if;
  foreach t in array v_types loop
    rs := coalesce(nullif(btrim(p_diet_reasons ->> t), ''), case when cardinality(v_types) = 1 then nullif(btrim(p_diet_reason), '') end);
    if rs is not null then
      if rs not in ('doctor_ordered','religious','personal_choice') then raise exception 'Unknown reason' using errcode = '22023'; end if;
      v_reasons := v_reasons || jsonb_build_object(t, rs);
    end if;
  end loop;
  v_main := v_types[1];
  v_main_reason := case when exists (select 1 from jsonb_each_text(v_reasons) where value = 'doctor_ordered') then 'doctor_ordered'
                        when v_main is null then nullif(btrim(p_diet_reason), '')
                        else v_reasons ->> v_main end;
  update public.resident set
    diet_types = case when cardinality(v_types) = 0 then null else v_types end,
    diet_reasons = v_reasons,
    diet_type = v_main,
    diet_reason = v_main_reason,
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
revoke all on function public.home_diet_save(uuid, uuid, text, text, text[], text, date, text, text[], text, text, text[], jsonb) from public, anon;
grant execute on function public.home_diet_list(uuid) to authenticated, service_role;
grant execute on function public.home_diet_save(uuid, uuid, text, text, text[], text, date, text, text[], text, text, text[], jsonb) to authenticated, service_role;
