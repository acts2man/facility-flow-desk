-- Administrator Overseers pick each resident's pharmacy for their own homes (owner decision 2026-12-29).
--
-- Why: the Pharmacy card on the MAR tab (20261209044500) was filled in for 4 of 178 active residents (read on live 2026-12-29).
-- Overseers are in the homes and know the pharmacy, but they could only LOOK at the card: the resident UPDATE policy
-- (can_update_resident_row) does not include home_overseer, and the screen kept her MAR tab view-only (MAR phase 1, owner
-- decision 2026-12-02, which was about medications; this changes nothing about medications).
--
-- What this adds:
--   1. public.overseer_set_resident_pharmacy(resident, pharmacy, other_name, other_address, other_phone, other_fax, other_email)
--      SECURITY DEFINER. Only an Administrator Overseer (overseer__is_overseer(), by the REAL auth.uid()) and only for a resident
--      she can open (overseer_can_access_resident: active resident placed in one of her homes). It writes the SIX pharmacy columns
--      of that one resident row and nothing else: no other resident column, no medication row, and never the shared pharmacy list
--      (that stays with can_manage_sensitive_resident_data()). A listed pharmacy must exist and be active (or be the one the
--      resident already has). The table CHECKs still apply (write-in only without a listed pharmacy, no blank name).
--      The resident audit trigger records the change as for any resident edit.
--   2. public.generate_overseer_pharmacy_tasks(p_dry_run default true, p_date default null): one task per overseer per home
--      ("Pick each resident's pharmacy - Home #N") listing the active residents placed in that home (Assignment -> Bed -> Room
--      -> Facility) with no pharmacy picked. Same homes and same one-overseer rule as the form renewal tasks
--      (overseer__duty_homes + appointment_task_overseer; home 5 and practice homes out). The list is rewritten each run and the
--      task closes itself (approved) when every resident has a pharmacy. Mark done closes it (reviewer = assignee); if residents
--      are still on the list a new one comes the next week, never the same week. Writes task / task_event only; no alert, no email
--      from here. Names are in the task description only.
--   3. Daily job overseer-pharmacy-tasks-daily (weekdays 15:26 UTC), created once, and one first run now so the tasks are there
--      today. The first run is wrapped so a failure can never fail this migration.
-- GRANTS: the setter is executable by authenticated only (PUBLIC and anon revoked). The generator is revoked from PUBLIC, anon
--   and authenticated: only the job (postgres) and the owner run it.
-- ROLLBACK: supabase/rollbacks/20261229202300_rollback_overseer_resident_pharmacy.sql

create or replace function public.overseer_set_resident_pharmacy(
  p_resident_id   uuid,
  p_pharmacy_id   uuid,
  p_other_name    text default null,
  p_other_address text default null,
  p_other_phone   text default null,
  p_other_fax     text default null,
  p_other_email   text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_current uuid;
  v_name    text := nullif(btrim(coalesce(p_other_name, '')), '');
begin
  if auth.uid() is null or not public.overseer__is_overseer() then
    raise exception 'Only an Administrator Overseer can use this.' using errcode = '42501';
  end if;
  if p_resident_id is null or not public.overseer_can_access_resident(p_resident_id::text) then
    raise exception 'This resident is not in one of your homes.' using errcode = '42501';
  end if;

  select r.pharmacy_id into v_current from public.resident r where r.id = p_resident_id;

  if p_pharmacy_id is not null then
    if not exists (select 1 from public.pharmacy p
                    where p.id = p_pharmacy_id
                      and (coalesce(p.is_active, true) or p.id is not distinct from v_current)) then
      return jsonb_build_object('ok', false, 'error', 'That pharmacy is not on the list.');
    end if;
    update public.resident r
       set pharmacy_id = p_pharmacy_id,
           pharmacy_other_name = null, pharmacy_other_address = null, pharmacy_other_phone = null,
           pharmacy_other_fax = null, pharmacy_other_email = null
     where r.id = p_resident_id;
  else
    if v_name is null and (nullif(btrim(coalesce(p_other_address, '')), '') is not null
                           or nullif(btrim(coalesce(p_other_phone, '')), '') is not null
                           or nullif(btrim(coalesce(p_other_fax, '')), '') is not null
                           or nullif(btrim(coalesce(p_other_email, '')), '') is not null) then
      return jsonb_build_object('ok', false, 'error', 'Type the pharmacy name.');
    end if;
    if lower(coalesce(v_name, '')) = 'other' then
      return jsonb_build_object('ok', false, 'error', 'Type the pharmacy''s real name.');
    end if;
    update public.resident r
       set pharmacy_id = null,
           pharmacy_other_name    = v_name,
           pharmacy_other_address = nullif(btrim(coalesce(p_other_address, '')), ''),
           pharmacy_other_phone   = nullif(btrim(coalesce(p_other_phone, '')), ''),
           pharmacy_other_fax     = nullif(btrim(coalesce(p_other_fax, '')), ''),
           pharmacy_other_email   = nullif(btrim(coalesce(p_other_email, '')), '')
     where r.id = p_resident_id;
  end if;

  if not found then
    return jsonb_build_object('ok', false, 'error', 'Nothing was saved. Reload the page and try again.');
  end if;
  return jsonb_build_object('ok', true);
end;
$$;

revoke all on function public.overseer_set_resident_pharmacy(uuid, uuid, text, text, text, text, text) from public, anon;
grant execute on function public.overseer_set_resident_pharmacy(uuid, uuid, text, text, text, text, text) to authenticated;

create unique index if not exists uq_task_overseer_pharmacy_once
  on public.task (source_entity_id, assigned_to)
  where task_type = 'overseer_pharmacy';

create or replace function public.generate_overseer_pharmacy_tasks(
  p_dry_run boolean default true,
  p_date    date    default null
)
returns table (
  action         text,
  assignee_email text,
  home_number    text,
  items          integer,
  task_id        uuid
)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_today constant date := coalesce(p_date, (now() at time zone 'America/Los_Angeles')::date);
  v_week  constant date := v_today - ((extract(isodow from v_today)::int - 1));
  v_ac    constant text := 'Every resident on the list has a pharmacy picked on the Pharmacy card at the top of their MAR tab. '
                           || 'The list updates every morning and this task closes on its own when it is empty.';
  v_done  constant text := 'Closed automatically - every resident in the home has a pharmacy picked.';
  v_due   date;
  v_by    uuid;
  v_key   uuid;
  v_title text;
  v_desc  text;
  v_lines text;
  v_n     integer;
  v_task  uuid;
  v_open  record;
  r       record;
  h       record;
begin
  v_due := public.add_work_days(v_today, 5);

  -- Attribution only: the earliest active app_manager, found by ROLE (same lookup as the other overseer task makers).
  select up.id into v_by
    from public.user_profile up
    join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
   where fa.assigned_role = 'app_manager' and coalesce(up.is_active, false)
   order by up.created_at
   limit 1;

  for r in
    select distinct on (up.id)
           up.id,
           lower(up.email) as email,
           coalesce(up.exclude_from_task_assignment, false) as excluded
      from public.user_profile up
      join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
     where coalesce(up.is_active, false)
       and public.normalize_role(fa.assigned_role) = 'home_overseer'
     order by up.id
  loop
    if r.excluded then
      continue;
    end if;

    for h in
      select d.facility_id, d.home_number, d.home_name
        from public.overseer__duty_homes(r.id) d
        join public.facility f on f.id = d.facility_id
       where f.status = 'active'
         and f.facility_type = 'main'
         and d.home_number ~ '^\d+$'
         and d.home_number <> '5'
         and public.appointment_task_overseer(d.facility_id) = r.id
       order by d.home_number::int
    loop
      select string_agg('- ' || x.name, chr(10) order by x.name), count(*)::int
        into v_lines, v_n
        from (
          select distinct res.id,
                 trim(coalesce(res.first_name, '') || ' ' || coalesce(res.last_name, '')) as name
            from public.resident res
            join public.assignment a on a.resident_id = res.id and a.status = 'active'
            join public.bed b on b.id = a.bed_id
            join public.room rm on rm.id = b.room_id
           where rm.facility_id = h.facility_id
             and res.status = 'active'
             and coalesce(res.is_soft_deleted, false) = false
             and res.pharmacy_id is null
             and nullif(btrim(coalesce(res.pharmacy_other_name, '')), '') is null
        ) x;

      v_title := 'Pick each resident''s pharmacy - Home #' || h.home_number;

      select t.id, t.status, t.description into v_open
        from public.task t
       where t.task_type = 'overseer_pharmacy'
         and t.facility_id = h.facility_id
         and t.assigned_to = r.id
         and t.status in ('pending', 'rework', 'submitted')
       order by t.created_at, t.id
       limit 1;

      if coalesce(v_n, 0) = 0 then
        if v_open.id is not null then
          if p_dry_run then
            return query select 'would close (list is empty)'::text, r.email, h.home_number, 0, v_open.id;
          else
            update public.task t
               set status = 'approved', closed_at = coalesce(t.closed_at, now()),
                   review_note = v_done, last_activity_at = now()
             where t.id = v_open.id and t.status in ('pending', 'rework', 'submitted');
            if found then
              insert into public.task_event (task_id, event, from_status, to_status, actor_id, detail)
              values (v_open.id, 'auto_closed', v_open.status, 'approved', null, v_done);
              return query select 'closed (list is empty)'::text, r.email, h.home_number, 0, v_open.id;
            end if;
          end if;
        end if;
        continue;
      end if;

      v_desc := 'These residents at Home #' || h.home_number || coalesce(' (' || nullif(h.home_name, '') || ')', '')
                || ' have no pharmacy in the CRM yet:' || chr(10)
                || v_lines || chr(10) || chr(10)
                || 'Open each resident, go to the MAR tab, and pick their pharmacy on the Pharmacy card at the top '
                || '(or choose Other and type its name, address, phone and fax), then Save. '
                || 'This list updates every morning; a resident drops off once their pharmacy is saved.';

      if v_open.id is not null then
        if v_open.description is distinct from v_desc then
          if p_dry_run then
            return query select 'would update list'::text, r.email, h.home_number, v_n, v_open.id;
          else
            update public.task t set description = v_desc where t.id = v_open.id;
            return query select 'updated list'::text, r.email, h.home_number, v_n, v_open.id;
          end if;
        else
          return query select 'unchanged'::text, r.email, h.home_number, v_n, v_open.id;
        end if;
        continue;
      end if;

      v_key := md5('overseer_pharmacy:' || v_week::text || ':' || h.facility_id::text || ':' || r.id::text)::uuid;
      if exists (select 1 from public.task t
                  where t.task_type = 'overseer_pharmacy' and t.source_entity_id = v_key and t.assigned_to = r.id) then
        return query select 'skipped: closed earlier this week'::text, r.email, h.home_number, v_n, null::uuid;
        continue;
      end if;

      if p_dry_run then
        return query select 'would create'::text, r.email, h.home_number, v_n, null::uuid;
        continue;
      end if;

      insert into public.task (title, description, acceptance_criteria, due_date, priority, source, task_type,
                               assigned_to, assigned_by, reviewer_id, status, source_entity_type, source_entity_id,
                               facility_id, last_activity_at)
      values (v_title, v_desc, v_ac, v_due, 'normal', 'auto', 'overseer_pharmacy',
              r.id, v_by, r.id, 'pending', 'overseer_pharmacy', v_key, h.facility_id, now())
      on conflict do nothing
      returning id into v_task;

      if v_task is null then
        return query select 'skipped: already created'::text, r.email, h.home_number, v_n, null::uuid;
      else
        return query select 'created'::text, r.email, h.home_number, v_n, v_task;
      end if;
    end loop;
  end loop;
end;
$$;

revoke all on function public.generate_overseer_pharmacy_tasks(boolean, date) from public, anon, authenticated;

-- The daily job. Created once; a re-run never touches an existing job.
do $$
begin
  if to_regclass('cron.job') is null then
    raise notice 'pg_cron is not installed here - overseer-pharmacy-tasks-daily not scheduled';
    return;
  end if;
  if not exists (select 1 from cron.job where jobname = 'overseer-pharmacy-tasks-daily') then
    perform cron.schedule('overseer-pharmacy-tasks-daily', '26 15 * * 1-5',
                          'select public.generate_overseer_pharmacy_tasks(false);');
  end if;
end $$;

-- First run now, so the tasks are there today. Never fails the migration.
do $$
declare v_n integer;
begin
  select count(*) into v_n from public.generate_overseer_pharmacy_tasks(false);
  raise notice 'overseer pharmacy tasks: % row(s)', v_n;
exception when others then
  raise notice 'overseer pharmacy tasks first run skipped: %', sqlerrm;
end $$;
