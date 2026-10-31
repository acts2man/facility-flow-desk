-- ════════════════════════════════════════════════════════════════════════════
-- Recurring Tasks — templates, work days / holidays, the daily generator.
--
-- What this adds (nothing existing is changed):
--   • public.holidays                       editable list; work day = Mon–Fri not in it
--   • public.recurring_task_template        one row per recurring task
--   • public.recurring_task_occurrence      one row per template per due date
--   • task rows with task_type 'recurring_task', source 'auto'
--   • trigger trg_task_close_recurring_task_siblings (first to finish clears all,
--     same pattern as trg_task_close_birthday_report_siblings)
--   • cron 'recurring-tasks-daily' registered INACTIVE. Turn on only with the
--     owner's OK:
--       select cron.alter_job((select jobid from cron.job where jobname = 'recurring-tasks-daily'), active := true);
--   • 8 seed templates, all PAUSED.
--
-- No existing cron job, task trigger or task constraint is touched.
--
-- Recipients by ROLE use the same rule as public._has_functional_role():
-- normalize_role(functional_assignment.assigned_role) = role, OR the role is
-- in additional_roles (a "backup"). _has_functional_role itself only answers
-- for auth.uid(), so it cannot list other people; recurring_task_recipients()
-- applies its rule to every active login. include_backups = false keeps only
-- the main-role holders. Active logins with exclude_from_task_assignment are
-- skipped for role recipients (same as the birthday report). user_profile
-- .department / .departments are NOT used.
--
-- Dates are Pacific: (now() at time zone 'America/Los_Angeles')::date.
-- ════════════════════════════════════════════════════════════════════════════

-- ── 1. Who may manage templates and holidays ────────────────────────────────
-- Primary functional role executive_director or app_manager (active login).
-- Same seats as is_legal_exec(), deliberately a separate function so the two
-- can move independently. Client twin: canManageRecurringTasks() /
-- RECURRING_TASK_MANAGER_ROLES in src/lib/recurringTasks.js.
create or replace function public.can_manage_recurring_tasks()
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
       and coalesce(up.is_active, false)
       and fa.assigned_role in ('executive_director', 'app_manager')
  );
$$;

revoke all on function public.can_manage_recurring_tasks() from public, anon;
grant execute on function public.can_manage_recurring_tasks() to authenticated;

-- ── 2. Holidays and work days ───────────────────────────────────────────────
create table if not exists public.holidays (
  holiday_date date primary key,
  name         text not null check (length(btrim(name)) between 1 and 100),
  created_at   timestamptz not null default now(),
  created_by   uuid references public.user_profile(id)
);

alter table public.holidays enable row level security;

create policy holidays_select on public.holidays
  for select to authenticated using (true);
create policy holidays_insert on public.holidays
  for insert to authenticated with check (public.can_manage_recurring_tasks());
create policy holidays_update on public.holidays
  for update to authenticated using (public.can_manage_recurring_tasks())
  with check (public.can_manage_recurring_tasks());
create policy holidays_delete on public.holidays
  for delete to authenticated using (public.can_manage_recurring_tasks());

revoke all on public.holidays from public, anon;
grant select, insert, update, delete on public.holidays to authenticated;

insert into public.holidays (holiday_date, name) values
  ('2026-01-01', 'New Year''s Day'),
  ('2026-07-04', 'Independence Day'),
  ('2026-11-26', 'Thanksgiving Day'),
  ('2026-11-27', 'Day after Thanksgiving'),
  ('2026-12-25', 'Christmas Day'),
  ('2027-01-01', 'New Year''s Day'),
  ('2027-07-04', 'Independence Day'),
  ('2027-11-25', 'Thanksgiving Day'),
  ('2027-11-26', 'Day after Thanksgiving'),
  ('2027-12-25', 'Christmas Day')
on conflict (holiday_date) do nothing;

-- Mon–Fri and not in public.holidays. A holiday that falls on a weekend
-- changes nothing (no observed-day shift).
create or replace function public.is_work_day(p_date date)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select extract(isodow from p_date) < 6
     and not exists (select 1 from public.holidays h where h.holiday_date = p_date);
$$;

create or replace function public.next_work_day_on_or_after(p_date date)
returns date
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  d date := p_date;
begin
  while not public.is_work_day(d) loop
    d := d + 1;
  end loop;
  return d;
end;
$$;

-- p_n work days after p_date (p_n = 0 → p_date itself).
create or replace function public.add_work_days(p_date date, p_n int)
returns date
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  d date := p_date;
  k int  := 0;
begin
  while k < greatest(coalesce(p_n, 0), 0) loop
    d := d + 1;
    if public.is_work_day(d) then
      k := k + 1;
    end if;
  end loop;
  return d;
end;
$$;

revoke all on function public.is_work_day(date) from public, anon;
revoke all on function public.next_work_day_on_or_after(date) from public, anon;
revoke all on function public.add_work_days(date, int) from public, anon;
grant execute on function public.is_work_day(date) to authenticated;
grant execute on function public.next_work_day_on_or_after(date) to authenticated;
grant execute on function public.add_work_days(date, int) to authenticated;

-- ── 3. Templates ────────────────────────────────────────────────────────────
-- cadence:
--   work_day                every work day
--   weekly                  on weekday (1 = Mon … 5 = Fri); a holiday moves it
--                           to the next work day
--   monthly_first_work_day  first work day of the month
--   monthly_day             on month_day (capped at the month's last day); a
--                           non-work day moves it to the next work day
-- due_work_days: 0 = due the same day; N = due N work days later.
-- mode: shared = each recipient gets a copy, first to finish clears all;
--       each   = each recipient must finish their own copy.
create table if not exists public.recurring_task_template (
  id                uuid primary key default gen_random_uuid(),
  title             text not null check (length(btrim(title)) between 1 and 200),
  instructions      text not null check (length(btrim(instructions)) between 1 and 4000),
  recipient_kind    text not null check (recipient_kind in ('person', 'role')),
  recipient_user_id uuid references public.user_profile(id),
  recipient_role    text,
  include_backups   boolean not null default true,
  mode              text not null default 'shared' check (mode in ('shared', 'each')),
  cadence           text not null check (cadence in ('work_day', 'weekly', 'monthly_first_work_day', 'monthly_day')),
  weekday           int,
  month_day         int,
  due_work_days     int not null default 0 check (due_work_days between 0 and 30),
  start_date        date not null default ((now() at time zone 'America/Los_Angeles')::date),
  end_date          date,
  reviewer_id       uuid references public.user_profile(id),
  task_department   text check (task_department is null or task_department in ('resident_services', 'accounting', 'office')),
  priority          text not null default 'normal' check (priority in ('low', 'normal', 'high')),
  is_paused         boolean not null default true,
  last_created_date date,
  created_at        timestamptz not null default now(),
  created_by        uuid references public.user_profile(id),
  updated_at        timestamptz not null default now(),
  updated_by        uuid references public.user_profile(id),
  constraint recurring_task_template_recipient_check check (
    (recipient_kind = 'person' and recipient_user_id is not null and recipient_role is null)
    or (recipient_kind = 'role' and recipient_user_id is null
        and recipient_role is not null and length(btrim(recipient_role)) > 0)
  ),
  constraint recurring_task_template_cadence_fields_check check (
    case cadence
      when 'weekly'      then weekday between 1 and 5 and month_day is null
      when 'monthly_day' then month_day between 1 and 31 and weekday is null
      else weekday is null and month_day is null
    end
  ),
  constraint recurring_task_template_end_check check (end_date is null or end_date >= start_date)
);

alter table public.recurring_task_template enable row level security;

create policy recurring_task_template_select on public.recurring_task_template
  for select to authenticated using (public.can_manage_recurring_tasks());
create policy recurring_task_template_insert on public.recurring_task_template
  for insert to authenticated with check (public.can_manage_recurring_tasks());
create policy recurring_task_template_update on public.recurring_task_template
  for update to authenticated using (public.can_manage_recurring_tasks())
  with check (public.can_manage_recurring_tasks());
-- No delete: pause it or give it an end date (its tasks keep their history).

revoke all on public.recurring_task_template from public, anon;
grant select, insert, update on public.recurring_task_template to authenticated;

-- Who/when stamps are server-side; last_created_date is written only by the
-- generator (a client value is ignored).
create or replace function public.recurring_task_template_stamp()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if tg_op = 'INSERT' then
    new.created_at := now();
    new.created_by := coalesce(auth.uid(), new.created_by);
    if auth.uid() is not null then
      new.last_created_date := null;
    end if;
  else
    new.created_at := old.created_at;
    new.created_by := old.created_by;
    if auth.uid() is not null then
      new.last_created_date := old.last_created_date;
    end if;
  end if;
  new.recipient_role := nullif(btrim(new.recipient_role), '');
  new.updated_at := now();
  new.updated_by := coalesce(auth.uid(), new.updated_by);
  return new;
end;
$$;

create or replace trigger trg_recurring_task_template_stamp
  before insert or update on public.recurring_task_template
  for each row execute function public.recurring_task_template_stamp();

-- ── 4. Occurrences (one per template per due date) ──────────────────────────
-- id is deterministic: md5('recurring_task:' || template_id || ':' || due_date).
-- It is the task's source_entity_id, so every copy of one occurrence shares it
-- (the sibling-close key) and (source_entity_id, assigned_to) is the
-- "template + due date + assignee" uniqueness key.
create table if not exists public.recurring_task_occurrence (
  id              uuid primary key,
  template_id     uuid not null references public.recurring_task_template(id),
  occurrence_date date not null,
  due_date        date not null,
  created_at      timestamptz not null default now(),
  constraint recurring_task_occurrence_unique unique (template_id, due_date)
);

alter table public.recurring_task_occurrence enable row level security;

create policy recurring_task_occurrence_select on public.recurring_task_occurrence
  for select to authenticated using (public.can_manage_recurring_tasks());

revoke all on public.recurring_task_occurrence from public, anon;
grant select on public.recurring_task_occurrence to authenticated;

create unique index if not exists task_recurring_task_unique
  on public.task (source_entity_id, assigned_to)
  where task_type = 'recurring_task';

-- ── 5. Recipients ───────────────────────────────────────────────────────────
-- person: that login, if active (chosen by name, so exclude_from_task_assignment
--         does not apply).
-- role:   active logins, not exclude_from_task_assignment, whose
--         normalize_role(assigned_role) = role ("main role"), or — when
--         include_backups — whose additional_roles hold it ("backup").
create or replace function public.recurring_task_recipients(p_template_id uuid)
returns table (user_id uuid, email text, full_name text, reason text)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  with t as (
    select * from public.recurring_task_template where id = p_template_id
  ),
  cand as (
    select up.id, lower(up.email) as email,
           nullif(btrim(btrim(coalesce(up.first_name, '')) || ' ' || btrim(coalesce(up.last_name, ''))), '') as full_name,
           'named person'::text as reason, 0 as rank
      from t
      join public.user_profile up on up.id = t.recipient_user_id
     where t.recipient_kind = 'person'
       and coalesce(up.is_active, false)
    union all
    select up.id, lower(up.email),
           nullif(btrim(btrim(coalesce(up.first_name, '')) || ' ' || btrim(coalesce(up.last_name, ''))), ''),
           case when public.normalize_role(fa.assigned_role) = public.normalize_role(t.recipient_role)
                then 'main role'
                else 'backup (additional role)' end,
           case when public.normalize_role(fa.assigned_role) = public.normalize_role(t.recipient_role)
                then 0 else 1 end
      from t
      join public.functional_assignment fa on true
      join public.user_profile up on lower(up.email) = lower(fa.user_email)
     where t.recipient_kind = 'role'
       and coalesce(up.is_active, false)
       and not coalesce(up.exclude_from_task_assignment, false)
       and (
         public.normalize_role(fa.assigned_role) = public.normalize_role(t.recipient_role)
         or (t.include_backups and exists (
               select 1
                 from jsonb_array_elements_text(coalesce(fa.additional_roles, '[]'::jsonb)) ar
                where public.normalize_role(ar) = public.normalize_role(t.recipient_role)))
       )
  )
  select distinct on (c.id) c.id, c.email, coalesce(c.full_name, c.email), c.reason
    from cand c
   order by c.id, c.rank;
$$;

revoke all on function public.recurring_task_recipients(uuid) from public, anon, authenticated;

-- The platform owner: earliest active app_manager. assigned_by on generated
-- tasks when the template has no creator, and the fallback assignee when a
-- template resolves to nobody (never dropped silently; a routing_warning
-- event says so).
create or replace function public.recurring_task_platform_owner()
returns uuid
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select up.id
    from public.user_profile up
    join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
   where fa.assigned_role = 'app_manager' and coalesce(up.is_active, false)
   order by up.created_at
   limit 1;
$$;

revoke all on function public.recurring_task_platform_owner() from public, anon, authenticated;

-- ── 6. Cadence ──────────────────────────────────────────────────────────────
create or replace function public.recurring_task_occurs_on(
  p_cadence text, p_weekday int, p_month_day int, p_date date)
returns boolean
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  t date;
  m date;
begin
  if not public.is_work_day(p_date) then
    return false;
  end if;

  if p_cadence = 'work_day' then
    return true;

  elsif p_cadence = 'weekly' then
    -- Latest date on/before p_date that is the chosen weekday; it lands on
    -- p_date, or moved forward to p_date by holidays.
    t := p_date - ((extract(isodow from p_date)::int - p_weekday + 7) % 7);
    return public.next_work_day_on_or_after(t) = p_date;

  elsif p_cadence = 'monthly_first_work_day' then
    return public.next_work_day_on_or_after(date_trunc('month', p_date)::date) = p_date;

  elsif p_cadence = 'monthly_day' then
    -- This month's target, or last month's when holidays pushed it over.
    foreach m in array array[date_trunc('month', p_date)::date,
                             (date_trunc('month', p_date) - interval '1 month')::date] loop
      t := m + (least(p_month_day,
                      extract(day from (m + interval '1 month' - interval '1 day'))::int) - 1);
      if public.next_work_day_on_or_after(t) = p_date then
        return true;
      end if;
    end loop;
    return false;
  end if;

  return false;
end;
$$;

revoke all on function public.recurring_task_occurs_on(text, int, int, date) from public, anon, authenticated;

-- ── 7. Insert one copy (task + created event + task_assigned alert) ─────────
-- Returns NULL when the uniqueness index already holds this copy.
create or replace function public.recurring_task_insert_copy(
  p_template public.recurring_task_template,
  p_occurrence_id uuid,
  p_due date,
  p_assignee uuid,
  p_detail text,
  p_fallback boolean)
returns uuid
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_task uuid;
  -- acceptance_criteria = the instructions only: the Tasks page prints "Done when:" itself.
  v_ac   text := btrim(p_template.instructions);
begin
  begin
    insert into public.task (
      task_type, source, source_entity_type, source_entity_id,
      title, description, acceptance_criteria, department,
      due_date, status, priority, assigned_to, assigned_by, reviewer_id, last_activity_at)
    values (
      'recurring_task', 'auto', 'recurring_task_occurrence', p_occurrence_id,
      btrim(p_template.title), btrim(p_template.instructions), v_ac, p_template.task_department,
      p_due, 'pending', p_template.priority, p_assignee,
      coalesce(p_template.created_by, public.recurring_task_platform_owner()),
      p_template.reviewer_id, now())
    returning id into v_task;
  exception when unique_violation then
    return null;
  end;

  insert into public.task_event (task_id, event, to_status, actor_id, detail)
  values (v_task, 'created', 'pending', auth.uid(), p_detail);

  if p_fallback then
    insert into public.task_event (task_id, event, actor_id, detail)
    values (v_task, 'routing_warning', null,
            'This recurring task resolved to nobody (no active recipient) — assigned to the platform owner instead');
  end if;

  insert into public.system_alert (
    alert_type, alert_domain, severity, assigned_to_user_id,
    title, description, action_url, context_key,
    source_entity_type, source_entity_id, triggered_by_action, escalation_status,
    task_id, promotable)
  values (
    'task_assigned', 'task', 'info', p_assignee::text,
    'New task: ' || btrim(p_template.title) || ' (due ' || p_due::text || ')',
    'Done when: ' || v_ac,
    '/tasks?task=' || v_task::text, 'task_assigned_' || v_task::text,
    'task', v_task::text, 'recurring_task', 'none',
    v_task, false);

  return v_task;
end;
$$;

revoke all on function public.recurring_task_insert_copy(public.recurring_task_template, uuid, date, uuid, text, boolean)
  from public, anon, authenticated;

-- ── 8. The generator ────────────────────────────────────────────────────────
-- Creates today's tasks (Pacific). Dry run by default. p_include_paused is
-- allowed only with a dry run (to preview templates before they are turned on).
-- Called by cron as postgres; not executable by signed-in users.
create or replace function public.generate_recurring_tasks(
  p_dry_run        boolean default true,
  p_date           date    default null,
  p_include_paused boolean default false)
returns table (
  action           text,
  template_title   text,
  recipient_name   text,
  recipient_email  text,
  recipient_reason text,
  occurrence_date  date,
  due_date         date,
  task_id          uuid)
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_today constant date := coalesce(p_date, (now() at time zone 'America/Los_Angeles')::date);
  v_owner uuid := public.recurring_task_platform_owner();
  v_due   date;
  v_occ   uuid;
  v_task  uuid;
  v_any   boolean;
  t       public.recurring_task_template;
  r       record;
begin
  if p_include_paused and not p_dry_run then
    raise exception 'p_include_paused is only allowed with a dry run' using errcode = '22023';
  end if;

  if not p_dry_run then
    perform pg_advisory_xact_lock(hashtext('generate_recurring_tasks'));
  end if;

  if not public.is_work_day(v_today) then
    return query select 'not a work day'::text, null::text, null::text, null::text, null::text,
                        v_today, null::date, null::uuid;
    return;
  end if;

  for t in
    select * from public.recurring_task_template tt
     where (not tt.is_paused or p_include_paused)
       and tt.start_date <= v_today
       and (tt.end_date is null or tt.end_date >= v_today)
       and public.recurring_task_occurs_on(tt.cadence, tt.weekday, tt.month_day, v_today)
     order by tt.created_at, tt.id
  loop
    v_due := public.add_work_days(v_today, t.due_work_days);
    v_occ := md5('recurring_task:' || t.id::text || ':' || v_due::text)::uuid;

    if not p_dry_run then
      insert into public.recurring_task_occurrence (id, template_id, occurrence_date, due_date)
      values (v_occ, t.id, v_today, v_due)
      on conflict do nothing;
    end if;

    v_any := false;
    for r in select * from public.recurring_task_recipients(t.id) order by 3 loop
      v_any := true;
      if exists (select 1 from public.task x
                  where x.task_type = 'recurring_task'
                    and x.source_entity_id = v_occ
                    and x.assigned_to = r.user_id) then
        return query select 'skipped: already created'::text, t.title, r.full_name, r.email, r.reason,
                            v_today, v_due, null::uuid;
        continue;
      end if;
      if p_dry_run then
        return query select 'would create'::text, t.title, r.full_name, r.email, r.reason,
                            v_today, v_due, null::uuid;
        continue;
      end if;
      v_task := public.recurring_task_insert_copy(
        t, v_occ, v_due, r.user_id,
        'Created by recurring task "' || t.title || '" for ' || v_today::text || ' (' || r.reason || ')',
        false);
      return query select case when v_task is null then 'skipped: already created' else 'created' end,
                          t.title, r.full_name, r.email, r.reason, v_today, v_due, v_task;
    end loop;

    if not v_any then
      if v_owner is null then
        return query select 'skipped: no recipient and no platform owner'::text, t.title, null::text, null::text,
                            null::text, v_today, v_due, null::uuid;
      elsif p_dry_run then
        return query select 'would create (fallback: no active recipient)'::text, t.title,
                            'platform owner'::text, null::text, 'fallback'::text, v_today, v_due, null::uuid;
      elsif exists (select 1 from public.task x
                     where x.task_type = 'recurring_task'
                       and x.source_entity_id = v_occ
                       and x.assigned_to = v_owner) then
        return query select 'skipped: already created'::text, t.title, 'platform owner'::text, null::text,
                            'fallback'::text, v_today, v_due, null::uuid;
      else
        v_task := public.recurring_task_insert_copy(
          t, v_occ, v_due, v_owner,
          'Created by recurring task "' || t.title || '" for ' || v_today::text || ' (fallback)', true);
        return query select 'created (fallback: no active recipient)'::text, t.title, 'platform owner'::text,
                            null::text, 'fallback'::text, v_today, v_due, v_task;
      end if;
    end if;

    if not p_dry_run then
      update public.recurring_task_template tt
         set last_created_date = v_today
       where tt.id = t.id;
    end if;
  end loop;
end;
$$;

revoke all on function public.generate_recurring_tasks(boolean, date, boolean) from public, anon, authenticated;

-- Preview: the dry run for the next p_work_days work days from p_from.
-- Signed-in callers must be managers; the SQL editor / cron (no auth.uid()) may call it.
create or replace function public.preview_recurring_tasks(
  p_from           date    default null,
  p_work_days      int     default 10,
  p_include_paused boolean default false)
returns table (
  action           text,
  template_title   text,
  recipient_name   text,
  recipient_email  text,
  recipient_reason text,
  occurrence_date  date,
  due_date         date)
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  d date := public.next_work_day_on_or_after(
              coalesce(p_from, (now() at time zone 'America/Los_Angeles')::date));
  k int  := 0;
begin
  if auth.uid() is not null and not public.can_manage_recurring_tasks() then
    raise exception 'Only an executive director or app manager can preview recurring tasks'
      using errcode = '42501';
  end if;
  while k < least(greatest(coalesce(p_work_days, 10), 1), 60) loop
    return query
      select g.action, g.template_title, g.recipient_name, g.recipient_email, g.recipient_reason,
             g.occurrence_date, g.due_date
        from public.generate_recurring_tasks(true, d, p_include_paused) g;
    k := k + 1;
    d := public.next_work_day_on_or_after(d + 1);
  end loop;
end;
$$;

revoke all on function public.preview_recurring_tasks(date, int, boolean) from public, anon;
grant execute on function public.preview_recurring_tasks(date, int, boolean) to authenticated;

-- Who would receive this template today, and why (for the screen).
create or replace function public.recurring_task_template_recipients(p_template_id uuid)
returns table (user_id uuid, email text, full_name text, reason text)
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
begin
  if not public.can_manage_recurring_tasks() then
    raise exception 'Only an executive director or app manager can manage recurring tasks'
      using errcode = '42501';
  end if;
  return query select * from public.recurring_task_recipients(p_template_id) order by 3;
end;
$$;

revoke all on function public.recurring_task_template_recipients(uuid) from public, anon;
grant execute on function public.recurring_task_template_recipients(uuid) to authenticated;

-- Roles anyone holds today (main or additional), for the template's role picker.
create or replace function public.recurring_task_role_options()
returns table (role text)
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
begin
  if not public.can_manage_recurring_tasks() then
    raise exception 'Only an executive director or app manager can manage recurring tasks'
      using errcode = '42501';
  end if;
  return query
    select distinct x.r
      from (
        select public.normalize_role(fa.assigned_role) as r from public.functional_assignment fa
        union all
        select public.normalize_role(ar)
          from public.functional_assignment fa,
               jsonb_array_elements_text(coalesce(fa.additional_roles, '[]'::jsonb)) ar
      ) x
     where x.r is not null and btrim(x.r) <> ''
     order by 1;
end;
$$;

revoke all on function public.recurring_task_role_options() from public, anon;
grant execute on function public.recurring_task_role_options() to authenticated;

-- ── 9. Reassign today's open task ───────────────────────────────────────────
-- Brings today's occurrence of a template in line with its CURRENT recipient:
-- an open copy (pending / rework) held by someone no longer a recipient moves
-- to a recipient who has no copy; one left over is cancelled; a recipient
-- still without a copy gets one (only while some copy is still open).
-- Submitted / approved / cancelled copies are left alone.
create or replace function public.recurring_task_reassign_today(p_template_id uuid)
returns table (action text, recipient_name text, task_id uuid)
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_today  constant date := (now() at time zone 'America/Los_Angeles')::date;
  v_actor  uuid := auth.uid();
  v_tpl    public.recurring_task_template;
  v_occ    public.recurring_task_occurrence;
  v_new    uuid[];
  v_stale  record;
  v_target uuid;
  v_name   text;
  v_task   uuid;
  v_note   text;
begin
  if not public.can_manage_recurring_tasks() then
    raise exception 'Only an executive director or app manager can reassign recurring tasks'
      using errcode = '42501';
  end if;

  select * into v_tpl from public.recurring_task_template where id = p_template_id;
  if not found then
    raise exception 'Recurring task template not found' using errcode = 'P0002';
  end if;

  select * into v_occ from public.recurring_task_occurrence o
   where o.template_id = p_template_id and o.occurrence_date = v_today
   order by o.created_at desc limit 1;
  if not found then
    return query select 'nothing to reassign: no task was created today for this template'::text, null::text, null::uuid;
    return;
  end if;

  if not exists (select 1 from public.task x
                  where x.task_type = 'recurring_task' and x.source_entity_id = v_occ.id
                    and x.status in ('pending', 'rework')) then
    return query select 'nothing to reassign: today''s task is no longer open'::text, null::text, null::uuid;
    return;
  end if;

  -- Recipients with no copy at all for today's occurrence.
  select coalesce(array_agg(rr.user_id order by rr.full_name), '{}') into v_new
    from public.recurring_task_recipients(p_template_id) rr
   where not exists (select 1 from public.task x
                      where x.task_type = 'recurring_task' and x.source_entity_id = v_occ.id
                        and x.assigned_to = rr.user_id);

  for v_stale in
    select x.id, x.assigned_to, x.status
      from public.task x
     where x.task_type = 'recurring_task' and x.source_entity_id = v_occ.id
       and x.status in ('pending', 'rework')
       and x.assigned_to not in (select rr.user_id from public.recurring_task_recipients(p_template_id) rr)
     order by x.created_at
     for update
  loop
    if array_length(v_new, 1) > 0 then
      v_target := v_new[1];
      v_new := v_new[2:];
      select nullif(btrim(btrim(coalesce(first_name, '')) || ' ' || btrim(coalesce(last_name, ''))), '')
        into v_name from public.user_profile where id = v_target;

      update public.task x
         set assigned_to = v_target, last_activity_at = now()
       where x.id = v_stale.id;
      insert into public.task_event (task_id, event, actor_id, detail)
      values (v_stale.id, 'reassigned', v_actor,
              'Recurring task recipient changed — moved to ' || coalesce(v_name, 'the new recipient'));
      update public.system_alert a set resolved_at = now(), resolved_by = 'recurring_task_reassigned'
       where a.resolved_at is null and a.task_id = v_stale.id;
      insert into public.system_alert (
        alert_type, alert_domain, severity, assigned_to_user_id, title, description, action_url, context_key,
        source_entity_type, source_entity_id, triggered_by_action, escalation_status, task_id, promotable)
      select 'task_assigned', 'task', 'info', v_target::text,
             'New task: ' || x.title || ' (due ' || x.due_date::text || ')', 'Done when: ' || x.acceptance_criteria,
             '/tasks?task=' || x.id::text, 'task_assigned_' || x.id::text || '_' || v_target::text,
             'task', x.id::text, 'recurring_task', 'none', x.id, false
        from public.task x where x.id = v_stale.id;
      return query select 'moved'::text, v_name, v_stale.id;
    else
      v_note := 'Cancelled - no longer a recipient of this recurring task';
      update public.task x
         set status = 'cancelled', closed_at = coalesce(x.closed_at, now()),
             last_activity_at = now(), review_note = v_note
       where x.id = v_stale.id;
      insert into public.task_event (task_id, event, from_status, to_status, actor_id, detail)
      values (v_stale.id, 'cancelled', v_stale.status, 'cancelled', v_actor, v_note);
      update public.system_alert a set resolved_at = now(), resolved_by = 'recurring_task_reassigned'
       where a.resolved_at is null and a.task_id = v_stale.id;
      select nullif(btrim(btrim(coalesce(first_name, '')) || ' ' || btrim(coalesce(last_name, ''))), '')
        into v_name from public.user_profile where id = v_stale.assigned_to;
      return query select 'cancelled'::text, v_name, v_stale.id;
    end if;
  end loop;

  foreach v_target in array v_new loop
    v_task := public.recurring_task_insert_copy(
      v_tpl, v_occ.id, v_occ.due_date, v_target,
      'Added by "reassign today''s open task" on recurring task "' || v_tpl.title || '"', false);
    select nullif(btrim(btrim(coalesce(first_name, '')) || ' ' || btrim(coalesce(last_name, ''))), '')
      into v_name from public.user_profile where id = v_target;
    return query select case when v_task is null then 'skipped: already has a copy' else 'added' end, v_name, v_task;
  end loop;
end;
$$;

revoke all on function public.recurring_task_reassign_today(uuid) from public, anon;
grant execute on function public.recurring_task_reassign_today(uuid) to authenticated;

-- ── 10. First to finish clears it for everyone (shared mode) ────────────────
-- Same pattern as task_close_birthday_report_siblings: when one copy reaches
-- 'approved', every other open copy of the same occurrence closes as approved
-- with a note, one task_event each, and their alerts resolve. Each UPDATE
-- re-checks the status, so a nested firing cannot close or log a copy twice.
create or replace function public.task_close_recurring_task_siblings()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_closer uuid := coalesce(auth.uid(), new.assigned_to);
  v_name   text;
  v_note   text;
  v_now    timestamptz := now();
  v_sib    record;
begin
  if new.task_type is distinct from 'recurring_task' or new.source_entity_id is null then
    return null;
  end if;

  if not exists (select 1
                   from public.recurring_task_occurrence o
                   join public.recurring_task_template t on t.id = o.template_id
                  where o.id = new.source_entity_id and t.mode = 'shared') then
    -- 'each' mode: only the completer's own alerts are finished.
    update public.system_alert a set resolved_at = v_now, resolved_by = 'recurring_task_done'
     where a.resolved_at is null and a.task_id = new.id;
    return null;
  end if;

  select nullif(btrim(btrim(coalesce(up.first_name, '')) || ' ' || btrim(coalesce(up.last_name, ''))), '')
    into v_name from public.user_profile up where up.id = v_closer;
  if v_name is null then
    select nullif(btrim(btrim(coalesce(up.first_name, '')) || ' ' || btrim(coalesce(up.last_name, ''))), '')
      into v_name from public.user_profile up where up.id = new.assigned_to;
  end if;
  v_note := 'Closed automatically - done by ' || coalesce(v_name, 'another assignee') || ' on '
            || to_char(coalesce(new.completed_datetime, new.closed_at, v_now) at time zone 'America/Los_Angeles',
                       'Mon FMDD, FMHH12:MI AM') || ' PT';

  for v_sib in
    select t.id, t.status
      from public.task t
     where t.task_type = 'recurring_task'
       and t.source_entity_id = new.source_entity_id
       and t.id <> new.id
       and t.status in ('pending', 'rework', 'submitted')
     for update
  loop
    update public.task t
       set status           = 'approved',
           reviewed_at      = coalesce(t.reviewed_at, v_now),
           closed_at        = coalesce(t.closed_at, v_now),
           last_activity_at = v_now,
           review_note      = v_note
     where t.id = v_sib.id
       and t.task_type = 'recurring_task'
       and t.source_entity_id = new.source_entity_id
       and t.status in ('pending', 'rework', 'submitted');
    if not found then
      continue;
    end if;

    insert into public.task_event (task_id, event, from_status, to_status, actor_id, detail)
    values (v_sib.id, 'approved', v_sib.status, 'approved', v_closer, v_note);

    update public.system_alert a
       set resolved_at = v_now, resolved_by = 'recurring_task_sibling_close'
     where a.resolved_at is null
       and ((a.source_entity_type = 'task' and a.source_entity_id = v_sib.id::text) or a.task_id = v_sib.id);
  end loop;

  update public.system_alert a
     set resolved_at = v_now, resolved_by = 'recurring_task_done'
   where a.resolved_at is null
     and ((a.source_entity_type = 'task' and a.source_entity_id = new.id::text) or a.task_id = new.id);

  return null;
end;
$$;

create or replace trigger trg_task_close_recurring_task_siblings
  after update of status on public.task
  for each row
  when (new.task_type = 'recurring_task'
        and new.status = 'approved'
        and old.status is distinct from 'approved')
  execute function public.task_close_recurring_task_siblings();

-- ── 11. Seed templates (all PAUSED) ─────────────────────────────────────────
-- Esther = the login tikotikocaesther@gmail.com. A missing login inserts
-- nothing for that template (insert … select), it never fails the migration.
insert into public.recurring_task_template
  (title, instructions, recipient_kind, recipient_user_id, mode, cadence, weekday, due_work_days,
   task_department, is_paused, created_by)
select v.title, v.instructions, 'person', e.id, 'shared', v.cadence, v.weekday, v.due,
       v.dept, true, public.recurring_task_platform_owner()
  from (values
    (1, 'Run and send time reports to the homes',
        'Run the time reports and send them to each home.',
        'work_day', null::int, 0, null::text),
    (2, 'Update holds and returns from home messages',
        'Check all Teams messages from the homes for residents leaving or returning, then mark those residents On Hold or Returned.',
        'work_day', null, 0, null),
    (3, 'Daily office cleaning',
        'Clean all doors, clean the kitchen, take out all trash, straighten the conference room, prepare the lobby, and restock pads in the ladies'' restroom.',
        'work_day', null, 0, 'office'),
    (4, 'Order office and kitchen replenishments',
        'Order office and kitchen replenishments.',
        'weekly', 2, 0, null),
    (5, 'Monthly deep clean',
        'Deep clean the kitchen; sweep and mop the kitchen and executive-office floors; clean all windows; spot-check and clean walls and furniture; wipe all surfaces; sanitize every touch point (light switches, doorknobs, handles, microwave, coffee pots, cabinet doors, countertops) with cleansing wipes.',
        'monthly_first_work_day', null, 5, null)
  ) as v(ord, title, instructions, cadence, weekday, due, dept)
  join public.user_profile e on lower(e.email) = 'tikotikocaesther@gmail.com'
 order by v.ord;

insert into public.recurring_task_template
  (title, instructions, recipient_kind, recipient_role, include_backups, mode, cadence, weekday, due_work_days,
   is_paused, created_by)
select v.title, v.instructions, 'role', v.role, true, 'shared', v.cadence, v.weekday, v.due,
       true, public.recurring_task_platform_owner()
  from (values
    (6, 'Send SBAs to the homes and follow up on unsigned ones',
        'Send SBAs to the homes and follow up on any that are still unsigned.',
        'resident_services_coordinator', 'work_day', null::int, 0),
    (7, 'Weekly insurance check',
        'Complete this week''s insurance verification on the Weekly Insurance Check page (/weekly-insurance-check).',
        'resident_services_coordinator', 'weekly', 1, 4),
    (8, 'Check the payment box',
        'Collect the payments residents'' admins drop in the black box on the wall by the main door, and post them.',
        'accounting_manager', 'work_day', null, 0)
  ) as v(ord, title, instructions, role, cadence, weekday, due)
 order by v.ord;

-- ── 12. The daily job, registered INACTIVE ──────────────────────────────────
-- 14:07 UTC Mon–Fri = 07:07 PDT / 06:07 PST, always the same Pacific weekday,
-- before the 15:50 UTC send-alert-task-emails digest. The function itself
-- skips holidays (Pacific date).
do $$
declare
  v_jobid bigint;
begin
  if not exists (select 1 from pg_extension where extname = 'pg_cron') then
    raise notice 'pg_cron is not installed here — recurring-tasks-daily not scheduled';
    return;
  end if;
  if exists (select 1 from cron.job where jobname = 'recurring-tasks-daily') then
    perform cron.unschedule('recurring-tasks-daily');
  end if;
  v_jobid := cron.schedule('recurring-tasks-daily', '7 14 * * 1-5',
                           'select public.generate_recurring_tasks(false);');
  perform cron.alter_job(v_jobid, active := false);
end $$;
