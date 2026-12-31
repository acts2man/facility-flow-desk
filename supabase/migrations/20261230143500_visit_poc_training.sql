-- POC (Plan of Correction) training on a licensing / ombudsman visit.
-- Owner rules 2026-12-29: a dropdown on the visit says whether POC training is required; only the people who were
-- physically on site at that visit (facility_visit_onsite_staff) owe it; it is as needed, not annual.
-- Read side of the on-site list is not changed. Everything is behind SECURITY DEFINER functions gated by
-- can_use_facility_visits(home); both tables are RLS-on with no client grant.
--   Read: the same seats that can open the visit. Write: the same seats (an overseer for her own homes).

create table if not exists public.facility_visit_poc (
  visit_id     uuid primary key references public.facility_licensing_visit(id) on delete cascade,
  poc_required boolean not null,
  set_at       timestamptz not null default now(),
  set_by       uuid
);
alter table public.facility_visit_poc enable row level security;
revoke all on table public.facility_visit_poc from public, anon, authenticated;

create table if not exists public.facility_visit_poc_training (
  visit_id     uuid not null references public.facility_licensing_visit(id) on delete cascade,
  staff_id     uuid not null references public.staff(id) on delete cascade,
  completed_on date not null,
  hours        numeric(5, 2) not null check (hours > 0 and hours <= 24),
  trainer_name text not null,
  notes        text,
  created_at   timestamptz not null default now(),
  created_by   uuid,
  primary key (visit_id, staff_id)
);
alter table public.facility_visit_poc_training enable row level security;
revoke all on table public.facility_visit_poc_training from public, anon, authenticated;

create or replace function public.facility_visit_poc_get(p_visit uuid)
returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v_fac uuid;
begin
  select facility_id into v_fac from public.facility_licensing_visit where id = p_visit;
  if auth.uid() is null or v_fac is null or not public.can_use_facility_visits(v_fac) then
    raise exception 'Not allowed.' using errcode = '42501';
  end if;
  return jsonb_build_object(
    'poc_required', (select p.poc_required from public.facility_visit_poc p where p.visit_id = p_visit),
    'people', coalesce((
      select jsonb_agg(jsonb_build_object(
               'staff_id', o.staff_id,
               'name', nullif(btrim(concat_ws(' ', s.first_name, s.last_name)), ''),
               'shown_as', o.shown_as,
               'completed_on', t.completed_on, 'hours', t.hours, 'trainer_name', t.trainer_name, 'notes', t.notes)
             order by case o.shown_as when 'licensee' then 0 when 'administrator' then 1 else 2 end, s.last_name)
        from public.facility_visit_onsite_staff o
        join public.staff s on s.id = o.staff_id
        left join public.facility_visit_poc_training t on t.visit_id = o.visit_id and t.staff_id = o.staff_id
       where o.visit_id = p_visit), '[]'::jsonb));
end;
$$;
revoke all on function public.facility_visit_poc_get(uuid) from public, anon;
grant execute on function public.facility_visit_poc_get(uuid) to authenticated;

create or replace function public.facility_visit_poc_set(p_visit uuid, p_required boolean)
returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_fac uuid;
begin
  select facility_id into v_fac from public.facility_licensing_visit where id = p_visit;
  if auth.uid() is null or v_fac is null or not public.can_use_facility_visits(v_fac) then
    raise exception 'Not allowed.' using errcode = '42501';
  end if;
  if p_required is null then
    delete from public.facility_visit_poc where visit_id = p_visit;
    return;
  end if;
  insert into public.facility_visit_poc (visit_id, poc_required, set_by)
  values (p_visit, p_required, public.effective_actor_uuid(auth.uid()))
  on conflict (visit_id) do update
    set poc_required = excluded.poc_required, set_at = now(), set_by = excluded.set_by;
end;
$$;
revoke all on function public.facility_visit_poc_set(uuid, boolean) from public, anon;
grant execute on function public.facility_visit_poc_set(uuid, boolean) to authenticated;

create or replace function public.facility_visit_poc_complete(
  p_visit uuid, p_staff uuid, p_date date, p_hours numeric, p_trainer text, p_notes text default null)
returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_fac uuid;
begin
  select facility_id into v_fac from public.facility_licensing_visit where id = p_visit;
  if auth.uid() is null or v_fac is null or not public.can_use_facility_visits(v_fac) then
    raise exception 'Not allowed.' using errcode = '42501';
  end if;
  if not coalesce((select p.poc_required from public.facility_visit_poc p where p.visit_id = p_visit), false) then
    raise exception 'POC training is not marked as required for this visit.' using errcode = '22023';
  end if;
  if not exists (select 1 from public.facility_visit_onsite_staff o where o.visit_id = p_visit and o.staff_id = p_staff) then
    raise exception 'Only people who were on site at this visit owe POC training.' using errcode = '22023';
  end if;
  if p_date is null or p_date > (now() at time zone 'America/Los_Angeles')::date then
    raise exception 'Enter the date the training was done (not in the future).' using errcode = '22023';
  end if;
  if p_hours is null or p_hours <= 0 or p_hours > 24 then
    raise exception 'Hours must be more than 0 and at most 24.' using errcode = '22023';
  end if;
  if nullif(btrim(p_trainer), '') is null then
    raise exception 'Enter the trainer''s name.' using errcode = '22023';
  end if;
  insert into public.facility_visit_poc_training (visit_id, staff_id, completed_on, hours, trainer_name, notes, created_by)
  values (p_visit, p_staff, p_date, p_hours, btrim(p_trainer), nullif(btrim(p_notes), ''), public.effective_actor_uuid(auth.uid()))
  on conflict (visit_id, staff_id) do update
    set completed_on = excluded.completed_on, hours = excluded.hours, trainer_name = excluded.trainer_name,
        notes = excluded.notes, created_by = excluded.created_by, created_at = now();
end;
$$;
revoke all on function public.facility_visit_poc_complete(uuid, uuid, date, numeric, text, text) from public, anon;
grant execute on function public.facility_visit_poc_complete(uuid, uuid, date, numeric, text, text) to authenticated;
