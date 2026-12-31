-- Caregiver onboarding and training (owner request 2026-12-29), part 1: data, rules, tasks (OFF), and who may see a staff name.
--
-- OWNER RULES (Troy, 2026-12-29):
--   * ASSOCIATION is per HOME: the first time a person is scheduled at a home, a Team Lead gets a task to complete the association.
--   * HEALTH SCREEN / TB TEST and the 40-HOUR initial training are per LLC (company): the first time a person is scheduled at an LLC
--     they have never worked at, the overseer of that home gets TWO separate tasks (health screen + TB test; training hours).
--   * 40 hours = the first 20 BEFORE the first shift at that LLC, the next 20 within 4 weeks of the hire date (first shift at the LLC).
--     Every year after that, a 20-hour renewal per LLC. Plan-of-correction (POC) trainings are as needed (next PR).
--   * The overseer records hours in the staff profile; trainer = certified administrator (or LIC 308 authorized representative).
--   * An overseer sees a staff NAME only if the person is on the schedule at one of her homes in the last 30 days or next 30 days,
--     or is officially tied to the home (assigned / active role row / completed association).
--
--   * Home Directors and Team Leads (compliance managers) never show on a home's staff list or get staff onboarding tasks there, unless they are
--     licensee, caregiver or administrator on record at that home (owner rule 2026-12-29). Uses the helpers staff_shown_on_home_list /
--     staff_is_home_leader from 20261230101500_home_staff_leader_rule.sql (this file is stamped after it so they exist when it runs).
-- SAFETY: every new table is RLS-on with no client grant; every function is SECURITY DEFINER with PUBLIC and anon revoked.
-- The task generator is OFF: overseer_rule 'staff_onboarding_enabled' is seeded false (on conflict do nothing) and its cron job is
-- registered INACTIVE. A real run only creates records/tasks for people with NO earlier shift at that home / LLC before the
-- 30-day window, so staff who already work here are never flooded (they show as "no record on file" for the overseer).
-- Rollback: supabase/rollbacks/20261230125000_rollback_staff_onboarding_training.sql
set local lock_timeout = '3s';

-- ── 1. the rules in ONE place (JS twin: src/lib/staffTraining.js, drift-tested) ─────────────────────────────────────
create or replace function public.staff_training_rule(p_key text)
returns numeric
language sql
immutable
set search_path = public, pg_temp
as $$
  select case p_key
           when 'initial_total_hours'   then 40::numeric
           when 'first_block_hours'     then 20::numeric
           when 'second_block_days'     then 28::numeric   -- next 20 hours within 4 weeks of the hire date
           when 'renewal_hours'         then 20::numeric
           when 'renewal_months'        then 12::numeric
           when 'window_days'           then 30::numeric   -- overseer name window, back and forward
         end
$$;
revoke all on function public.staff_training_rule(text) from public, anon;
grant execute on function public.staff_training_rule(text) to authenticated, service_role;

create or replace function public.staff_onboarding_enabled()
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select coalesce((select r.value in ('true'::jsonb, '"true"'::jsonb)
                     from public.overseer_rule r where r.key = 'staff_onboarding_enabled'), false)
$$;
revoke all on function public.staff_onboarding_enabled() from public, anon;
grant execute on function public.staff_onboarding_enabled() to authenticated, service_role;

insert into public.overseer_rule (key, value, note)
values ('staff_onboarding_enabled', 'false'::jsonb,
        'Staff onboarding tasks (home association, health screen / TB test, 40-hour training). OFF until the owner turns it on.')
on conflict (key) do nothing;

-- ── 2. tables ────────────────────────────────────────────────────────────────────────────────────────────────────
-- Hiring record: what licensing asks about a caregiver. One row per person.
create table if not exists public.staff_hiring_record (
  staff_id              uuid primary key references public.staff(id) on delete cascade,
  home_address          text,
  referred_by           text,
  last_employer         text,
  last_employer_note    text,
  interviewed_on        date,
  fingerprinted_on      date,
  background_cleared_on date,
  cpr_first_aid_on      date,
  id_copy_in_crm        boolean not null default false,
  id_copy_in_binder     boolean not null default false,
  ach_form_signed       boolean not null default false,
  lic501_on_file        boolean not null default false,
  lic501_on             date,
  updated_by            uuid,
  updated_at            timestamptz not null default now(),
  created_at            timestamptz not null default now()
);

-- Association: per person per HOME.
create table if not exists public.staff_home_association (
  id            uuid primary key default gen_random_uuid(),
  staff_id      uuid not null references public.staff(id) on delete cascade,
  facility_id   uuid not null references public.facility(id) on delete cascade,
  status        text not null default 'needed' check (status in ('needed', 'completed')),
  origin        text not null default 'new_assignment' check (origin in ('new_assignment', 'manual')),
  first_seen_on date,
  completed_on  date,
  completed_by  uuid,
  note          text,
  created_at    timestamptz not null default now(),
  unique (staff_id, facility_id)
);

-- Health screen / TB test / initial training: per person per LLC.
create table if not exists public.staff_llc_onboarding (
  id                    uuid primary key default gen_random_uuid(),
  staff_id              uuid not null references public.staff(id) on delete cascade,
  llc_id                text not null,
  first_facility_id     uuid references public.facility(id) on delete set null,
  hire_on               date,                 -- first shift at this LLC (the clock for the "next 20 hours within 4 weeks")
  health_screen_on      date,
  tb_test_on            date,
  initial_started_on    date,
  first_block_done_on   date,                 -- first 20 hours complete
  initial_completed_on  date,                 -- all 40 hours complete
  renewal_anchor_on     date,                 -- date the last training cycle completed; next renewal due 12 months later
  created_at            timestamptz not null default now(),
  unique (staff_id, llc_id)
);

-- Hours entered by the overseer (or leadership). Voided, never deleted.
create table if not exists public.staff_training_entry (
  id                uuid primary key default gen_random_uuid(),
  staff_id          uuid not null references public.staff(id) on delete cascade,
  llc_id            text not null,
  kind              text not null check (kind in ('initial_40', 'renewal_20', 'poc')),
  module_key        text,
  entry_date        date not null,
  hours             numeric(5, 2) not null check (hours > 0 and hours <= 24),
  trainer_name      text not null,
  trainer_basis     text not null default 'certified_administrator'
                    check (trainer_basis in ('certified_administrator', 'lic308_authorized_rep')),
  facility_id       uuid references public.facility(id) on delete set null,
  notes             text,
  voided_at         timestamptz,
  void_reason       text,
  created_by        uuid,
  created_at        timestamptz not null default now()
);
create index if not exists staff_training_entry_person_idx on public.staff_training_entry (staff_id, llc_id) where voided_at is null;

-- The module list (from the owner's 40-hour manual, 2026-12-29). Hours printed there add to 36, so an "other" line exists.
create table if not exists public.training_module (
  module_key text primary key,
  kind       text not null check (kind in ('initial_40', 'renewal_20')),
  title      text not null,
  hours      numeric(5, 2) not null,
  sort_order int not null,
  block      text not null default 'any' check (block in ('any', 'first', 'second'))  -- 'second' = counts only toward the next 20 (within 4 weeks)
);
insert into public.training_module (module_key, kind, title, hours, sort_order) values
  ('m01', 'initial_40', 'Welcome, Mission, Vision & Orientation', 1, 1),
  ('m02', 'initial_40', 'Resident & Staff Rights', 3, 2),
  ('m03', 'initial_40', 'Emergency Procedures & First Aid', 6, 3),
  ('m04', 'initial_40', 'Documentation & State Forms', 6, 4),
  ('m05', 'initial_40', 'Dementia Care', 3, 5),
  ('m06', 'initial_40', 'Personal Care Techniques', 5, 6),
  ('m07', 'initial_40', 'Postural Supports & Transfers', 3, 7),
  ('m08', 'initial_40', 'Restricted Conditions', 4, 8),
  ('m09', 'initial_40', 'Hospice Care', 2, 9),
  ('m10', 'initial_40', 'Alzheimer''s, Psychosocial Care & Special Needs', 3, 10),
  ('m99', 'initial_40', 'Other initial training (hours not assigned to a module)', 4, 99),
  ('r01', 'renewal_20', 'Annual renewal training', 20, 1)
on conflict (module_key) do nothing;
-- The first-half manual (6-bed, homes under 15 beds; owner upload 2026-12-29): 6 + 4 + 6 + 4 = 20 hours before the first shift.
insert into public.training_module (module_key, kind, title, hours, sort_order, block) values
  ('p1', 'initial_40', 'Dementia Care, initial (pre-service)', 6, 11, 'first'),
  ('p2', 'initial_40', 'Physical Limitations, Psychosocial Needs, Mandated Reporting (pre-service)', 4, 12, 'first'),
  ('p3', 'initial_40', 'Personal Care (pre-service)', 6, 13, 'first'),
  ('p4', 'initial_40', 'Competency & Post-Test (pre-service)', 4, 14, 'first')
on conflict (module_key) do nothing;
-- The second-half manual (6-bed, one-staff edition; owner upload 2026-12-29): 8 + 8 + 4 = 20 hours within the first 4 weeks.
insert into public.training_module (module_key, kind, title, hours, sort_order, block) values
  ('b2-01', 'initial_40', 'Advanced Dementia Care (within first 4 weeks)', 8, 21, 'second'),
  ('b2-02', 'initial_40', 'Medication Training, additional (within first 4 weeks)', 8, 22, 'second'),
  ('b2-03', 'initial_40', 'Documentation, Observation & Reporting (within first 4 weeks)', 4, 23, 'second')
on conflict (module_key) do nothing;

alter table public.staff_hiring_record     enable row level security;
alter table public.staff_home_association  enable row level security;
alter table public.staff_llc_onboarding    enable row level security;
alter table public.staff_training_entry    enable row level security;
alter table public.training_module         enable row level security;
revoke all on public.staff_hiring_record, public.staff_home_association, public.staff_llc_onboarding,
              public.staff_training_entry, public.training_module from public, anon, authenticated;

-- ── 3. who may see / write ───────────────────────────────────────────────────────────────────────────────────────
-- True when the signed-in overseer may see this person: on the schedule at one of her homes within 30 days back / 30 forward,
-- or officially tied to one of her homes (assigned home, active role row, completed association).
create or replace function public.staff_onboarding_overseer_sees(p_staff uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select public.overseer__is_overseer()
     and (not public.staff_is_home_leader(p_staff)
          or exists (select 1 from unnest(public.overseer_schedule_homes()) h(fid) where public.staff_shown_on_home_list(p_staff, h.fid)))
     and (
       exists (select 1 from public.schedule_assignment sa
                where sa.staff_id = p_staff
                  and sa.facility_id = any (public.overseer_schedule_homes())
                  and sa.service_date between (now() at time zone 'America/Los_Angeles')::date - 30
                                          and (now() at time zone 'America/Los_Angeles')::date + 30
                  and coalesce(sa.status, '') not in ('cancelled', 'canceled'))
       or exists (select 1 from public.staff s
                   where s.id = p_staff and s.assigned_facility_id = any (public.overseer_schedule_homes()))
       or exists (select 1 from public.staff_role_assignment r
                   where r.staff_id = p_staff and r.status = 'active'
                     and r.facility_id = any (public.overseer_schedule_homes()))
       or exists (select 1 from public.staff_home_association a
                   where a.staff_id = p_staff and a.status = 'completed'
                     and a.facility_id = any (public.overseer_schedule_homes()))
     )
$$;
revoke all on function public.staff_onboarding_overseer_sees(uuid) from public, anon;
grant execute on function public.staff_onboarding_overseer_sees(uuid) to authenticated, service_role;

create or replace function public.staff_onboarding_can_see(p_staff uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select coalesce(public.can_use_staff_files(), false) or public.staff_onboarding_overseer_sees(p_staff)
$$;
revoke all on function public.staff_onboarding_can_see(uuid) from public, anon;
grant execute on function public.staff_onboarding_can_see(uuid) to authenticated, service_role;

-- the LLCs an overseer works in (through her homes)
create or replace function public.staff_onboarding_llc_ok(p_llc text)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select coalesce(public.can_use_staff_files(), false)
      or (public.overseer__is_overseer()
          and exists (select 1 from public.facility f
                       where f.llc_id = p_llc and f.id = any (public.overseer_schedule_homes())))
$$;
revoke all on function public.staff_onboarding_llc_ok(text) from public, anon;
grant execute on function public.staff_onboarding_llc_ok(text) to authenticated, service_role;

-- ── 4. tasks ─────────────────────────────────────────────────────────────────────────────────────────────────────
create or replace function public.staff_onboarding_recipients(p_facility uuid, p_kind text)
returns table (user_id uuid, routed_as text)
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
begin
  if p_kind = 'overseer' then
    return query
      select distinct up.id, 'overseer'::text
        from public.user_profile up
       where coalesce(up.is_active, false)
         and not coalesce(up.exclude_from_task_assignment, false)
         and exists (select 1 from public.functional_assignment fa
                      where lower(fa.user_email) = lower(up.email)
                        and public.normalize_role(fa.assigned_role) = 'home_overseer')
         and p_facility in (select public.overseer__own_homes_of(up.id));
    if found then return; end if;
  end if;
  return query
    select distinct up.id, 'team_lead'::text
      from public.user_profile up
      join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
     where coalesce(up.is_active, false)
       and not coalesce(up.exclude_from_task_assignment, false)
       and public.normalize_role(fa.assigned_role) = 'compliance_manager';
  if found then return; end if;
  return query
    select up.id, 'app_manager'::text
      from public.user_profile up
      join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
     where coalesce(up.is_active, false) and public.normalize_role(fa.assigned_role) = 'app_manager'
     order by up.created_at limit 1;
end;
$$;
revoke all on function public.staff_onboarding_recipients(uuid, text) from public, anon, authenticated;
grant execute on function public.staff_onboarding_recipients(uuid, text) to service_role;

create unique index if not exists uq_task_staff_onboarding_once
  on public.task (source_entity_id, assigned_to, task_type)
  where task_type in ('staff_home_association', 'staff_health_screen_tb', 'staff_training_first20', 'staff_training_next20');

-- make one task per recipient; returns how many were created
create or replace function public.staff_onboarding_make_task(
  p_type text, p_source uuid, p_facility uuid, p_kind text, p_title text, p_desc text, p_criteria text, p_due date)
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  rcp record;
  v_by uuid;
  v_task uuid;
  n integer := 0;
begin
  select up.id into v_by
    from public.user_profile up
    join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
   where public.normalize_role(fa.assigned_role) = 'app_manager' and coalesce(up.is_active, false)
   order by up.created_at limit 1;
  for rcp in select * from public.staff_onboarding_recipients(p_facility, p_kind) loop
    v_task := null;
    insert into public.task (title, description, acceptance_criteria, due_date, priority, source, task_type,
                             assigned_to, assigned_by, reviewer_id, status, source_entity_type, source_entity_id,
                             facility_id, last_activity_at)
    values (p_title, p_desc, p_criteria, p_due, 'normal', 'auto', p_type,
            rcp.user_id, coalesce(v_by, rcp.user_id), null, 'pending', 'staff_onboarding', p_source, p_facility, now())
    on conflict do nothing
    returning id into v_task;
    if v_task is not null then
      insert into public.task_event (task_id, event, from_status, to_status, actor_id, detail)
      values (v_task, 'created', null, 'pending', null, 'Staff onboarding task (' || rcp.routed_as || ')');
      n := n + 1;
    end if;
  end loop;
  return n;
end;
$$;
revoke all on function public.staff_onboarding_make_task(text, uuid, uuid, text, text, text, text, date) from public, anon, authenticated;
grant execute on function public.staff_onboarding_make_task(text, uuid, uuid, text, text, text, text, date) to service_role;

-- close every open task of one type for one source (approved, with an event)
create or replace function public.staff_onboarding_close_tasks(p_type text, p_source uuid, p_detail text)
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  t record;
  n integer := 0;
begin
  for t in select k.id, k.status from public.task k
            where k.task_type = p_type and k.source_entity_id = p_source and k.status in ('pending', 'rework', 'submitted')
              for update loop
    update public.task set status = 'approved', closed_at = now(), reviewed_at = now(), last_activity_at = now() where id = t.id;
    insert into public.task_event (task_id, event, from_status, to_status, actor_id, detail)
    values (t.id, 'approved', t.status, 'approved', null, p_detail);
    n := n + 1;
  end loop;
  return n;
end;
$$;
revoke all on function public.staff_onboarding_close_tasks(text, uuid, text) from public, anon, authenticated;
grant execute on function public.staff_onboarding_close_tasks(text, uuid, text) to service_role;

-- is this task's job done? (the guard asks)
create or replace function public.staff_onboarding_task_satisfied(p_type text, p_source uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select case p_type
    when 'staff_home_association' then coalesce((select a.status = 'completed' from public.staff_home_association a where a.id = p_source), true)
    when 'staff_health_screen_tb' then coalesce((select o.health_screen_on is not null and o.tb_test_on is not null
                                                   from public.staff_llc_onboarding o where o.id = p_source), true)
    when 'staff_training_first20'  then coalesce((select o.first_block_done_on is not null from public.staff_llc_onboarding o where o.id = p_source), true)
    when 'staff_training_next20'   then coalesce((select o.initial_completed_on is not null from public.staff_llc_onboarding o where o.id = p_source), true)
    else true end
$$;
revoke all on function public.staff_onboarding_task_satisfied(text, uuid) from public, anon;
grant execute on function public.staff_onboarding_task_satisfied(text, uuid) to authenticated, service_role;

create or replace function public.task_staff_onboarding_guard()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  if current_user <> 'authenticated' then
    return new;
  end if;
  if tg_op = 'INSERT' then
    raise exception 'Staff onboarding tasks are created by the CRM.' using errcode = '42501';
  end if;
  if new.status is distinct from old.status then
    if new.status in ('submitted', 'approved')
       and not public.staff_onboarding_task_satisfied(new.task_type, new.source_entity_id) then
      raise exception 'Record it in the staff profile (Onboarding and Training tab). This task closes by itself when it is saved.'
        using errcode = '42501';
    end if;
    if new.status = 'cancelled' and not public.is_exec() then
      raise exception 'Only an administrator can cancel a staff onboarding task.' using errcode = '42501';
    end if;
  end if;
  if new.source_entity_id is distinct from old.source_entity_id or new.task_type is distinct from old.task_type
     or new.facility_id is distinct from old.facility_id then
    raise exception 'A staff onboarding task cannot be re-linked.' using errcode = '42501';
  end if;
  return new;
end;
$$;
revoke all on function public.task_staff_onboarding_guard() from public, anon;

drop trigger if exists trg_task_staff_onboarding_guard_ins on public.task;
create trigger trg_task_staff_onboarding_guard_ins before insert on public.task
  for each row when (new.task_type in ('staff_home_association', 'staff_health_screen_tb', 'staff_training_first20', 'staff_training_next20'))
  execute function public.task_staff_onboarding_guard();
drop trigger if exists trg_task_staff_onboarding_guard_upd on public.task;
create trigger trg_task_staff_onboarding_guard_upd before update on public.task
  for each row when (old.task_type in ('staff_home_association', 'staff_health_screen_tb', 'staff_training_first20', 'staff_training_next20'))
  execute function public.task_staff_onboarding_guard();

-- ── 5. recompute hours -> milestones -> tasks ────────────────────────────────────────────────────────────────────
create or replace function public.staff_onboarding_recompute(p_staff uuid, p_llc text)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  o public.staff_llc_onboarding%rowtype;
  v_hours numeric;
  v_first numeric;
  v_done_on date;
  v_name text;
  v_home text;
  v_today date := (now() at time zone 'America/Los_Angeles')::date;
  v_ren numeric;
  v_ren_on date;
begin
  select * into o from public.staff_llc_onboarding where staff_id = p_staff and llc_id = p_llc for update;
  if not found then
    insert into public.staff_llc_onboarding (staff_id, llc_id) values (p_staff, p_llc)
    on conflict (staff_id, llc_id) do nothing;
    select * into o from public.staff_llc_onboarding where staff_id = p_staff and llc_id = p_llc for update;
  end if;

  select coalesce(sum(e.hours), 0), min(e.entry_date) into v_hours, v_done_on
    from public.staff_training_entry e
   where e.staff_id = p_staff and e.llc_id = p_llc and e.kind = 'initial_40' and e.voided_at is null;
  -- hours that may count toward the FIRST 20 (before the first shift): everything except the second-half modules
  select coalesce(sum(e.hours), 0) into v_first
    from public.staff_training_entry e
    left join public.training_module m on m.module_key = e.module_key
   where e.staff_id = p_staff and e.llc_id = p_llc and e.kind = 'initial_40' and e.voided_at is null
     and coalesce(m.block, 'any') <> 'second';
  update public.staff_llc_onboarding set initial_started_on = v_done_on where id = o.id and initial_started_on is distinct from v_done_on;

  select btrim(coalesce(s.first_name, '') || ' ' || coalesce(s.last_name, '')) into v_name from public.staff s where s.id = p_staff;
  select coalesce('#' || nullif(btrim(f.home_number::text), '') || ' ', '') || coalesce(f.name, 'the home')
    into v_home from public.facility f where f.id = o.first_facility_id;

  -- first 20 hours
  if v_first >= public.staff_training_rule('first_block_hours') and o.first_block_done_on is null then
    select e.entry_date into v_done_on from (
      select e2.entry_date, sum(e2.hours) over (order by e2.entry_date, e2.created_at) run
        from public.staff_training_entry e2
        left join public.training_module m2 on m2.module_key = e2.module_key
       where e2.staff_id = p_staff and e2.llc_id = p_llc and e2.kind = 'initial_40' and e2.voided_at is null
         and coalesce(m2.block, 'any') <> 'second') e
     where e.run >= public.staff_training_rule('first_block_hours') order by e.entry_date limit 1;
    update public.staff_llc_onboarding set first_block_done_on = v_done_on where id = o.id;
    perform public.staff_onboarding_close_tasks('staff_training_first20', o.id, 'First 20 training hours recorded');
    if v_hours < public.staff_training_rule('initial_total_hours') and o.first_facility_id is not null then
      perform public.staff_onboarding_make_task('staff_training_next20', o.id, o.first_facility_id, 'overseer',
        'Next 20 training hours - ' || coalesce(v_name, 'caregiver'),
        coalesce(v_name, 'This caregiver') || ' finished the first 20 hours of initial training. The remaining 20 hours must be done in person within 4 weeks of the hire date'
          || coalesce(' (' || to_char(o.hire_on, 'Mon DD, YYYY') || ')', '') || '. Enter the hours in the staff profile > Onboarding and Training.',
        'Total initial training hours reach 40 in the staff profile. This task closes by itself when they do.',
        greatest(coalesce(o.hire_on, v_today) + public.staff_training_rule('second_block_days')::int, v_today));
    end if;
  end if;

  -- all 40 hours
  if v_hours >= public.staff_training_rule('initial_total_hours') and o.initial_completed_on is null then
    select e.entry_date into v_done_on from (
      select e2.entry_date, sum(e2.hours) over (order by e2.entry_date, e2.created_at) run
        from public.staff_training_entry e2
       where e2.staff_id = p_staff and e2.llc_id = p_llc and e2.kind = 'initial_40' and e2.voided_at is null) e
     where e.run >= public.staff_training_rule('initial_total_hours') order by e.entry_date limit 1;
    update public.staff_llc_onboarding
       set initial_completed_on = v_done_on,
           first_block_done_on = coalesce(first_block_done_on, v_done_on),
           renewal_anchor_on = coalesce(renewal_anchor_on, v_done_on)
     where id = o.id;
    perform public.staff_onboarding_close_tasks('staff_training_first20', o.id, '40 training hours recorded');
    perform public.staff_onboarding_close_tasks('staff_training_next20', o.id, '40 training hours recorded');
  end if;

  -- yearly renewal: hours since the anchor reaching 20 start a new cycle
  select * into o from public.staff_llc_onboarding where id = o.id;
  if o.renewal_anchor_on is not null then
    select coalesce(sum(e.hours), 0) into v_ren
      from public.staff_training_entry e
     where e.staff_id = p_staff and e.llc_id = p_llc and e.kind = 'renewal_20' and e.voided_at is null and e.entry_date > o.renewal_anchor_on;
    if v_ren >= public.staff_training_rule('renewal_hours') then
      select e.entry_date into v_ren_on from (
        select e2.entry_date, sum(e2.hours) over (order by e2.entry_date, e2.created_at) run
          from public.staff_training_entry e2
         where e2.staff_id = p_staff and e2.llc_id = p_llc and e2.kind = 'renewal_20' and e2.voided_at is null
           and e2.entry_date > o.renewal_anchor_on) e
       where e.run >= public.staff_training_rule('renewal_hours') order by e.entry_date limit 1;
      update public.staff_llc_onboarding set renewal_anchor_on = v_ren_on where id = o.id;
    end if;
  end if;
end;
$$;
revoke all on function public.staff_onboarding_recompute(uuid, text) from public, anon, authenticated;
grant execute on function public.staff_onboarding_recompute(uuid, text) to service_role;

-- ── 6. the generator (OFF; dry run by default) ───────────────────────────────────────────────────────────────────
-- A pair is NEW only when the person has no non-cancelled shift at that home (association) / that LLC (health + training)
-- BEFORE the 30-day window. People who already work here are left alone.
create or replace function public.staff_onboarding_sync(p_dry_run boolean default true, p_today date default null)
returns table (action text, staff_id uuid, facility_id uuid, llc_id text, detail text)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
#variable_conflict use_column
declare
  v_today date := coalesce(p_today, (now() at time zone 'America/Los_Angeles')::date);
  v_from date := coalesce(p_today, (now() at time zone 'America/Los_Angeles')::date) - 30;
  v_to date := coalesce(p_today, (now() at time zone 'America/Los_Angeles')::date) + 30;
  r record;
  v_id uuid;
  v_first date;
  v_name text;
  v_home text;
  v_n int;
begin
  if not p_dry_run and not public.staff_onboarding_enabled() then
    return query select 'skipped'::text, null::uuid, null::uuid, null::text, 'overseer_rule staff_onboarding_enabled is false'::text;
    return;
  end if;

  -- (a) association: per person per home
  for r in
    select w.staff_id as sid, w.facility_id as fid, w.first_in_window
      from (select sa.staff_id, sa.facility_id, min(sa.service_date) first_in_window
              from public.schedule_assignment sa
              join public.facility f on f.id = sa.facility_id and f.status = 'active' and coalesce(f.facility_type, 'main') = 'main'
              join public.staff s on s.id = sa.staff_id and s.status = 'active'
             where sa.service_date between v_from and v_to and coalesce(sa.status, '') not in ('cancelled', 'canceled')
               and public.staff_shown_on_home_list(sa.staff_id, sa.facility_id)  -- Home Directors / Team Leads never get home staff tasks (owner rule 2026-12-29)
             group by sa.staff_id, sa.facility_id) w
     where not exists (select 1 from public.staff_home_association a where a.staff_id = w.staff_id and a.facility_id = w.facility_id)
       and not exists (select 1 from public.schedule_assignment p
                        where p.staff_id = w.staff_id and p.facility_id = w.facility_id and p.service_date < v_from
                          and coalesce(p.status, '') not in ('cancelled', 'canceled'))
     order by 1, 2
  loop
    if p_dry_run then
      return query select 'would create association'::text, r.sid, r.fid, null::text, null::text;
      continue;
    end if;
    insert into public.staff_home_association (staff_id, facility_id, status, origin, first_seen_on)
    values (r.sid, r.fid, 'needed', 'new_assignment', r.first_in_window)
    on conflict (staff_id, facility_id) do nothing
    returning id into v_id;
    if v_id is null then continue; end if;
    select btrim(s.first_name || ' ' || s.last_name) into v_name from public.staff s where s.id = r.sid;
    select coalesce('#' || nullif(btrim(f.home_number::text), '') || ' ', '') || f.name into v_home from public.facility f where f.id = r.fid;
    v_n := public.staff_onboarding_make_task('staff_home_association', v_id, r.fid, 'team_lead',
      'New association needed - ' || v_name || ' at ' || v_home,
      v_name || ' is scheduled at ' || v_home || ' for the first time (first shift ' || to_char(r.first_in_window, 'Mon DD, YYYY')
        || '). Every new home needs a new association. Complete it and record the date on the home''s Staff Association tab or in the staff profile (Onboarding and Training).',
      'The association date is saved. This task closes by itself when it is.',
      greatest(r.first_in_window - 1, v_today));
    return query select 'created association'::text, r.sid, r.fid, null::text, v_n::text || ' task(s)';
  end loop;

  -- (b) LLC: health screen / TB test and initial training
  for r in
    select w.staff_id as sid, w.llc_id as lid, w.first_in_window,
           (array_agg(w.facility_id order by w.first_in_window))[1] as fid
      from (select sa.staff_id, f.llc_id, sa.facility_id, min(sa.service_date) first_in_window
              from public.schedule_assignment sa
              join public.facility f on f.id = sa.facility_id and f.status = 'active' and coalesce(f.facility_type, 'main') = 'main'
              join public.staff s on s.id = sa.staff_id and s.status = 'active'
             where sa.service_date between v_from and v_to and coalesce(sa.status, '') not in ('cancelled', 'canceled')
               and public.staff_shown_on_home_list(sa.staff_id, sa.facility_id)
             group by sa.staff_id, f.llc_id, sa.facility_id) w
     where not exists (select 1 from public.staff_llc_onboarding o where o.staff_id = w.staff_id and o.llc_id = w.llc_id)
       and not exists (select 1 from public.schedule_assignment p join public.facility pf on pf.id = p.facility_id
                        where p.staff_id = w.staff_id and pf.llc_id = w.llc_id and p.service_date < v_from
                          and coalesce(p.status, '') not in ('cancelled', 'canceled'))
     group by w.staff_id, w.llc_id, w.first_in_window
     order by 1, 2
  loop
    if p_dry_run then
      return query select 'would create LLC onboarding (health+TB and training tasks)'::text, r.sid, r.fid, r.lid, null::text;
      continue;
    end if;
    insert into public.staff_llc_onboarding (staff_id, llc_id, first_facility_id, hire_on)
    values (r.sid, r.lid, r.fid, r.first_in_window)
    on conflict (staff_id, llc_id) do nothing
    returning id into v_id;
    if v_id is null then continue; end if;
    select btrim(s.first_name || ' ' || s.last_name) into v_name from public.staff s where s.id = r.sid;
    select coalesce('#' || nullif(btrim(f.home_number::text), '') || ' ', '') || f.name into v_home from public.facility f where f.id = r.fid;
    v_n := public.staff_onboarding_make_task('staff_health_screen_tb', v_id, r.fid, 'overseer',
      'Health screening and TB test - ' || v_name,
      v_name || ' is working at a new company for the first time (' || v_home || ', first shift ' || to_char(r.first_in_window, 'Mon DD, YYYY')
        || '). Health screening and a TB test are required for each company. Record both dates in the staff profile (Onboarding and Training).',
      'Both the health screening date and the TB test date are saved. This task closes by itself when they are.',
      greatest(r.first_in_window - 1, v_today));
    v_n := v_n + public.staff_onboarding_make_task('staff_training_first20', v_id, r.fid, 'overseer',
      'First 20 training hours - ' || v_name,
      v_name || ' is new to this company (' || v_home || ', first shift ' || to_char(r.first_in_window, 'Mon DD, YYYY')
        || '). The first 20 of the 40 initial training hours must be done in person BEFORE the first shift; the next 20 within 4 weeks of the hire date. '
        || 'The trainer must be a certified administrator. Enter the hours in the staff profile > Onboarding and Training.',
      '20 initial training hours are saved in the staff profile. This task closes by itself when they are.',
      greatest(r.first_in_window - 1, v_today));
    return query select 'created LLC onboarding'::text, r.sid, r.fid, r.lid, v_n::text || ' task(s)';
  end loop;
end;
$$;
revoke all on function public.staff_onboarding_sync(boolean, date) from public, anon, authenticated;
grant execute on function public.staff_onboarding_sync(boolean, date) to service_role;

-- the board prompt asks this: has this person worked at this home's LLC before, and how many initial hours are recorded?
create or replace function public.staff_llc_training_status(p_staff uuid, p_facility uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_llc text;
  v_hours numeric;
  v_prior boolean;
  v_row public.staff_llc_onboarding%rowtype;
begin
  if not (public.staff_onboarding_can_see(p_staff) or public.overseer__is_overseer() or public.can_use_staff_files()) then
    raise exception 'Not allowed.' using errcode = '42501';
  end if;
  select f.llc_id into v_llc from public.facility f where f.id = p_facility;
  if v_llc is null then return jsonb_build_object('known', false); end if;
  select coalesce(sum(e.hours), 0) into v_hours from public.staff_training_entry e
   where e.staff_id = p_staff and e.llc_id = v_llc and e.kind = 'initial_40' and e.voided_at is null;
  select exists (select 1 from public.schedule_assignment p join public.facility pf on pf.id = p.facility_id
                  where p.staff_id = p_staff and pf.llc_id = v_llc
                    and p.service_date < (now() at time zone 'America/Los_Angeles')::date
                    and coalesce(p.status, '') not in ('cancelled', 'canceled')) into v_prior;
  select * into v_row from public.staff_llc_onboarding where staff_id = p_staff and llc_id = v_llc;
  return jsonb_build_object('known', true, 'llc_id', v_llc, 'worked_here_before', v_prior, 'initial_hours', v_hours,
    'has_record', v_row.id is not null, 'first_block_done', v_row.first_block_done_on is not null,
    'initial_completed', v_row.initial_completed_on is not null);
end;
$$;
revoke all on function public.staff_llc_training_status(uuid, uuid) from public, anon;
grant execute on function public.staff_llc_training_status(uuid, uuid) to authenticated, service_role;

-- ── 7. reads and writes for the screens ──────────────────────────────────────────────────────────────────────────
create or replace function public.staff_onboarding_get(p_staff uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
begin
  if not public.staff_onboarding_can_see(p_staff) then
    raise exception 'Not allowed.' using errcode = '42501';
  end if;
  return jsonb_build_object(
    'hiring', (select to_jsonb(h) from public.staff_hiring_record h where h.staff_id = p_staff),
    'associations', coalesce((select jsonb_agg(jsonb_build_object('id', a.id, 'facility_id', a.facility_id,
         'home', coalesce('#' || nullif(btrim(f.home_number::text), '') || ' ', '') || f.name, 'status', a.status,
         'first_seen_on', a.first_seen_on, 'completed_on', a.completed_on, 'note', a.note) order by f.home_number)
       from public.staff_home_association a join public.facility f on f.id = a.facility_id where a.staff_id = p_staff), '[]'::jsonb),
    'llcs', coalesce((select jsonb_agg(jsonb_build_object('id', o.id, 'llc_id', o.llc_id, 'llc_name', l.name, 'hire_on', o.hire_on,
         'health_screen_on', o.health_screen_on, 'tb_test_on', o.tb_test_on, 'initial_started_on', o.initial_started_on,
         'first_block_done_on', o.first_block_done_on, 'initial_completed_on', o.initial_completed_on,
         'renewal_anchor_on', o.renewal_anchor_on,
         'initial_hours', (select coalesce(sum(e.hours), 0) from public.staff_training_entry e
                            where e.staff_id = o.staff_id and e.llc_id = o.llc_id and e.kind = 'initial_40' and e.voided_at is null),
         'renewal_hours', (select coalesce(sum(e.hours), 0) from public.staff_training_entry e
                            where e.staff_id = o.staff_id and e.llc_id = o.llc_id and e.kind = 'renewal_20' and e.voided_at is null
                              and e.entry_date > coalesce(o.renewal_anchor_on, date '1900-01-01'))) order by l.name)
       from public.staff_llc_onboarding o left join public.llc l on l.llc_id = o.llc_id where o.staff_id = p_staff), '[]'::jsonb),
    'entries', coalesce((select jsonb_agg(jsonb_build_object('id', e.id, 'llc_id', e.llc_id, 'kind', e.kind, 'module_key', e.module_key,
         'entry_date', e.entry_date, 'hours', e.hours, 'trainer_name', e.trainer_name, 'trainer_basis', e.trainer_basis,
         'notes', e.notes, 'voided_at', e.voided_at, 'void_reason', e.void_reason) order by e.entry_date desc, e.created_at desc)
       from public.staff_training_entry e where e.staff_id = p_staff), '[]'::jsonb),
    'modules', coalesce((select jsonb_agg(to_jsonb(m) order by m.kind, m.sort_order) from public.training_module m), '[]'::jsonb),
    'llc_options', coalesce((select jsonb_agg(distinct jsonb_build_object('llc_id', f.llc_id, 'llc_name', l.name))
       from public.facility f join public.llc l on l.llc_id = f.llc_id
      where f.status = 'active'
        and (public.can_use_staff_files() or f.id = any (public.overseer_schedule_homes()))), '[]'::jsonb)
  );
end;
$$;
revoke all on function public.staff_onboarding_get(uuid) from public, anon;
grant execute on function public.staff_onboarding_get(uuid) to authenticated, service_role;

create or replace function public.staff_hiring_save(p_staff uuid, p jsonb)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if not public.staff_onboarding_can_see(p_staff) then
    raise exception 'Not allowed.' using errcode = '42501';
  end if;
  insert into public.staff_hiring_record (staff_id) values (p_staff) on conflict (staff_id) do nothing;
  update public.staff_hiring_record h set
    home_address = case when p ? 'home_address' then nullif(btrim(p->>'home_address'), '') else h.home_address end,
    referred_by = case when p ? 'referred_by' then nullif(btrim(p->>'referred_by'), '') else h.referred_by end,
    last_employer = case when p ? 'last_employer' then nullif(btrim(p->>'last_employer'), '') else h.last_employer end,
    last_employer_note = case when p ? 'last_employer_note' then nullif(btrim(p->>'last_employer_note'), '') else h.last_employer_note end,
    interviewed_on = case when p ? 'interviewed_on' then nullif(p->>'interviewed_on', '')::date else h.interviewed_on end,
    fingerprinted_on = case when p ? 'fingerprinted_on' then nullif(p->>'fingerprinted_on', '')::date else h.fingerprinted_on end,
    background_cleared_on = case when p ? 'background_cleared_on' then nullif(p->>'background_cleared_on', '')::date else h.background_cleared_on end,
    cpr_first_aid_on = case when p ? 'cpr_first_aid_on' then nullif(p->>'cpr_first_aid_on', '')::date else h.cpr_first_aid_on end,
    id_copy_in_crm = case when p ? 'id_copy_in_crm' then coalesce((p->>'id_copy_in_crm')::boolean, false) else h.id_copy_in_crm end,
    id_copy_in_binder = case when p ? 'id_copy_in_binder' then coalesce((p->>'id_copy_in_binder')::boolean, false) else h.id_copy_in_binder end,
    ach_form_signed = case when p ? 'ach_form_signed' then coalesce((p->>'ach_form_signed')::boolean, false) else h.ach_form_signed end,
    lic501_on_file = case when p ? 'lic501_on_file' then coalesce((p->>'lic501_on_file')::boolean, false) else h.lic501_on_file end,
    lic501_on = case when p ? 'lic501_on' then nullif(p->>'lic501_on', '')::date else h.lic501_on end,
    updated_by = public.effective_actor_uuid(auth.uid()), updated_at = now()
   where h.staff_id = p_staff;
end;
$$;
revoke all on function public.staff_hiring_save(uuid, jsonb) from public, anon;
grant execute on function public.staff_hiring_save(uuid, jsonb) to authenticated, service_role;

-- association: leadership / Team Lead only (not the overseer)
create or replace function public.staff_association_complete(p_staff uuid, p_facility uuid, p_on date, p_note text default null)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare v_id uuid;
begin
  if not coalesce(public.can_use_staff_files(), false) then
    raise exception 'Only a Team Lead or the office can complete an association.' using errcode = '42501';
  end if;
  if p_on is null or p_on > (now() at time zone 'America/Los_Angeles')::date then
    raise exception 'Enter the association date (not in the future).' using errcode = '22023';
  end if;
  insert into public.staff_home_association (staff_id, facility_id, status, origin, first_seen_on, completed_on, completed_by, note)
  values (p_staff, p_facility, 'completed', 'manual', p_on, p_on, public.effective_actor_uuid(auth.uid()), nullif(btrim(p_note), ''))
  on conflict (staff_id, facility_id) do update
    set status = 'completed', completed_on = excluded.completed_on, completed_by = excluded.completed_by,
        note = coalesce(excluded.note, public.staff_home_association.note)
  returning id into v_id;
  perform public.staff_onboarding_close_tasks('staff_home_association', v_id, 'Association completed ' || to_char(p_on, 'YYYY-MM-DD'));
end;
$$;
revoke all on function public.staff_association_complete(uuid, uuid, date, text) from public, anon;
grant execute on function public.staff_association_complete(uuid, uuid, date, text) to authenticated, service_role;

create or replace function public.staff_health_record(p_staff uuid, p_llc text, p_health_on date, p_tb_on date)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare v_id uuid; v_today date := (now() at time zone 'America/Los_Angeles')::date;
begin
  if not public.staff_onboarding_can_see(p_staff) or not public.staff_onboarding_llc_ok(p_llc) then
    raise exception 'Not allowed.' using errcode = '42501';
  end if;
  if (p_health_on is not null and p_health_on > v_today) or (p_tb_on is not null and p_tb_on > v_today) then
    raise exception 'A date cannot be in the future.' using errcode = '22023';
  end if;
  insert into public.staff_llc_onboarding (staff_id, llc_id, health_screen_on, tb_test_on)
  values (p_staff, p_llc, p_health_on, p_tb_on)
  on conflict (staff_id, llc_id) do update
    set health_screen_on = coalesce(excluded.health_screen_on, public.staff_llc_onboarding.health_screen_on),
        tb_test_on = coalesce(excluded.tb_test_on, public.staff_llc_onboarding.tb_test_on)
  returning id into v_id;
  if exists (select 1 from public.staff_llc_onboarding o where o.id = v_id and o.health_screen_on is not null and o.tb_test_on is not null) then
    perform public.staff_onboarding_close_tasks('staff_health_screen_tb', v_id, 'Health screening and TB test recorded');
  end if;
end;
$$;
revoke all on function public.staff_health_record(uuid, text, date, date) from public, anon;
grant execute on function public.staff_health_record(uuid, text, date, date) to authenticated, service_role;

create or replace function public.staff_training_add(
  p_staff uuid, p_llc text, p_kind text, p_module text, p_date date, p_hours numeric,
  p_trainer text, p_basis text default 'certified_administrator', p_facility uuid default null, p_notes text default null)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare v_id uuid;
begin
  if not public.staff_onboarding_can_see(p_staff) or not public.staff_onboarding_llc_ok(p_llc) then
    raise exception 'Not allowed.' using errcode = '42501';
  end if;
  if p_kind not in ('initial_40', 'renewal_20') then
    raise exception 'Training kind must be initial_40 or renewal_20.' using errcode = '22023';
  end if;
  if p_date is null or p_date > (now() at time zone 'America/Los_Angeles')::date then
    raise exception 'Enter the date the training was done (not in the future).' using errcode = '22023';
  end if;
  if p_hours is null or p_hours <= 0 or p_hours > 24 then
    raise exception 'Hours must be more than 0 and at most 24.' using errcode = '22023';
  end if;
  if nullif(btrim(p_trainer), '') is null then
    raise exception 'Enter the trainer''s name (a certified administrator).' using errcode = '22023';
  end if;
  if p_basis not in ('certified_administrator', 'lic308_authorized_rep') then
    raise exception 'Trainer basis must be certified_administrator or lic308_authorized_rep.' using errcode = '22023';
  end if;
  if p_module is not null and not exists (select 1 from public.training_module m where m.module_key = p_module and m.kind = p_kind) then
    raise exception 'Unknown training module.' using errcode = '22023';
  end if;
  if p_facility is not null and not exists (select 1 from public.facility f where f.id = p_facility and f.llc_id = p_llc) then
    raise exception 'That home is not in this company.' using errcode = '22023';
  end if;
  insert into public.staff_training_entry (staff_id, llc_id, kind, module_key, entry_date, hours, trainer_name, trainer_basis,
                                           facility_id, notes, created_by)
  values (p_staff, p_llc, p_kind, p_module, p_date, p_hours, btrim(p_trainer), p_basis, p_facility, nullif(btrim(p_notes), ''),
          public.effective_actor_uuid(auth.uid()))
  returning id into v_id;
  perform public.staff_onboarding_recompute(p_staff, p_llc);
  return v_id;
end;
$$;
revoke all on function public.staff_training_add(uuid, text, text, text, date, numeric, text, text, uuid, text) from public, anon;
grant execute on function public.staff_training_add(uuid, text, text, text, date, numeric, text, text, uuid, text) to authenticated, service_role;

create or replace function public.staff_training_void(p_entry uuid, p_reason text)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare e public.staff_training_entry%rowtype;
begin
  select * into e from public.staff_training_entry where id = p_entry for update;
  if not found or not public.staff_onboarding_can_see(e.staff_id) or not public.staff_onboarding_llc_ok(e.llc_id) then
    raise exception 'Not allowed.' using errcode = '42501';
  end if;
  if nullif(btrim(p_reason), '') is null then
    raise exception 'A reason is required to void an entry.' using errcode = '22023';
  end if;
  update public.staff_training_entry set voided_at = now(), void_reason = btrim(p_reason) where id = p_entry and voided_at is null;
end;
$$;
revoke all on function public.staff_training_void(uuid, text) from public, anon;
grant execute on function public.staff_training_void(uuid, text) to authenticated, service_role;

-- the overseer's Staff tab: one row per visible person at THIS home
create or replace function public.staff_onboarding_overview(p_facility uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_today date := (now() at time zone 'America/Los_Angeles')::date;
  v_llc text;
begin
  if not (coalesce(public.can_use_staff_files(), false) or (public.overseer__is_overseer() and p_facility = any (public.overseer_schedule_homes()))) then
    raise exception 'Not allowed.' using errcode = '42501';
  end if;
  select f.llc_id into v_llc from public.facility f where f.id = p_facility;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
        'staff_id', s.id, 'name', btrim(s.first_name || ' ' || s.last_name), 'role', s.role,
        'next_shift', (select min(sa.service_date) from public.schedule_assignment sa
                        where sa.staff_id = s.id and sa.facility_id = p_facility and sa.service_date >= v_today
                          and coalesce(sa.status, '') not in ('cancelled', 'canceled')),
        'last_shift', (select max(sa.service_date) from public.schedule_assignment sa
                        where sa.staff_id = s.id and sa.facility_id = p_facility and sa.service_date <= v_today
                          and coalesce(sa.status, '') not in ('cancelled', 'canceled')),
        'association', (select a.status from public.staff_home_association a where a.staff_id = s.id and a.facility_id = p_facility),
        'health_screen_on', o.health_screen_on, 'tb_test_on', o.tb_test_on,
        'initial_hours', coalesce((select sum(e.hours) from public.staff_training_entry e where e.staff_id = s.id and e.llc_id = v_llc
                                    and e.kind = 'initial_40' and e.voided_at is null), 0),
        'initial_completed_on', o.initial_completed_on,
        'renewal_due_on', case when o.renewal_anchor_on is not null
                               then (o.renewal_anchor_on + make_interval(months => public.staff_training_rule('renewal_months')::int))::date end,
        'has_record', o.id is not null,
        'lic501_on_file', coalesce(h.lic501_on_file, false)))
      from public.staff s
      left join public.staff_llc_onboarding o on o.staff_id = s.id and o.llc_id = v_llc
      left join public.staff_hiring_record h on h.staff_id = s.id
     where s.status = 'active'
       and public.staff_shown_on_home_list(s.id, p_facility)
       and (exists (select 1 from public.schedule_assignment sa where sa.staff_id = s.id and sa.facility_id = p_facility
                     and sa.service_date between v_today - 30 and v_today + 30 and coalesce(sa.status, '') not in ('cancelled', 'canceled'))
            or s.assigned_facility_id = p_facility
            or exists (select 1 from public.staff_role_assignment r where r.staff_id = s.id and r.status = 'active' and r.facility_id = p_facility)
            or exists (select 1 from public.staff_home_association a where a.staff_id = s.id and a.facility_id = p_facility and a.status = 'completed'))
  ), '[]'::jsonb);
end;
$$;
revoke all on function public.staff_onboarding_overview(uuid) from public, anon;
grant execute on function public.staff_onboarding_overview(uuid) to authenticated, service_role;

-- executive report: active staff with no LIC 501 on file
create or replace function public.staff_lic501_report()
returns table (staff_id uuid, name text, role text, last_shift date, lic501_on_file boolean, lic501_on date)
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
begin
  if not (public.is_exec() or coalesce(public.can_use_staff_files(), false)) then
    raise exception 'Not allowed.' using errcode = '42501';
  end if;
  return query
    select s.id, btrim(s.first_name || ' ' || s.last_name), s.role,
           (select max(sa.service_date) from public.schedule_assignment sa where sa.staff_id = s.id
             and coalesce(sa.status, '') not in ('cancelled', 'canceled')),
           coalesce(h.lic501_on_file, false), h.lic501_on
      from public.staff s left join public.staff_hiring_record h on h.staff_id = s.id
     where s.status = 'active' and not coalesce(h.lic501_on_file, false)
     order by 2;
end;
$$;
revoke all on function public.staff_lic501_report() from public, anon;
grant execute on function public.staff_lic501_report() to authenticated, service_role;

-- ── 8. the Staff directory: overseer window is 30 days back / 30 forward, plus completed associations ──────────────
-- Same 31 columns, order, types, owner, grants as 20261218134500; only rule 3 and one new rule change.
-- ── Timed training sessions (owner 2026-12-29: hours add up in short sessions, like a walkthrough) ───────────────────
-- The overseer starts a session, the CRM times it, and Stop turns the elapsed minutes into one ordinary training entry
-- (so every total, due date and renewal rule above applies unchanged). One open session per person per company.
create table if not exists public.staff_training_session (
  id            uuid primary key default gen_random_uuid(),
  staff_id      uuid not null references public.staff(id) on delete cascade,
  llc_id        text not null,
  kind          text not null check (kind in ('initial_40', 'renewal_20')),
  module_key    text,
  trainer_name  text not null,
  trainer_basis text not null default 'certified_administrator'
                check (trainer_basis in ('certified_administrator', 'lic308_authorized_rep')),
  facility_id   uuid references public.facility(id) on delete set null,
  started_at    timestamptz not null default now(),
  ended_at      timestamptz,
  entry_id      uuid references public.staff_training_entry(id) on delete set null,
  started_by    uuid
);
create unique index if not exists uq_staff_training_session_open on public.staff_training_session (staff_id, llc_id) where ended_at is null;
alter table public.staff_training_session enable row level security;
revoke all on public.staff_training_session from public, anon, authenticated;

create or replace function public.staff_training_session_start(
  p_staff uuid, p_llc text, p_kind text, p_module text, p_trainer text,
  p_basis text default 'certified_administrator', p_facility uuid default null)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare v_id uuid;
begin
  if not public.staff_onboarding_can_see(p_staff) or not public.staff_onboarding_llc_ok(p_llc) then
    raise exception 'Not allowed.' using errcode = '42501';
  end if;
  if p_kind not in ('initial_40', 'renewal_20') then
    raise exception 'Training kind must be initial_40 or renewal_20.' using errcode = '22023';
  end if;
  if nullif(btrim(p_trainer), '') is null then
    raise exception 'Enter the trainer''s name (a certified administrator).' using errcode = '22023';
  end if;
  if p_basis not in ('certified_administrator', 'lic308_authorized_rep') then
    raise exception 'Trainer basis must be certified_administrator or lic308_authorized_rep.' using errcode = '22023';
  end if;
  if p_module is not null and not exists (select 1 from public.training_module m where m.module_key = p_module and m.kind = p_kind) then
    raise exception 'Unknown training module.' using errcode = '22023';
  end if;
  insert into public.staff_training_session (staff_id, llc_id, kind, module_key, trainer_name, trainer_basis, facility_id, started_by)
  values (p_staff, p_llc, p_kind, p_module, btrim(p_trainer), p_basis, p_facility, public.effective_actor_uuid(auth.uid()))
  returning id into v_id;
  return v_id;
exception when unique_violation then
  raise exception 'A training session is already running for this person in this company. Stop it first.' using errcode = '23505';
end;
$$;
revoke all on function public.staff_training_session_start(uuid, text, text, text, text, text, uuid) from public, anon;
grant execute on function public.staff_training_session_start(uuid, text, text, text, text, text, uuid) to authenticated, service_role;

-- Stop: minutes between start and now (at most 8 hours; a forgotten session is cut at 8 hours and flagged in the notes),
-- recorded as hours rounded to two decimals through staff_training_add.
create or replace function public.staff_training_session_stop(p_session uuid, p_notes text default null)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare ss public.staff_training_session%rowtype; v_min numeric; v_cut boolean := false; v_entry uuid;
begin
  select * into ss from public.staff_training_session where id = p_session for update;
  if not found or ss.ended_at is not null then
    raise exception 'That session is not running.' using errcode = '22023';
  end if;
  if not public.staff_onboarding_can_see(ss.staff_id) or not public.staff_onboarding_llc_ok(ss.llc_id) then
    raise exception 'Not allowed.' using errcode = '42501';
  end if;
  v_min := extract(epoch from (now() - ss.started_at)) / 60.0;
  if v_min > 480 then v_min := 480; v_cut := true; end if;
  if v_min < 1 then
    update public.staff_training_session set ended_at = now() where id = p_session;
    return null;
  end if;
  v_entry := public.staff_training_add(ss.staff_id, ss.llc_id, ss.kind, ss.module_key,
               (now() at time zone 'America/Los_Angeles')::date, round(v_min / 60.0, 2), ss.trainer_name, ss.trainer_basis, ss.facility_id,
               concat_ws(' ', 'Timed session, ' || round(v_min)::text || ' minutes.',
                         case when v_cut then 'Session was left running and counted as 8 hours at most.' end, nullif(btrim(p_notes), '')));
  update public.staff_training_session set ended_at = now(), entry_id = v_entry where id = p_session;
  return v_entry;
end;
$$;
revoke all on function public.staff_training_session_stop(uuid, text) from public, anon;
grant execute on function public.staff_training_session_stop(uuid, text) to authenticated, service_role;

create or replace view public.staff_directory as
select s.id, s.first_name, s.last_name, s.role,
       case when (select public.overseer_lock_applies())
            then case when s.assigned_facility_id = any ((select public.overseer_schedule_homes())::uuid[])
                      then s.assigned_facility_id end
            else s.assigned_facility_id end                                                          as assigned_facility_id,
       s.status,
       case when (select public.overseer_lock_applies()) then null else s.pto_eligible end           as pto_eligible,
       case when (select public.overseer_lock_applies()) then null
            when (select public.can_see_staff_tax_id_type()) then s.tax_id_type end                  as tax_id_type,
       s.contact_email, s.contact_phone,
       case when (select public.overseer_lock_applies()) then null else s.profile_image_url end      as profile_image_url,
       case when (select public.overseer_lock_applies()) then null
            when (select public.can_see_staff_notes()) then s.notes end                              as notes,
       case when (select public.overseer_lock_applies()) then null else s.legacy_base44_id end       as legacy_base44_id,
       case when (select public.overseer_lock_applies()) then null else s.created_at end             as created_at,
       case when (select public.overseer_lock_applies()) then null else s.updated_at end             as updated_at,
       s.aka_names,
       case when (select public.overseer_lock_applies()) then null else s.needs_facility_assignment end as needs_facility_assignment,
       case when (select public.overseer_lock_applies()) then null else s.esign_consent_at end       as esign_consent_at,
       case when (select public.overseer_lock_applies()) then null
            when (select public.can_see_staff_dnr_flag()) then s.do_not_rehire end                   as do_not_rehire,
       case when (select public.overseer_lock_applies()) then null
            when (select public.can_see_staff_dnr_detail()) then s.do_not_rehire_reason end          as do_not_rehire_reason,
       case when (select public.overseer_lock_applies()) then null
            when (select public.can_see_staff_dnr_detail()) then s.do_not_rehire_by end              as do_not_rehire_by,
       case when (select public.overseer_lock_applies()) then null
            when (select public.can_see_staff_dnr_detail()) then s.do_not_rehire_at end              as do_not_rehire_at,
       case when (select public.overseer_lock_applies()) then null
            when (select public.can_see_staff_email_bounce()) then s.email_bounced_at end            as email_bounced_at,
       case when (select public.overseer_lock_applies()) then null
            when (select public.can_see_staff_email_bounce()) then s.email_bounce_reason end         as email_bounce_reason,
       case when (select public.overseer_lock_applies()) then null
            when (select public.can_see_staff_email_bounce()) then s.email_bounce_detail end         as email_bounce_detail,
       case when (select public.overseer_lock_applies()) then null
            when (select public.can_see_staff_email_bounce()) then s.email_bounce_count end          as email_bounce_count,
       case when (select public.overseer_lock_applies()) then null
            when (select public.can_see_staff_email_bounce()) then s.email_last_bounce_at end        as email_last_bounce_at,
       case when (select public.overseer_lock_applies()) then null
            when (select public.can_see_staff_email_bounce()) then s.email_delivery_delayed_at end   as email_delivery_delayed_at,
       case when (select public.overseer_lock_applies()) then null else (s.pay_rate is not null) end as has_pay_rate,
       case when (select public.overseer_lock_applies()) then null
            else (coalesce(btrim(s.payment_method::text), '') <> '') end                             as has_payment_method,
       case when (select public.overseer_lock_applies()) then null
            else (coalesce(btrim(s.tax_id_last4::text), '') <> '') end                               as has_tax_id
  from public.staff s
 where case when (select public.overseer_lock_applies())
            then (not public.staff_is_home_leader(s.id)
                  or exists (select 1 from unnest((select public.overseer_schedule_homes())::uuid[]) h(fid)
                              where public.staff_shown_on_home_list(s.id, h.fid)))
             and (   s.assigned_facility_id = any ((select public.overseer_schedule_homes())::uuid[])
                  or exists (select 1
                               from public.staff_role_assignment r
                              where r.staff_id = s.id
                                and r.status = 'active'
                                and r.facility_id = any ((select public.overseer_schedule_homes())::uuid[]))
                  or exists (select 1
                               from public.staff_home_association a
                              where a.staff_id = s.id
                                and a.status = 'completed'
                                and a.facility_id = any ((select public.overseer_schedule_homes())::uuid[]))
                  or exists (select 1
                               from public.schedule_assignment sa
                              where sa.staff_id = s.id
                                and sa.facility_id = any ((select public.overseer_schedule_homes())::uuid[])
                                and sa.service_date >= (now() at time zone 'America/Los_Angeles')::date - 30
                                and sa.service_date <= (now() at time zone 'America/Los_Angeles')::date + 30))
            else true end;

comment on view public.staff_directory is
  'Staff without pay columns for every non-pay seat. An Administrator Overseer (overseer_lock_applies) gets only staff at her homes (assigned, active role row, completed association, or on a shift there within 30 days back / 30 forward) and only name, role, status, aka names, phone, email. Migrations 20261204014000, 20261218134500, 20261230125000.';

-- ── 9. the daily job: registered INACTIVE ────────────────────────────────────────────────────────────────────────
do $$
declare v_job bigint;
begin
  if to_regclass('cron.job') is null then
    raise notice 'pg_cron is not installed here - staff-onboarding-sync-daily not scheduled';
    return;
  end if;
  if exists (select 1 from cron.job where jobname = 'staff-onboarding-sync-daily') then
    return;
  end if;
  perform cron.schedule('staff-onboarding-sync-daily', '45 15 * * *', 'select count(*) from public.staff_onboarding_sync(false);');
  select jobid into v_job from cron.job where jobname = 'staff-onboarding-sync-daily';
  perform cron.alter_job(v_job, active := false);
end $$;
