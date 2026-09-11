-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.
-- 1. Override columns on schedule_assignment
alter table public.schedule_assignment
  add column if not exists unavailability_override boolean not null default false,
  add column if not exists unavailability_override_reason text,
  add column if not exists unavailability_override_by uuid,
  add column if not exists unavailability_override_at timestamptz,
  add column if not exists unavailability_override_time_off_id uuid;

alter table public.schedule_assignment
  drop constraint if exists chk_unavailability_override_reason;

alter table public.schedule_assignment
  add constraint chk_unavailability_override_reason
  check (
    unavailability_override = false
    or (unavailability_override_reason is not null
        and length(btrim(unavailability_override_reason)) >= 10)
  );

create index if not exists idx_sched_assign_unavail_override
  on public.schedule_assignment (service_date)
  where unavailability_override = true;

-- 2. Who is allowed to override
create or replace function public.can_override_unavailability()
returns boolean
language sql
stable
security definer
set search_path to 'public'
as $$
  select
    auth.uid() is null   -- server-side / service context
    or exists (
      select 1 from user_profile up
      where up.id = auth.uid() and up.is_active
        and (coalesce(up.is_admin, false) or normalize_role(up.role) = 'admin')
    )
    or exists (
      select 1
      from user_profile up
      join functional_assignment fa on lower(fa.user_email) = lower(up.email)
      where up.id = auth.uid() and up.is_active
        and (
          normalize_role(fa.assigned_role) in
            ('compliance_manager','home_director','executive_director','app_manager')
          or exists (
            select 1
            from jsonb_array_elements_text(
                   case when jsonb_typeof(fa.additional_roles) = 'array'
                        then fa.additional_roles else '[]'::jsonb end) r
            where normalize_role(r) in
              ('compliance_manager','home_director','executive_director','app_manager')
          )
        )
    );
$$;

-- 3. Rewritten guard: hard stop by default, explicit override allowed
create or replace function public.block_schedule_for_unavailability()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_to_id uuid; v_name text; v_from date; v_to date;
begin
  if coalesce(NEW.status,'') in ('cancelled','canceled') then
    return NEW;
  end if;

  select t.id, s.first_name||' '||s.last_name, t.starts_on, coalesce(t.ends_on, t.starts_on)
    into v_to_id, v_name, v_from, v_to
    from time_off t
    join staff s on s.id = t.staff_id
   where t.staff_id = NEW.staff_id
     and t.status = 'approved'
     and NEW.service_date between t.starts_on and coalesce(t.ends_on, t.starts_on)
   limit 1;

  -- No approved notice covering this day: nothing to override.
  if v_to_id is null then
    NEW.unavailability_override := false;
    NEW.unavailability_override_reason := null;
    NEW.unavailability_override_by := null;
    NEW.unavailability_override_at := null;
    NEW.unavailability_override_time_off_id := null;
    return NEW;
  end if;

  if coalesce(NEW.unavailability_override, false) then
    if not can_override_unavailability() then
      raise exception
        'You do not have permission to override an approved unavailability notice. A Team Lead, Home Director, or executive must place this shift.'
        using errcode = 'insufficient_privilege';
    end if;

    NEW.unavailability_override_time_off_id := v_to_id;
    NEW.unavailability_override_by := coalesce(NEW.unavailability_override_by, auth.uid());
    NEW.unavailability_override_at := coalesce(NEW.unavailability_override_at, now());
    return NEW;
  end if;

  raise exception
    '% is unavailable % to % (approved). To roster them on % anyway, use Override on the scheduling board and enter a reason.',
    v_name, to_char(v_from,'Mon FMDD'), to_char(v_to,'Mon FMDD'), to_char(NEW.service_date,'Mon FMDD')
    using errcode = 'check_violation';
end; $$;

-- Fire on override column changes too
drop trigger if exists trg_block_schedule_unavailability on public.schedule_assignment;
create trigger trg_block_schedule_unavailability
  before insert or update of staff_id, service_date, status, unavailability_override
  on public.schedule_assignment
  for each row execute function public.block_schedule_for_unavailability();

-- 4. Audit every override
create or replace function public.log_unavailability_override()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_email text; v_name text; v_staff text;
begin
  if not coalesce(NEW.unavailability_override, false) then
    return NEW;
  end if;
  if TG_OP = 'UPDATE' and coalesce(OLD.unavailability_override, false) then
    return NEW;
  end if;

  select up.email, coalesce(up.display_name, up.first_name||' '||up.last_name)
    into v_email, v_name
    from user_profile up where up.id = NEW.unavailability_override_by;

  select s.first_name||' '||s.last_name into v_staff
    from staff s where s.id = NEW.staff_id;

  insert into audit_log (
    occurred_at, actor_id, actor_email, actor_name, source,
    event_category, action, entity_type, entity_id, field_changes, notes
  ) values (
    now(), NEW.unavailability_override_by, v_email, v_name, 'crm',
    'scheduling', 'unavailability_override', 'schedule_assignment', NEW.id::text,
    jsonb_build_object(
      'staff_id', NEW.staff_id,
      'staff_name', v_staff,
      'service_date', NEW.service_date,
      'facility_id', NEW.facility_id,
      'time_off_id', NEW.unavailability_override_time_off_id,
      'reason', NEW.unavailability_override_reason
    ),
    'Scheduled despite approved unavailability notice.'
  );

  return NEW;
end; $$;

drop trigger if exists trg_log_unavailability_override on public.schedule_assignment;
create trigger trg_log_unavailability_override
  after insert or update of unavailability_override
  on public.schedule_assignment
  for each row execute function public.log_unavailability_override();
