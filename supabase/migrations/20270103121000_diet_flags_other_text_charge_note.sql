-- Diet follow-ups from the Dec 2026 meetings:
--  1. "Other" diet keeps its text (it was saved only when the separate "Other" extra was ticked).
--  2. Two more self-neglect flags (medications, mobility) beside the existing "Self Neglect - Diet".
--  3. A record-only note of whether a special diet is charged and how much, in its OWN table. Nothing here reads or writes any
--     charge, invoice or billing rule; it is a note that people with billing access can see and change.
insert into public.health_flag (name)
select n from (values ('Self Neglect - Medications'), ('Self Neglect - Mobility')) v(n)
where not exists (select 1 from public.health_flag h where h.name = v.n);

create table if not exists public.resident_diet_charge_note (
  resident_id uuid primary key references public.resident(id) on delete cascade,
  billed boolean not null default false,
  amount numeric(10,2) check (amount is null or (amount >= 0 and amount <= 10000)),
  note text check (note is null or char_length(note) <= 500),
  updated_at timestamptz not null default now(),
  updated_by uuid
);
alter table public.resident_diet_charge_note enable row level security;
revoke all on public.resident_diet_charge_note from public, anon, authenticated;

create or replace function public.diet_charge_note_list(p_facility_id uuid)
returns jsonb language plpgsql stable security definer
set search_path = public, pg_temp
as $$
begin
  if auth.uid() is null or not public.maintenance_review_scope_ok(p_facility_id) or not public.can_read_billing_data() then
    raise exception 'Not allowed' using errcode = '42501';
  end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object('resident_id', n.resident_id, 'billed', n.billed, 'amount', n.amount, 'note', n.note))
    from public.resident_diet_charge_note n
    where exists (select 1 from public.assignment a join public.bed b on b.id = a.bed_id join public.room rm on rm.id = b.room_id
                  where a.status = 'active' and a.resident_id = n.resident_id and rm.facility_id = p_facility_id)), '[]'::jsonb);
end $$;

create or replace function public.diet_charge_note_save(p_facility_id uuid, p_resident_id uuid, p_billed boolean, p_amount numeric, p_note text)
returns jsonb language plpgsql security definer
set search_path = public, pg_temp
as $$
begin
  if auth.uid() is null or not public.maintenance_review_scope_ok(p_facility_id) or not public.can_write_billing_data() then
    raise exception 'Not allowed' using errcode = '42501';
  end if;
  if not exists (select 1 from public.assignment a join public.bed b on b.id = a.bed_id join public.room rm on rm.id = b.room_id
                 where a.status = 'active' and a.resident_id = p_resident_id and rm.facility_id = p_facility_id) then
    raise exception 'That resident is not placed in this home' using errcode = '42501';
  end if;
  insert into public.resident_diet_charge_note (resident_id, billed, amount, note, updated_at, updated_by)
  values (p_resident_id, coalesce(p_billed, false), case when coalesce(p_billed, false) then p_amount end, nullif(btrim(p_note), ''), now(), public.effective_actor_uuid(auth.uid()))
  on conflict (resident_id) do update set billed = excluded.billed, amount = excluded.amount, note = excluded.note,
    updated_at = excluded.updated_at, updated_by = excluded.updated_by;
  return jsonb_build_object('ok', true);
end $$;

revoke all on function public.diet_charge_note_list(uuid) from public, anon;
revoke all on function public.diet_charge_note_save(uuid, uuid, boolean, numeric, text) from public, anon;
grant execute on function public.diet_charge_note_list(uuid) to authenticated, service_role;
grant execute on function public.diet_charge_note_save(uuid, uuid, boolean, numeric, text) to authenticated, service_role;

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
    diet_other_text = case when 'other' = any(v_extras) or 'other' = any(v_types) then nullif(btrim(p_diet_other_text), '') else null end,
    diet_store_avoid = nullif(btrim(p_diet_store_avoid), ''),
    food_allergies = v_allergies,
    diet_note = nullif(btrim(p_diet_note), ''),
    diet_order_date = p_order_date,
    diet_updated_at = now(),
    diet_updated_by = public.effective_actor_uuid(auth.uid())
  where id = p_resident_id;
  return jsonb_build_object('ok', true);
end $$;

revoke all on function public.home_diet_save(uuid, uuid, text, text, text[], text, date, text, text[], text, text, text[], jsonb) from public, anon;
grant execute on function public.home_diet_save(uuid, uuid, text, text, text[], text, date, text, text[], text, text, text[], jsonb) to authenticated, service_role;
