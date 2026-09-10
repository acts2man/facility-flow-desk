-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.
-- Monthly Anthem insurance verification tasks.
--
-- Anthem requires monthly confirmation that a resident's Medi-Cal managed-care
-- coverage is still active. MasterCare billing (Long-Term and Recuperative)
-- rides on that coverage, so the AFFECTED set is: every active MasterCare
-- billing profile on an active resident who has an Anthem policy on file in
-- status active or renewed. That set is ONE view, v_insurance_verification_targets,
-- read by the generator below AND by System Health (which lists the MasterCare
-- profiles with NO Anthem policy as a data-quality item — those get no task).
--
-- The generator runs DAILY under pg_cron and is idempotent:
--   • each affected profile gets exactly one task per calendar month
--     (unique index on (source_entity_id, verification_period));
--   • the month's tasks are STAGGERED over the first five Pacific business days
--     — every profile is dealt a slot 1..5 by a deterministic order, and a run on
--     business day N raises slots 1..N. Day one raises a fifth, not all of them;
--   • a run that finds nothing to do writes nothing. Running twice in a month
--     changes nothing the first run did not;
--   • a profile that becomes affected later in the month is raised by the next
--     daily run (slot 5 is open from business day 5 on), so a new admission is
--     not silently skipped until next month.
--
-- Each task links its resident (resident_id) and its billing profile
-- (source_entity_type/source_entity_id), is assigned to the configured default
-- (app_config 'insurance_verification_default_assignee', seeded in
-- 20260909120000 to Resident Services, reassignable to the Office seat), and
-- records an OUTCOME — active / lapsed / unable_to_verify — plus a note. The
-- trigger below refuses to close one without an outcome.
--
-- IMPORTANT: apply this to Supabase BEFORE the frontend is published — the
-- Tasks page writes the outcome columns and reads the summary function.

begin;

-- ── 1. Outcome columns ───────────────────────────────────────────────────────
alter table public.task add column if not exists verification_outcome text;
alter table public.task add column if not exists verification_note    text;
-- The Pacific calendar month the check is FOR ('YYYY-MM'). The idempotency key.
alter table public.task add column if not exists verification_period  text;

alter table public.task drop constraint if exists task_verification_outcome_check;
alter table public.task add  constraint task_verification_outcome_check
  check (verification_outcome is null or verification_outcome in ('active', 'lapsed', 'unable_to_verify'));

alter table public.task drop constraint if exists task_verification_period_check;
alter table public.task add  constraint task_verification_period_check
  check (verification_period is null or verification_period ~ '^\d{4}-(0[1-9]|1[0-2])$');

-- The verification fields only ever carry a value on an insurance_verification
-- row, and such a row always knows which month it is for.
alter table public.task drop constraint if exists task_verification_fields_check;
alter table public.task add  constraint task_verification_fields_check
  check (
    case when task_type = 'insurance_verification'
         then verification_period is not null
         else verification_outcome is null and verification_note is null and verification_period is null
    end
  );

-- One task per profile per month. Partial, so it costs nothing on every other
-- task and the generator can `on conflict ... do nothing` against it.
create unique index if not exists idx_task_insurance_verification_once
  on public.task (source_entity_id, verification_period)
  where task_type = 'insurance_verification';

-- ── 2. Trigger: an insurance verification closes ONLY with an outcome ────────
-- Replaces the 20260908120000 version. Rules 1 and 2 and the legacy
-- completed_* sync are preserved verbatim; Rule 3 is appended.
create or replace function public.task_sync_completed_flag()
returns trigger
language plpgsql
as $$
begin
  -- ── Rule 1: self-approval collapse (unchanged) ───────────────────────────
  if new.status = 'submitted'
     and new.reviewer_id is not null
     and new.reviewer_id = new.assigned_to then
    new.status             := 'approved';
    new.submitted_at       := coalesce(new.submitted_at, now());
    new.first_submitted_at := coalesce(new.first_submitted_at, now());
    new.reviewed_at        := now();
    new.closed_at          := coalesce(new.closed_at, now());
  end if;

  -- ── Rule 2: an Error Found report closes ONLY through Operations (unchanged)
  if new.task_type = 'error_found'
     and new.status = 'approved'
     and new.error_closed_by is null then
    raise exception
      'An Error Found task is closed by Operations, not from the queue (error_closed_by is required to approve it).'
      using errcode = 'check_violation';
  end if;

  -- ── Rule 3: an insurance verification closes ONLY with an outcome ────────
  -- 'approved' on an insurance_verification row requires verification_outcome
  -- on the same write. The assignee-seat "Mark done" (which self-closes a
  -- reviewer-less task) is refused here even if some future UI wires it up;
  -- the one way to close it is to record the outcome.
  if new.task_type = 'insurance_verification'
     and new.status = 'approved'
     and new.verification_outcome is null then
    raise exception
      'An insurance verification is closed by recording its outcome (active / lapsed / unable to verify), not from the queue.'
      using errcode = 'check_violation';
  end if;

  -- ── Legacy completed_* sync (unchanged from task_module_v1) ──────────────
  new.completed_flag := (new.status = 'approved');
  if new.status = 'approved' then
    if new.completed_datetime is null then
      new.completed_datetime := now();
    end if;
  elsif tg_op = 'UPDATE' and old.status = 'approved' then
    new.completed_datetime := null;
  end if;
  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists trg_task_sync_completed_flag on public.task;
create trigger trg_task_sync_completed_flag
  before insert or update on public.task
  for each row execute function public.task_sync_completed_flag();

-- ── 3. The affected set — ONE definition ─────────────────────────────────────
-- facility_id follows CLAUDE.md §3.1: Assignment → Bed → Room → Facility, never
-- resident.assigned_facility_id.
drop view if exists public.v_insurance_verification_targets;
create view public.v_insurance_verification_targets
  with (security_invoker = true) as
select
  bp.id                                                            as billing_profile_id,
  bp.resident_id,
  (select ro.facility_id
     from public.assignment a
     join public.bed  b  on b.id  = a.bed_id
     join public.room ro on ro.id = b.room_id
    where a.resident_id = r.id and a.status = 'active'
    order by a.start_date desc nulls last, a.id
    limit 1)                                                       as facility_id,
  trim(coalesce(r.first_name, '') || ' ' || coalesce(r.last_name, '')) as resident_name,
  r.first_name,
  r.last_name,
  pa.alias                                                         as payer_alias,
  pa.canonical                                                     as payer_canonical,
  exists (select 1 from public.insurance_policy ip
           where ip.resident_id = bp.resident_id
             and ip.policy_name = 'Anthem Blue Cross (Medi-Cal)'
             and ip.status in ('active', 'renewed'))               as has_anthem
from public.billing_profile bp
join public.payer_alias pa on pa.id = bp.payer_alias_id
join public.resident     r  on r.id  = bp.resident_id
where coalesce(bp.is_soft_deleted, false) = false
  and bp.billing_active = true
  and bp.status = 'active'
  and pa.canonical in ('mastercare_long_term', 'mastercare_recuperative')
  and coalesce(r.is_soft_deleted, false) = false
  and r.status = 'active';

grant select on public.v_insurance_verification_targets to authenticated, service_role;

comment on view public.v_insurance_verification_targets is
  'Active MasterCare billing profiles on active residents. has_anthem = the resident '
  'has an Anthem Blue Cross (Medi-Cal) policy in status active/renewed. The monthly '
  'verification generator raises a task for rows WITH Anthem; System Health lists '
  'rows WITHOUT as a data-quality item.';

-- ── 4. Business-day helpers ──────────────────────────────────────────────────
-- Weekdays only (Mon–Fri); no holiday calendar, matching add_business_days.

-- How many business days of p_day's month have passed, p_day included.
-- A weekend p_day counts the weekdays before it (so Saturday the 6th = 5).
create or replace function public.business_day_index_in_month(p_day date)
returns integer
language sql
immutable
as $$
  select count(*)::int
    from generate_series(date_trunc('month', p_day)::date, p_day, interval '1 day') d
   where extract(isodow from d) < 6;
$$;

-- The p_n-th business day of the month containing p_month_start.
create or replace function public.nth_business_day_of_month(p_month_start date, p_n integer)
returns date
language plpgsql
immutable
as $$
declare
  v_first date := date_trunc('month', p_month_start)::date;
begin
  if p_n is null or p_n < 1 then return null; end if;
  if extract(isodow from v_first) >= 6 then
    v_first := public.add_business_days(v_first, 1);
  end if;
  return public.add_business_days(v_first, p_n - 1);
end;
$$;

-- ── 5. The generator ─────────────────────────────────────────────────────────
-- p_dry_run DEFAULTS TO TRUE, like promote_alerts_to_tasks: a bare call shows
-- the plan and writes nothing. p_today lets a test pin the calendar; production
-- leaves it null and gets the Pacific date.
create or replace function public.generate_insurance_verification_tasks(
  p_dry_run boolean default true,
  p_today   date    default null
)
returns table (action text, billing_profile_id uuid, resident_name text, slot integer, due_date date, assignee_email text)
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_today       date := coalesce(p_today, (now() at time zone 'America/Los_Angeles')::date);
  v_month_start date;
  v_period      text;
  v_bd          integer;   -- business-day index of today within the month
  v_open_slots  integer;   -- slots 1..v_open_slots may be raised today
  v_cfg_email   text;
  v_email       text;
  v_assignee    uuid;
  v_fallback    boolean := false;
  v_slot_date   date;
  v_due         date;
  v_task        uuid;
  v_title       text;
  v_ac          text;
  r             record;
  v_acc         jsonb := '[]'::jsonb;   -- survives the dry-run rollback
begin
  v_month_start := date_trunc('month', v_today)::date;
  v_period      := to_char(v_today, 'YYYY-MM');
  v_bd          := public.business_day_index_in_month(v_today);
  v_open_slots  := least(v_bd, 5);

  -- The month opened on a weekend and it is still that weekend: no slot yet.
  if v_open_slots < 1 then
    return;
  end if;

  -- ── Assignee: configured default, else the platform owner + a warning ────
  select c.value into v_cfg_email from public.app_config c
   where c.key = 'insurance_verification_default_assignee';
  if nullif(trim(coalesce(v_cfg_email, '')), '') is not null then
    select up.id, up.email into v_assignee, v_email
      from public.user_profile up
     where lower(up.email) = lower(trim(v_cfg_email))
       and coalesce(up.is_active, false)
     limit 1;
  end if;
  if v_assignee is null then
    -- Same fallback as Error Found routing: the platform owner, and only the
    -- platform owner. The routing_warning event + System Health say why.
    v_fallback := true;
    select up.id, up.email into v_assignee, v_email
      from public.functional_assignment fa
      join public.user_profile up on lower(up.email) = lower(fa.user_email)
     where lower(fa.assigned_role) = 'app_manager'
       and coalesce(up.is_active, false)
     order by up.created_at, lower(up.email)
     limit 1;
  end if;

  begin
    for r in
      select t.billing_profile_id, t.resident_id, t.facility_id, t.resident_name, t.payer_alias,
             ((((row_number() over (order by lower(coalesce(t.last_name, '')),
                                             lower(coalesce(t.first_name, '')),
                                             t.billing_profile_id)) - 1) % 5) + 1)::integer as slot
        from public.v_insurance_verification_targets t
       where t.has_anthem
    loop
      -- Not this slot's day yet — raised by a later run this month.
      if r.slot > v_open_slots then
        continue;
      end if;

      -- Already raised this month (any status, cancelled included: a cancelled
      -- check is a decision, not a gap).
      if exists (select 1 from public.task t
                  where t.task_type = 'insurance_verification'
                    and t.source_entity_id = r.billing_profile_id
                    and t.verification_period = v_period) then
        continue;
      end if;

      if v_assignee is null then
        v_acc := v_acc || jsonb_build_object(
          'action', 'skipped: no assignee', 'billing_profile_id', r.billing_profile_id,
          'resident_name', r.resident_name, 'slot', r.slot, 'due_date', null, 'assignee_email', null);
        continue;
      end if;

      v_slot_date := public.nth_business_day_of_month(v_month_start, r.slot);
      v_due       := public.add_business_days(v_slot_date, 3);
      v_title     := 'Verify Anthem coverage — ' || r.resident_name || ' (' || to_char(v_month_start, 'Mon YYYY') || ')';
      v_ac        := 'Coverage checked with Anthem and the outcome (active / lapsed / unable to verify) recorded on this task, with a note.';

      v_task := null;
      insert into public.task (
        task_type, source, source_entity_type, source_entity_id,
        resident_id, facility_id, client_name,
        title, description, acceptance_criteria,
        due_date, status, priority, assigned_to,
        verification_period, last_activity_at)
      values (
        'insurance_verification', 'auto', 'billing_profile', r.billing_profile_id,
        r.resident_id, r.facility_id, r.resident_name,
        v_title,
        'Anthem requires monthly confirmation that this resident''s Medi-Cal managed-care coverage is still active; '
          || r.payer_alias || ' billing depends on it. Check eligibility with Anthem, then record the outcome on this task.',
        v_ac,
        v_due, 'pending', 'normal', v_assignee,
        v_period, now())
      on conflict (source_entity_id, verification_period) where task_type = 'insurance_verification' do nothing
      returning id into v_task;

      -- Lost a race with a concurrent run: the row exists, nothing to record.
      if v_task is null then
        continue;
      end if;

      insert into public.task_event (task_id, event, to_status, actor_id, detail)
      values (v_task, 'created', 'pending', null,
              format('insurance verification · %s · slot %s of 5 · assigned to %s', v_period, r.slot, v_email));

      if v_fallback then
        insert into public.task_event (task_id, event, actor_id, detail)
        values (v_task, 'routing_warning', null,
                'insurance_verification_default_assignee does not name an active user — assigned to the platform owner instead');
      end if;

      -- In-app alert for the assignee, in the exact shape the Tasks page writes
      -- (src/lib/taskAlerts.js). task_id is set so send-alert-task-emails folds
      -- it into the assignee's next-morning digest — no per-task email storm.
      if not exists (select 1 from public.system_alert a
                      where a.context_key = 'task_assigned_' || v_task::text and a.resolved_at is null) then
        insert into public.system_alert (
          alert_type, alert_domain, severity, assigned_to_user_id,
          title, description, action_url, context_key,
          source_entity_type, source_entity_id, triggered_by_action, escalation_status,
          task_id, resident_id, facility_id, promotable)
        values (
          'task_assigned', 'task', 'info', v_assignee::text,
          'New task: ' || v_title || ' (due ' || v_due::text || ')',
          'Done when: ' || v_ac,
          '/tasks?task=' || v_task::text, 'task_assigned_' || v_task::text,
          'task', v_task, 'insurance_verification', 'none',
          v_task, r.resident_id, r.facility_id, false);
      end if;

      v_acc := v_acc || jsonb_build_object(
        'action', case when p_dry_run then 'would create' else 'created' end,
        'billing_profile_id', r.billing_profile_id, 'resident_name', r.resident_name,
        'slot', r.slot, 'due_date', v_due, 'assignee_email', v_email);
    end loop;

    if p_dry_run then
      raise exception using errcode = 'INSV1', message = 'dry_run_rollback';
    end if;
  exception
    when sqlstate 'INSV1' then
      -- Every write above is rolled back; v_acc is a variable and survives.
      null;
  end;

  return query
    select x->>'action', (x->>'billing_profile_id')::uuid, x->>'resident_name',
           (x->>'slot')::integer, (x->>'due_date')::date, x->>'assignee_email'
      from jsonb_array_elements(v_acc) x;
end;
$$;

comment on function public.generate_insurance_verification_tasks(boolean, date) is
  'Raises this month''s Anthem verification tasks (one per affected MasterCare '
  'billing profile — see v_insurance_verification_targets), staggered over the '
  'first five Pacific business days. Idempotent. p_dry_run DEFAULTS TO TRUE and '
  'rolls back everything, returning the plan only.';

revoke all on function public.generate_insurance_verification_tasks(boolean, date) from public;
grant execute on function public.generate_insurance_verification_tasks(boolean, date) to service_role;

-- ── 6. Month-to-date summary ─────────────────────────────────────────────────
-- SECURITY DEFINER on purpose: the counts span tasks assigned to different
-- people, and the queued task-visibility RLS must not blank them for a viewer
-- who cannot see every row. Counts only — no task content leaves this function.
create or replace function public.insurance_verification_month_summary(p_period text default null)
returns table (
  period            text,
  targets           bigint,   -- affected profiles RIGHT NOW (has_anthem)
  raised            bigint,   -- tasks that exist for the period
  verified_active   bigint,
  lapsed            bigint,
  unable_to_verify  bigint,
  outstanding       bigint,   -- open, no outcome yet
  cancelled         bigint
)
language sql
stable
security definer
set search_path to 'public'
as $$
  with p as (
    select coalesce(nullif(trim(p_period), ''),
                    to_char((now() at time zone 'America/Los_Angeles')::date, 'YYYY-MM')) as period
  )
  select p.period,
         (select count(*) from public.v_insurance_verification_targets v where v.has_anthem) as targets,
         count(t.id)                                                                    as raised,
         count(t.id) filter (where t.verification_outcome = 'active')                   as verified_active,
         count(t.id) filter (where t.verification_outcome = 'lapsed')                   as lapsed,
         count(t.id) filter (where t.verification_outcome = 'unable_to_verify')         as unable_to_verify,
         count(t.id) filter (where t.status in ('pending', 'rework', 'submitted')
                               and t.verification_outcome is null)                      as outstanding,
         count(t.id) filter (where t.status = 'cancelled')                              as cancelled
    from p
    left join public.task t
      on t.task_type = 'insurance_verification'
     and t.verification_period = p.period
   group by p.period;
$$;

grant execute on function public.insurance_verification_month_summary(text) to authenticated, service_role;

-- ── 7. Schedule — registered DISABLED ────────────────────────────────────────
-- pg_cron evaluates in UTC. '15 14 * * *' = 07:15 PT (06:15 PT during standard
-- time) — before the 08:50 PT alert-email digest, so the day's new tasks are in
-- that morning's email. The function itself decides whether today opens a slot;
-- outside business days 1–5 it only raises profiles that became affected since.
--
-- The job is created with active = false. It creates NOTHING until it is
-- switched on, which is a separate, deliberate step AFTER the dry-run plan
-- (`select * from generate_insurance_verification_tasks(true);`) has been
-- reviewed:
--     select cron.alter_job((select jobid from cron.job
--       where jobname = 'insurance-verification-daily'), active := true);
-- and back off again with:
--     select cron.alter_job((select jobid from cron.job
--       where jobname = 'insurance-verification-daily'), active := false);
-- (cron.alter_job is pg_cron's supported API; a direct UPDATE on cron.job is
--  denied to every role but the table owner, which is why the original line here
--  failed to apply and this migration was silently skipped.)
--
-- Guarded so a database without pg_cron (a local verification cluster) still
-- applies the rest of this file.
do $$
begin
  if not exists (select 1 from pg_extension where extname = 'pg_cron') then
    raise notice 'pg_cron is not installed here — insurance-verification-daily not scheduled';
    return;
  end if;
  if exists (select 1 from cron.job where jobname = 'insurance-verification-daily') then
    perform cron.unschedule('insurance-verification-daily');
  end if;
  perform cron.schedule(
    'insurance-verification-daily',
    '15 14 * * *',
    $job$ select public.generate_insurance_verification_tasks(false); $job$
  );
  -- Disable via pg_cron's supported API. A direct `update cron.job` is denied to
  -- every role but the table owner (that failure is what silently skipped this
  -- migration before); cron.alter_job is callable by the job's owner, which is
  -- the role that just scheduled it.
  perform cron.alter_job(
    (select jobid from cron.job where jobname = 'insurance-verification-daily'),
    active := false
  );
  raise notice 'insurance-verification-daily registered but INACTIVE — enable it after reviewing the dry run';
end $$;

commit;

-- PostgREST caches the schema; without this the new columns, view and
-- functions 404 until the API restarts on its own.
notify pgrst, 'reload schema';
