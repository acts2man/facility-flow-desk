-- Home menus: more diet choices, WHY a diet is followed, and the "Self Neglect - Diet" health flag.
-- Nothing here creates a charge. Billing for non-doctor-ordered diets is planned separately (docs/HOME_DIET_BILLING_PLAN.md).
alter table public.resident add column if not exists diet_reason text;

alter table public.resident drop constraint if exists resident_diet_type_check;
alter table public.resident add constraint resident_diet_type_check
  check (diet_type is null or diet_type in ('regular','diabetic','low_sodium','renal','cardiac','vegetarian','vegan','halal','kosher','other'));
alter table public.resident drop constraint if exists resident_diet_reason_check;
alter table public.resident add constraint resident_diet_reason_check
  check (diet_reason is null or diet_reason in ('doctor_ordered','religious','personal_choice'));

-- Health flag the overseer / team sets when a resident does not follow their own diet.
insert into public.health_flag (name)
select 'Self Neglect - Diet' where not exists (select 1 from public.health_flag where name = 'Self Neglect - Diet');

drop function if exists public.home_diet_save(uuid, uuid, text, text, text[], text, date);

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

create or replace function public.home_diet_save(
  p_facility_id uuid, p_resident_id uuid, p_diet_type text, p_food_texture text,
  p_food_allergies text[], p_diet_note text, p_order_date date, p_diet_reason text default null
) returns jsonb
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare v_allergies text[];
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
  update public.resident set
    diet_type = nullif(btrim(p_diet_type), ''),
    diet_reason = nullif(btrim(p_diet_reason), ''),
    food_texture = nullif(btrim(p_food_texture), ''),
    food_allergies = v_allergies,
    diet_note = nullif(btrim(p_diet_note), ''),
    diet_order_date = p_order_date,
    diet_updated_at = now(),
    diet_updated_by = public.effective_actor_uuid(auth.uid())
  where id = p_resident_id;
  return jsonb_build_object('ok', true);
end $$;

revoke all on function public.home_diet_list(uuid) from public, anon;
revoke all on function public.home_diet_save(uuid, uuid, text, text, text[], text, date, text) from public, anon;
grant execute on function public.home_diet_list(uuid) to authenticated, service_role;
grant execute on function public.home_diet_save(uuid, uuid, text, text, text[], text, date, text) to authenticated, service_role;
