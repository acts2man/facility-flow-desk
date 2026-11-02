-- Weekly Anthem Insurance Check — PR 3b: required checklist, DOB / Medi-Cal
-- number on each row, PCP answer and PCP follow-up tasks.
--
-- Builds on 20261021040047_weekly_insurance_check.sql. Does NOT touch the
-- screenshot bucket or its policies, coverage_lapse_event, the lapse dialog,
-- billing, the monthly insurance_verification cron (stays inactive) or
-- task-reminder-sweep.
--
-- ── 1. CHECKLIST (columns on weekly_insurance_check) ────────────────────────
-- Saving "Verified active" now needs every box ticked AND one PCP answer:
--   box_active_coverage       Availity shows "Active Coverage" in green
--   box_payer_anthem          payer says Anthem Blue Cross
--   box_name_dob_match        name and DOB on the screenshot match the resident
--   box_transaction_line      screenshot shows the Transaction ID / Time line
--   box_coverage_dates_match  coverage dates match the CRM (9999-12-31 = no end)
--   pcp_answer                matches | does_not_match | not_verified
--   pcp_note                  required for does_not_match / not_verified
-- Columns, not a child table: the set is fixed, there is exactly one answer
-- per box per check, the row already has RLS + the one-per-week index, and a
-- CHECK can then refuse an incomplete "active" row atomically.
-- checklist_version = NULL marks a row saved before this PR (Daryl Alston's
-- 2026-10-19 row). Those rows carry no answers and stay valid; every new row is
-- version 1 and the CHECKs apply to it.
--
-- ── 2. PCP — what "the CRM" means ───────────────────────────────────────────
-- The PCP lives only on resident (PCP & Transportation tab, PCPSection):
--   pcp_status 'existing' → current_pcp_name / current_pcp_phone / pcp_address
--   pcp_status 'cheema'   → the Cheema clinic (cheema_pcp = true)
--   pcp_status 'override' → no PCP, a bypass (pcp_override_*)
--   pcp_status 'unknown' or NULL → no PCP recorded
-- public.resident_has_crm_pcp(): cheema, or existing with a non-blank name.
--
-- ── 3. PCP TASKS (existing task mechanism: task + task_event + task_assigned
--    system_alert, as generate_insurance_verification_tasks /
--    generate_birthday_report_tasks do; reviewer_id = assignee so Mark done
--    closes it, as birthday_report does) ──────────────────────────────────────
--   does_not_match → 'pcp_crm_correction' to the RSC, due in 3 business days.
--   not_verified   → 'pcp_followup' to the RSC, due in 14 days. The check
--                    still counts.
--   RSC = active login whose PRIMARY role is resident_services_coordinator
--   (not excluded from task assignment; oldest login first). None → the
--   platform owner + a 'routing_warning' task_event (Error Found fallback).
--   One open task of each kind per resident (partial unique indexes): a repeat
--   answer in a later week adds a task_event to the open one instead.
--   A pcp_followup closes (Mark done) only once resident_has_crm_pcp() is true,
--   or — on/after its due date with still no PCP — through
--   close_pcp_followup_home_gap(task, note): closed as approved with
--   "Home did not provide PCP: <note>" and one row in pcp_home_gap (the home's
--   gap, not an RSC miss; listable with list_pcp_home_gaps()).
--   The chase ('pcp_chase_home') is raised by pcp_raise_chase(): one copy per
--   compliance_manager (primary role) whose functional_assignment.care_home_id
--   is the resident's home (Assignment → Bed → Room → Facility); none assigned
--   there → every active compliance_manager. Never by name or email. At most
--   one chase per follow-up, ever; one Mark done closes the other copies. Its
--   description says how many days ago the follow-up was raised (computed).
--   It is raised AT ONCE when the RSC closes the follow-up as "Home did not
--   provide PCP" (close_pcp_followup_home_gap), so it never waits on a cron.
--   pcp_followup_chase_sweep() (cron 'pcp-followup-chase-daily', registered
--   INACTIVE) is only a backstop for follow-ups past due and still open; it
--   calls the same pcp_raise_chase().
--
-- Enable the sweep only after the owner approves:
--   select cron.alter_job((select jobid from cron.job where jobname = 'pcp-followup-chase-daily'), active := true);
-- Dry run (writes nothing): select * from public.pcp_followup_chase_sweep(true);

-- ── 1. checklist columns ────────────────────────────────────────────────────
alter table public.weekly_insurance_check
  add column if not exists checklist_version        smallint,
  add column if not exists box_active_coverage      boolean,
  add column if not exists box_payer_anthem         boolean,
  add column if not exists box_name_dob_match       boolean,
  add column if not exists box_transaction_line     boolean,
  add column if not exists box_coverage_dates_match boolean,
  add column if not exists pcp_answer               text,
  add column if not exists pcp_note                 text;

alter table public.weekly_insurance_check
  add constraint weekly_insurance_check_checklist_version_check
    check (checklist_version is null or checklist_version = 1),
  add constraint weekly_insurance_check_pcp_answer_check
    check (pcp_answer is null or pcp_answer in ('matches', 'does_not_match', 'not_verified')),
  add constraint weekly_insurance_check_pcp_note_check
    check (pcp_answer is null or pcp_answer = 'matches' or nullif(btrim(pcp_note), '') is not null),
  -- A row saved before the checklist existed carries no answers.
  add constraint weekly_insurance_check_legacy_no_answers
    check (checklist_version is not null
           or (box_active_coverage is null and box_payer_anthem is null and box_name_dob_match is null
               and box_transaction_line is null and box_coverage_dates_match is null
               and pcp_answer is null and pcp_note is null)),
  -- A version-1 "active" row has every box ticked and a PCP answer.
  add constraint weekly_insurance_check_active_checklist
    check (checklist_version is null or outcome <> 'active'
           or (box_active_coverage is true and box_payer_anthem is true and box_name_dob_match is true
               and box_transaction_line is true and box_coverage_dates_match is true
               and pcp_answer is not null)),
  -- The checklist is recorded only with "active".
  add constraint weekly_insurance_check_checklist_only_active
    check (outcome = 'active'
           or (box_active_coverage is null and box_payer_anthem is null and box_name_dob_match is null
               and box_transaction_line is null and box_coverage_dates_match is null
               and pcp_answer is null and pcp_note is null));

-- ── 2. PCP in the CRM ───────────────────────────────────────────────────────
create or replace function public.resident_has_crm_pcp(p_resident_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select coalesce((
    select r.pcp_status = 'cheema'
        or (r.pcp_status = 'existing' and nullif(btrim(r.current_pcp_name), '') is not null)
    from public.resident r
    where r.id = p_resident_id
  ), false);
$$;

revoke all on function public.resident_has_crm_pcp(uuid) from public, anon, authenticated;

-- ── 3. task plumbing ────────────────────────────────────────────────────────
-- At most one OPEN correction / follow-up per resident; at most one chase copy
-- per (follow-up, person).
create unique index if not exists uq_task_pcp_crm_correction_open
  on public.task (resident_id)
  where task_type = 'pcp_crm_correction' and status in ('pending', 'rework', 'submitted');

create unique index if not exists uq_task_pcp_followup_open
  on public.task (resident_id)
  where task_type = 'pcp_followup' and status in ('pending', 'rework', 'submitted');

create unique index if not exists uq_task_pcp_chase_home_once
  on public.task (source_entity_id, assigned_to)
  where task_type = 'pcp_chase_home';

-- The platform owner (first active app_manager login): assigned_by on every
-- generated task, and the fallback assignee.
create or replace function public.weekly_insurance_platform_owner()
returns uuid
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select up.id
    from public.functional_assignment fa
    join public.user_profile up on lower(up.email) = lower(fa.user_email)
   where public.normalize_role(fa.assigned_role) = 'app_manager'
     and coalesce(up.is_active, false)
   order by up.created_at, lower(up.email)
   limit 1;
$$;

revoke all on function public.weekly_insurance_platform_owner() from public, anon, authenticated;

-- The RSC: by PRIMARY role, never by name or email.
create or replace function public.weekly_insurance_rsc_assignee()
returns table (user_id uuid, email text, is_fallback boolean)
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
begin
  return query
  select up.id, lower(up.email), false
    from public.functional_assignment fa
    join public.user_profile up on lower(up.email) = lower(fa.user_email)
   where public.normalize_role(fa.assigned_role) = 'resident_services_coordinator'
     and coalesce(up.is_active, false)
     and not coalesce(up.exclude_from_task_assignment, false)
   order by up.created_at, lower(up.email)
   limit 1;
  if found then
    return;
  end if;
  return query
  select up.id, lower(up.email), true
    from public.user_profile up
   where up.id = public.weekly_insurance_platform_owner();
end;
$$;

revoke all on function public.weekly_insurance_rsc_assignee() from public, anon, authenticated;

-- Compliance managers for a home: by PRIMARY role, with care_home_id = that
-- home; none there → every active compliance manager; none at all → the
-- platform owner (routed_by 'fallback_platform_owner').
create or replace function public.pcp_chase_recipients(p_facility_id uuid)
returns table (user_id uuid, email text, routed_by text)
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
begin
  if p_facility_id is not null then
    return query
    select distinct on (up.id) up.id, lower(up.email), 'home_compliance_manager'::text
      from public.functional_assignment fa
      join public.user_profile up on lower(up.email) = lower(fa.user_email)
     where public.normalize_role(fa.assigned_role) = 'compliance_manager'
       and coalesce(up.is_active, false)
       and not coalesce(up.exclude_from_task_assignment, false)
       and nullif(btrim(fa.care_home_id), '') = p_facility_id::text
     order by up.id;
    if found then
      return;
    end if;
  end if;

  return query
  select distinct on (up.id) up.id, lower(up.email), 'all_compliance_managers'::text
    from public.functional_assignment fa
    join public.user_profile up on lower(up.email) = lower(fa.user_email)
   where public.normalize_role(fa.assigned_role) = 'compliance_manager'
     and coalesce(up.is_active, false)
     and not coalesce(up.exclude_from_task_assignment, false)
   order by up.id;
  if found then
    return;
  end if;

  return query
  select up.id, lower(up.email), 'fallback_platform_owner'::text
    from public.user_profile up
   where up.id = public.weekly_insurance_platform_owner();
end;
$$;

revoke all on function public.pcp_chase_recipients(uuid) from public, anon, authenticated;

-- The resident's current home: Assignment → Bed → Room → Facility.
create or replace function public.weekly_insurance_resident_home(p_resident_id uuid)
returns uuid
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select ro.facility_id
    from public.assignment a
    join public.bed b on b.id = a.bed_id
    join public.room ro on ro.id = b.room_id
   where a.resident_id = p_resident_id and a.status = 'active'
   order by a.start_date desc nulls last, a.id
   limit 1;
$$;

revoke all on function public.weekly_insurance_resident_home(uuid) from public, anon, authenticated;

-- Insert one generated task with its 'created' event, the routing warning when
-- it fell back, and the task_assigned alert (picked up by the next-morning
-- send-alert-task-emails digest). Returns NULL when the open/once index
-- already holds an equivalent task.
create or replace function public.weekly_insurance_raise_task(
  p_task_type          text,
  p_resident_id        uuid,
  p_facility_id        uuid,
  p_client_name        text,
  p_title              text,
  p_description        text,
  p_acceptance         text,
  p_due                date,
  p_assignee           uuid,
  p_source_entity_type text,
  p_source_entity_id   uuid,
  p_event_detail       text,
  p_fallback           boolean
)
returns uuid
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_task uuid;
begin
  if p_assignee is null then
    return null;
  end if;

  begin
    insert into public.task (
      task_type, source, source_entity_type, source_entity_id,
      resident_id, facility_id, client_name,
      title, description, acceptance_criteria,
      due_date, status, priority, assigned_to, assigned_by, reviewer_id, last_activity_at)
    values (
      p_task_type, 'auto', p_source_entity_type, p_source_entity_id,
      p_resident_id, p_facility_id, p_client_name,
      p_title, p_description, p_acceptance,
      p_due, 'pending', 'normal', p_assignee, public.weekly_insurance_platform_owner(), p_assignee, now())
    returning id into v_task;
  exception when unique_violation then
    return null;
  end;

  insert into public.task_event (task_id, event, to_status, actor_id, detail)
  values (v_task, 'created', 'pending', auth.uid(), p_event_detail);

  if p_fallback then
    insert into public.task_event (task_id, event, actor_id, detail)
    values (v_task, 'routing_warning', null,
            'No active login holds the role this task routes to — assigned to the platform owner instead');
  end if;

  insert into public.system_alert (
    alert_type, alert_domain, severity, assigned_to_user_id,
    title, description, action_url, context_key,
    source_entity_type, source_entity_id, triggered_by_action, escalation_status,
    task_id, resident_id, facility_id, promotable)
  values (
    'task_assigned', 'task', 'info', p_assignee::text,
    'New task: ' || p_title || ' (due ' || p_due::text || ')',
    'Done when: ' || p_acceptance,
    '/tasks?task=' || v_task::text, 'task_assigned_' || v_task::text,
    'task', v_task::text, p_task_type, 'none',
    v_task, p_resident_id, p_facility_id, false);

  return v_task;
end;
$$;

revoke all on function public.weekly_insurance_raise_task(text, uuid, uuid, text, text, text, text, date, uuid, text, uuid, text, boolean)
  from public, anon, authenticated;

-- ── 4. record a check (replaces the 5-argument version) ─────────────────────
-- Everything the PR 1 version checked is checked here unchanged (role, scope,
-- screenshot path, the file existing in the bucket and owned by the caller,
-- note for unable_to_verify, lapse link, one counting check per week, one
-- screenshot per check). Added: the checklist and the PCP answer.
drop function if exists public.record_weekly_insurance_check(uuid, text, text, text, uuid);

create or replace function public.record_weekly_insurance_check(
  p_resident_id              uuid,
  p_outcome                  text,
  p_screenshot_path          text,
  p_note                     text    default null,
  p_lapse_event_id           uuid    default null,
  p_box_active_coverage      boolean default null,
  p_box_payer_anthem         boolean default null,
  p_box_name_dob_match       boolean default null,
  p_box_transaction_line     boolean default null,
  p_box_coverage_dates_match boolean default null,
  p_pcp_answer               text    default null,
  p_pcp_note                 text    default null
)
returns uuid
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_uid      uuid := auth.uid();
  v_today    date := (now() at time zone 'America/Los_Angeles')::date;
  v_week     date := public.weekly_insurance_week_start((now() at time zone 'America/Los_Angeles')::date);
  v_path     text := nullif(btrim(p_screenshot_path), '');
  v_note     text := nullif(btrim(p_note), '');
  v_pcp      text := nullif(btrim(p_pcp_answer), '');
  v_pcp_note text := nullif(btrim(p_pcp_note), '');
  v_missing  text[] := '{}';
  v_id       uuid;
  v_name     text;
  v_home     uuid;
  v_rsc      record;
  v_open     uuid;
  v_task     uuid;
  v_kind     text;
begin
  if v_uid is null or not public.can_record_weekly_insurance_check() then
    raise exception 'Only Resident Services, executives, the office manager or accounting may record a weekly insurance check.'
      using errcode = '42501';
  end if;

  if p_outcome is null or p_outcome not in ('active', 'lapsed', 'unable_to_verify') then
    raise exception 'Outcome must be active, lapsed or unable_to_verify.' using errcode = '22023';
  end if;

  if p_resident_id is null
     or not exists (select 1 from public.weekly_insurance_check_scope() s where s.resident_id = p_resident_id) then
    raise exception 'This resident is not on the Weekly Insurance Check list.' using errcode = '22023';
  end if;

  if v_path is null then
    raise exception 'A screenshot is required.' using errcode = '22023';
  end if;

  if v_path !~ ('^' || v_week::text || '/' || p_resident_id::text
                || '/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(png|jpg|jpeg|webp)$') then
    raise exception 'Screenshot path must be %/%/<uuid>.png (or .jpg/.jpeg/.webp).', v_week, p_resident_id
      using errcode = '22023';
  end if;

  -- The file must exist in the private bucket and have been uploaded by the caller.
  if not exists (
    select 1 from storage.objects o
    where o.bucket_id = 'insurance-check-proofs'
      and o.name = v_path
      and (o.owner = v_uid or o.owner_id = v_uid::text)
  ) then
    raise exception 'Screenshot not found. Upload it first.' using errcode = '22023';
  end if;

  if p_outcome = 'unable_to_verify' and v_note is null then
    raise exception 'Unable to verify needs a note saying why.' using errcode = '22023';
  end if;

  if p_outcome = 'lapsed' then
    if p_lapse_event_id is null then
      raise exception 'Lapsed needs the coverage lapse that was just recorded.' using errcode = '22023';
    end if;
    if not exists (
      select 1 from public.coverage_lapse_event e
      where e.id = p_lapse_event_id and e.resident_id = p_resident_id::text
    ) then
      raise exception 'That coverage lapse does not belong to this resident.' using errcode = '22023';
    end if;
  elsif p_lapse_event_id is not null then
    raise exception 'A coverage lapse can only be linked to a lapsed outcome.' using errcode = '22023';
  end if;

  -- ── checklist ──
  if p_outcome = 'active' then
    if p_box_active_coverage is not true then v_missing := v_missing || 'Active Coverage in green'::text; end if;
    if p_box_payer_anthem is not true then v_missing := v_missing || 'payer is Anthem Blue Cross'::text; end if;
    if p_box_name_dob_match is not true then v_missing := v_missing || 'name and date of birth match'::text; end if;
    if p_box_transaction_line is not true then v_missing := v_missing || 'Transaction ID / Time line shown'::text; end if;
    if p_box_coverage_dates_match is not true then v_missing := v_missing || 'coverage dates match the CRM'::text; end if;
    if cardinality(v_missing) > 0 then
      raise exception 'Verified active needs every required box ticked. Missing: %.', array_to_string(v_missing, '; ')
        using errcode = '22023';
    end if;
    if v_pcp is null or v_pcp not in ('matches', 'does_not_match', 'not_verified') then
      raise exception 'Verified active needs one PCP answer: matches, does not match, or no PCP / could not verify.'
        using errcode = '22023';
    end if;
    if v_pcp <> 'matches' and v_pcp_note is null then
      raise exception 'This PCP answer needs a short note.' using errcode = '22023';
    end if;
  elsif p_box_active_coverage is not null or p_box_payer_anthem is not null or p_box_name_dob_match is not null
        or p_box_transaction_line is not null or p_box_coverage_dates_match is not null
        or v_pcp is not null or v_pcp_note is not null then
    raise exception 'The checklist and PCP answer are recorded only with Verified active.' using errcode = '22023';
  end if;

  -- Serialise concurrent saves for the same resident/week, then refuse a
  -- second counting check (the unique index is the backstop).
  perform pg_advisory_xact_lock(hashtext('weekly_insurance_check:' || p_resident_id::text || ':' || v_week::text));

  if exists (
    select 1 from public.weekly_insurance_check c
    where c.resident_id = p_resident_id
      and c.week_start = v_week
      and c.review_status <> 'wrong'
      and c.outcome <> 'unable_to_verify'
  ) then
    raise exception 'This resident has already been checked this week.' using errcode = '23505';
  end if;

  if exists (select 1 from public.weekly_insurance_check c where c.screenshot_path = v_path) then
    raise exception 'That screenshot is already attached to another check.' using errcode = '23505';
  end if;

  insert into public.weekly_insurance_check
    (resident_id, week_start, checked_at, checked_by, outcome, screenshot_path, note, lapse_event_id,
     checklist_version, box_active_coverage, box_payer_anthem, box_name_dob_match,
     box_transaction_line, box_coverage_dates_match, pcp_answer, pcp_note)
  values
    (p_resident_id, v_week, now(), v_uid, p_outcome, v_path, v_note, p_lapse_event_id,
     1, p_box_active_coverage, p_box_payer_anthem, p_box_name_dob_match,
     p_box_transaction_line, p_box_coverage_dates_match,
     case when p_outcome = 'active' then v_pcp end,
     case when p_outcome = 'active' and v_pcp <> 'matches' then v_pcp_note end)
  returning id into v_id;

  -- ── PCP tasks ──
  if p_outcome = 'active' and v_pcp in ('does_not_match', 'not_verified') then
    v_kind := case v_pcp when 'does_not_match' then 'pcp_crm_correction' else 'pcp_followup' end;

    -- One open task of this kind per resident: a repeat answer is logged on it.
    perform pg_advisory_xact_lock(hashtext(v_kind || ':' || p_resident_id::text));
    select t.id into v_open
      from public.task t
     where t.task_type = v_kind
       and t.resident_id = p_resident_id
       and t.status in ('pending', 'rework', 'submitted')
     limit 1;

    if v_open is not null then
      insert into public.task_event (task_id, event, actor_id, detail)
      values (v_open, 'verification_recorded', v_uid,
              format('Weekly insurance check (week of %s) answered the PCP again: %s — %s',
                     v_week, replace(v_pcp, '_', ' '), v_pcp_note));
      update public.task set last_activity_at = now() where id = v_open;
    else
      select btrim(coalesce(r.first_name, '') || ' ' || coalesce(r.last_name, '')) into v_name
        from public.resident r where r.id = p_resident_id;
      v_home := public.weekly_insurance_resident_home(p_resident_id);
      select * into v_rsc from public.weekly_insurance_rsc_assignee();

      if v_kind = 'pcp_crm_correction' then
        v_task := public.weekly_insurance_raise_task(
          'pcp_crm_correction', p_resident_id, v_home, v_name,
          'Correct PCP in CRM — ' || v_name,
          'The weekly insurance check (week of ' || v_week::text || ') found that the PCP on Availity does not match the CRM. '
            || 'Note from the check: ' || v_pcp_note,
          'The PCP on this resident''s PCP & Transportation tab matches the PCP Anthem shows.',
          public.add_business_days(v_today, 3), v_rsc.user_id,
          'weekly_insurance_check', v_id,
          format('PCP does not match · weekly insurance check %s · assigned to %s', v_week, v_rsc.email),
          coalesce(v_rsc.is_fallback, false));
      else
        v_task := public.weekly_insurance_raise_task(
          'pcp_followup', p_resident_id, v_home, v_name,
          'Get PCP from home — ' || v_name,
          'The weekly insurance check (week of ' || v_week::text || ') could not confirm a PCP for this resident. '
            || 'The insurance check still counts. Note from the check: ' || v_pcp_note || '. '
            || 'If the home has not provided a PCP by the due date, close this from the Weekly Insurance Check page '
            || 'as "Home did not provide PCP".',
          'A PCP is entered on this resident''s PCP & Transportation tab.',
          v_today + 14, v_rsc.user_id,
          'weekly_insurance_check', v_id,
          format('No PCP / could not verify · weekly insurance check %s · assigned to %s', v_week, v_rsc.email),
          coalesce(v_rsc.is_fallback, false));
      end if;
    end if;
  end if;

  return v_id;
end;
$$;

revoke all on function public.record_weekly_insurance_check(uuid, text, text, text, uuid, boolean, boolean, boolean, boolean, boolean, text, text)
  from public, anon;
grant execute on function public.record_weekly_insurance_check(uuid, text, text, text, uuid, boolean, boolean, boolean, boolean, boolean, text, text)
  to authenticated;

-- One chase per follow-up, ever: the shared path for the "Home did not provide
-- PCP" close and the backstop sweep. Same recipients, same once-ever guard,
-- same weekly_insurance_raise_task(). p_today is the Pacific date the chase is
-- raised on (the sweep can pin it for a dry run or a test).
create or replace function public.pcp_raise_chase(p_followup_id uuid, p_today date, p_dry_run boolean, p_reason text)
returns table (action text, followup_task_id uuid, resident_name text, assignee_email text, routed_by text)
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_f     record;
  v_home  uuid;
  v_task  uuid;
  v_days  integer;
  v_ago   text;
  c       record;
begin
  select t.id, t.resident_id, t.facility_id,
         (t.created_at at time zone 'America/Los_Angeles')::date as raised_on,
         btrim(coalesce(r.first_name, '') || ' ' || coalesce(r.last_name, '')) as name
    into v_f
    from public.task t
    join public.resident r on r.id = t.resident_id
   where t.id = p_followup_id and t.task_type = 'pcp_followup';
  if not found then
    return;
  end if;

  if not p_dry_run then
    -- Serialise the close and the sweep for the same follow-up.
    perform pg_advisory_xact_lock(hashtext('pcp_chase:' || p_followup_id::text));
  end if;

  -- ONE chase per follow-up, ever (any recipient, any status).
  if exists (select 1 from public.task t where t.task_type = 'pcp_chase_home' and t.source_entity_id = p_followup_id) then
    return query select 'skipped: chase already raised'::text, v_f.id, v_f.name, null::text, null::text;
    return;
  end if;

  v_days := greatest(p_today - v_f.raised_on, 0);
  v_ago  := case v_days when 0 then 'today' when 1 then '1 day ago' else v_days || ' days ago' end;
  v_home := coalesce(public.weekly_insurance_resident_home(v_f.resident_id), v_f.facility_id);

  for c in select * from public.pcp_chase_recipients(v_home) loop
    if p_dry_run then
      return query select 'would create'::text, v_f.id, v_f.name, c.email, c.routed_by;
      continue;
    end if;
    v_task := public.weekly_insurance_raise_task(
      'pcp_chase_home', v_f.resident_id, v_home, v_f.name,
      'Chase home for PCP — ' || v_f.name,
      'Resident Services asked the home for this resident''s PCP ' || v_ago
        || ' (follow-up raised ' || to_char(v_f.raised_on, 'Mon FMDD, YYYY') || ') and no PCP is on file yet. '
        || 'Follow up with the home and make sure the PCP is entered on the PCP & Transportation tab. '
        || 'One person marking this done closes everyone''s copy.',
      'The home has provided the PCP and it is entered on the resident''s PCP & Transportation tab.',
      p_today + 7, c.user_id,
      'task', v_f.id,
      format('PCP follow-up %s · %s · routed: %s · assigned to %s', v_f.id, p_reason, c.routed_by, c.email),
      c.routed_by = 'fallback_platform_owner');
    return query select case when v_task is null then 'skipped: already created' else 'created' end,
                        v_f.id, v_f.name, c.email, c.routed_by;
  end loop;
end;
$$;

revoke all on function public.pcp_raise_chase(uuid, date, boolean, text) from public, anon, authenticated;

-- ── 5. pcp_followup closes only with a PCP, or as the home's gap ────────────
create or replace function public.task_pcp_followup_guard()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if new.status in ('submitted', 'approved')
     and old.status not in ('submitted', 'approved')
     and coalesce(current_setting('app.pcp_home_gap_close', true), '') <> 'on'
     and not public.resident_has_crm_pcp(new.resident_id) then
    raise exception 'This PCP follow-up closes when a PCP is entered on the resident''s PCP & Transportation tab, or, once it is due, as "Home did not provide PCP" from the Weekly Insurance Check page.'
      using errcode = 'check_violation';
  end if;
  return new;
end;
$$;

revoke all on function public.task_pcp_followup_guard() from public, anon, authenticated;

create trigger trg_task_pcp_followup_guard
  before update of status on public.task
  for each row
  when (new.task_type = 'pcp_followup')
  execute function public.task_pcp_followup_guard();

create table if not exists public.pcp_home_gap (
  id               uuid primary key default gen_random_uuid(),
  resident_id      uuid not null references public.resident(id),
  facility_id      uuid references public.facility(id),
  followup_task_id uuid not null unique references public.task(id),
  check_id         uuid references public.weekly_insurance_check(id),
  note             text not null check (nullif(btrim(note), '') is not null),
  closed_by        uuid not null references public.user_profile(id),
  closed_at        timestamptz not null default now()
);

create index if not exists pcp_home_gap_facility_idx on public.pcp_home_gap (facility_id, closed_at);

alter table public.pcp_home_gap enable row level security;
revoke all on table public.pcp_home_gap from public, anon, authenticated;
grant select on table public.pcp_home_gap to authenticated;

create policy pcp_home_gap_select on public.pcp_home_gap
  for select to authenticated
  using (public.can_record_weekly_insurance_check());

create or replace function public.close_pcp_followup_home_gap(p_task_id uuid, p_note text)
returns void
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_uid   uuid := auth.uid();
  v_today date := (now() at time zone 'America/Los_Angeles')::date;
  v_note  text := nullif(btrim(p_note), '');
  v_t     public.task%rowtype;
  v_text  text;
begin
  if v_uid is null then
    raise exception 'Sign in first.' using errcode = '42501';
  end if;

  select * into v_t from public.task where id = p_task_id for update;
  if not found or v_t.task_type is distinct from 'pcp_followup' then
    raise exception 'PCP follow-up task not found.' using errcode = 'P0002';
  end if;
  if v_t.assigned_to is distinct from v_uid and not public.can_record_weekly_insurance_check() then
    raise exception 'Only the assignee or Resident Services may close this PCP follow-up.' using errcode = '42501';
  end if;
  if v_t.status not in ('pending', 'rework', 'submitted') then
    raise exception 'This PCP follow-up is already closed.' using errcode = '23505';
  end if;
  if v_t.due_date > v_today then
    raise exception 'Not due yet: "Home did not provide PCP" can be used from %.', v_t.due_date using errcode = '22023';
  end if;
  if public.resident_has_crm_pcp(v_t.resident_id) then
    raise exception 'A PCP is now on file for this resident. Use Mark done on the task instead.' using errcode = '22023';
  end if;
  if v_note is null then
    raise exception 'Home did not provide PCP needs a note.' using errcode = '22023';
  end if;

  v_text := 'Home did not provide PCP: ' || v_note;

  perform set_config('app.pcp_home_gap_close', 'on', true);
  update public.task
     set status           = 'approved',
         reviewed_at      = coalesce(reviewed_at, now()),
         closed_at        = coalesce(closed_at, now()),
         last_activity_at = now(),
         review_note      = v_text
   where id = p_task_id;
  perform set_config('app.pcp_home_gap_close', '', true);

  insert into public.task_event (task_id, event, from_status, to_status, actor_id, detail)
  values (p_task_id, 'approved', v_t.status, 'approved', v_uid, v_text);

  insert into public.pcp_home_gap (resident_id, facility_id, followup_task_id, check_id, note, closed_by)
  values (v_t.resident_id,
          coalesce(public.weekly_insurance_resident_home(v_t.resident_id), v_t.facility_id),
          p_task_id,
          case when v_t.source_entity_type = 'weekly_insurance_check' then v_t.source_entity_id end,
          v_note, v_uid);

  update public.system_alert a
     set resolved_at = now(), resolved_by = 'pcp_home_gap_close'
   where a.resolved_at is null and a.task_id = p_task_id;

  -- The home did not provide the PCP: chase it now (no cron needed).
  perform * from public.pcp_raise_chase(p_task_id, v_today, false, 'closed as Home did not provide PCP');
end;
$$;

revoke all on function public.close_pcp_followup_home_gap(uuid, text) from public, anon;
grant execute on function public.close_pcp_followup_home_gap(uuid, text) to authenticated;

create or replace function public.list_pcp_home_gaps(p_from date default null, p_to date default null)
returns table (
  id               uuid,
  resident_id      uuid,
  resident_name    text,
  facility_id      uuid,
  home_number      text,
  home_name        text,
  followup_task_id uuid,
  note             text,
  closed_by_name   text,
  closed_at        timestamptz
)
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
begin
  if not public.can_record_weekly_insurance_check() then
    raise exception 'Only Resident Services, executives, the office manager or accounting may list PCP gaps.'
      using errcode = '42501';
  end if;
  return query
  select g.id, g.resident_id,
         btrim(coalesce(r.first_name, '') || ' ' || coalesce(r.last_name, '')),
         g.facility_id, f.home_number, f.name, g.followup_task_id, g.note,
         coalesce(nullif(btrim(coalesce(up.first_name, '') || ' ' || coalesce(up.last_name, '')), ''), up.email),
         g.closed_at
    from public.pcp_home_gap g
    join public.resident r on r.id = g.resident_id
    left join public.facility f on f.id = g.facility_id
    left join public.user_profile up on up.id = g.closed_by
   where (p_from is null or (g.closed_at at time zone 'America/Los_Angeles')::date >= p_from)
     and (p_to is null or (g.closed_at at time zone 'America/Los_Angeles')::date <= p_to)
   order by g.closed_at desc;
end;
$$;

revoke all on function public.list_pcp_home_gaps(date, date) from public, anon;
grant execute on function public.list_pcp_home_gaps(date, date) to authenticated;

-- Open follow-ups for the Weekly Insurance Check page.
create or replace function public.get_open_pcp_followups()
returns table (
  task_id          uuid,
  resident_id      uuid,
  resident_name    text,
  home_name        text,
  due_date         date,
  assigned_to      uuid,
  assigned_to_name text,
  has_crm_pcp      boolean,
  is_due           boolean,
  chase_raised     boolean,
  description      text
)
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_today date := (now() at time zone 'America/Los_Angeles')::date;
begin
  if not public.can_record_weekly_insurance_check() then
    raise exception 'Only Resident Services, executives, the office manager or accounting may open the Weekly Insurance Check.'
      using errcode = '42501';
  end if;
  return query
  select t.id, t.resident_id,
         btrim(coalesce(r.first_name, '') || ' ' || coalesce(r.last_name, '')),
         f.name, t.due_date, t.assigned_to,
         coalesce(nullif(btrim(coalesce(up.first_name, '') || ' ' || coalesce(up.last_name, '')), ''), up.email),
         public.resident_has_crm_pcp(t.resident_id),
         t.due_date <= v_today,
         exists (select 1 from public.task c where c.task_type = 'pcp_chase_home' and c.source_entity_id = t.id),
         t.description
    from public.task t
    join public.resident r on r.id = t.resident_id
    left join public.facility f on f.id = coalesce(public.weekly_insurance_resident_home(t.resident_id), t.facility_id)
    left join public.user_profile up on up.id = t.assigned_to
   where t.task_type = 'pcp_followup'
     and t.status in ('pending', 'rework', 'submitted')
   order by t.due_date, r.last_name, r.first_name;
end;
$$;

revoke all on function public.get_open_pcp_followups() from public, anon;
grant execute on function public.get_open_pcp_followups() to authenticated;

-- ── 6. chase backstop (daily sweep, cron registered INACTIVE) ───────────────
-- Follow-ups still OPEN at/after their due date with no PCP. A follow-up the
-- RSC closed as "Home did not provide PCP" already got its chase at close.
create or replace function public.pcp_followup_chase_sweep(p_dry_run boolean default true, p_today date default null)
returns table (action text, followup_task_id uuid, resident_name text, assignee_email text, routed_by text)
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_today date := coalesce(p_today, (now() at time zone 'America/Los_Angeles')::date);
  f       record;
begin
  for f in
    select t.id, t.resident_id,
           btrim(coalesce(r.first_name, '') || ' ' || coalesce(r.last_name, '')) as name
      from public.task t
      join public.resident r on r.id = t.resident_id
     where t.task_type = 'pcp_followup'
       and t.status in ('pending', 'rework', 'submitted')
       and t.due_date <= v_today
     order by t.due_date, t.id
  loop
    if public.resident_has_crm_pcp(f.resident_id) then
      return query select 'skipped: PCP now on file'::text, f.id, f.name, null::text, null::text;
      continue;
    end if;
    return query select * from public.pcp_raise_chase(f.id, v_today, p_dry_run, 'unresolved at its due date');
  end loop;
end;
$$;

revoke all on function public.pcp_followup_chase_sweep(boolean, date) from public, anon, authenticated;

-- One person's Mark done closes the other copies of the same chase.
create or replace function public.task_close_pcp_chase_siblings()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_closer uuid := coalesce(auth.uid(), new.assigned_to);
  v_name   text;
  v_note   text;
  v_sib    record;
begin
  if new.source_entity_id is null then
    return null;
  end if;
  select nullif(btrim(btrim(coalesce(up.first_name, '')) || ' ' || btrim(coalesce(up.last_name, ''))), '')
    into v_name from public.user_profile up where up.id = v_closer;
  v_note := 'Closed automatically - done by ' || coalesce(v_name, 'another assignee') || ' on '
            || to_char(now() at time zone 'America/Los_Angeles', 'Mon FMDD, FMHH12:MI AM') || ' PT';

  for v_sib in
    select t.id, t.status from public.task t
     where t.task_type = 'pcp_chase_home'
       and t.source_entity_id = new.source_entity_id
       and t.id <> new.id
       and t.status in ('pending', 'rework', 'submitted')
     for update
  loop
    update public.task t
       set status = 'approved', reviewed_at = coalesce(t.reviewed_at, now()), closed_at = coalesce(t.closed_at, now()),
           last_activity_at = now(), review_note = v_note
     where t.id = v_sib.id and t.status in ('pending', 'rework', 'submitted');
    if not found then
      continue;
    end if;
    insert into public.task_event (task_id, event, from_status, to_status, actor_id, detail)
    values (v_sib.id, 'approved', v_sib.status, 'approved', v_closer, v_note);
    update public.system_alert a set resolved_at = now(), resolved_by = 'pcp_chase_sibling_close'
     where a.resolved_at is null and a.task_id = v_sib.id;
  end loop;

  update public.system_alert a set resolved_at = now(), resolved_by = 'pcp_chase_done'
   where a.resolved_at is null and a.task_id = new.id;
  return null;
end;
$$;

revoke all on function public.task_close_pcp_chase_siblings() from public, anon, authenticated;

create trigger trg_task_close_pcp_chase_siblings
  after update of status on public.task
  for each row
  when (new.task_type = 'pcp_chase_home' and new.status = 'approved' and old.status is distinct from 'approved')
  execute function public.task_close_pcp_chase_siblings();

-- Registered INACTIVE. 15:25 UTC = 07:25 PST / 08:25 PDT, before the 15:50 UTC
-- send-alert-task-emails digest. Enable only after the owner approves.
do $$
declare
  v_jobid bigint;
begin
  if not exists (select 1 from pg_extension where extname = 'pg_cron') then
    raise notice 'pg_cron is not installed here — pcp-followup-chase-daily not scheduled';
    return;
  end if;
  if exists (select 1 from cron.job where jobname = 'pcp-followup-chase-daily') then
    perform cron.unschedule('pcp-followup-chase-daily');
  end if;
  v_jobid := cron.schedule('pcp-followup-chase-daily', '25 15 * * *',
                           'select public.pcp_followup_chase_sweep(false);');
  perform cron.alter_job(v_jobid, active := false);
end $$;

-- ── 7. worklist: + date of birth, Medi-Cal number, CRM PCP, CRM Anthem dates ─
-- Same role check and same rows as before; new columns only.
drop function if exists public.get_weekly_insurance_worklist(date);

create or replace function public.get_weekly_insurance_worklist(p_week_start date default null)
returns table (
  resident_id        uuid,
  resident_name      text,
  facility_id        uuid,
  home_number        text,
  home_name          text,
  insurer            text,
  scope_source       text,
  no_anthem_policy   boolean,
  last_checked_at    timestamptz,
  last_outcome       text,
  week_start         date,
  due_date           date,
  is_overdue         boolean,
  week_status        text,
  week_check_id      uuid,
  week_note          text,
  date_of_birth      date,
  medi_cal_cin       text,
  crm_pcp_status     text,
  crm_pcp_name       text,
  crm_has_pcp        boolean,
  anthem_start_date  date,
  anthem_end_date    date
)
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_today date := (now() at time zone 'America/Los_Angeles')::date;
  v_week  date := coalesce(p_week_start, public.weekly_insurance_week_start(v_today));
begin
  if not public.can_record_weekly_insurance_check() then
    raise exception 'Only Resident Services, executives, the office manager or accounting may open the Weekly Insurance Check.'
      using errcode = '42501';
  end if;
  if extract(isodow from v_week) <> 1 then
    raise exception 'week_start must be a Monday' using errcode = '22023';
  end if;

  return query
  with sc as (select * from public.weekly_insurance_check_scope()),
  home as (
    select sc.resident_id,
           (select ro.facility_id
              from public.assignment a
              join public.bed b on b.id = a.bed_id
              join public.room ro on ro.id = b.room_id
             where a.resident_id = sc.resident_id and a.status = 'active'
             order by a.start_date desc nulls last, a.id
             limit 1) as facility_id
    from sc
  ),
  wk as (
    select c.*
    from public.weekly_insurance_check c
    where c.week_start = v_week
  ),
  done as (
    select distinct on (wk.resident_id) wk.resident_id, wk.id
    from wk
    where wk.review_status <> 'wrong' and wk.outcome <> 'unable_to_verify'
    order by wk.resident_id, wk.checked_at desc
  ),
  latest as (
    select distinct on (wk.resident_id) wk.resident_id, wk.id, wk.outcome, wk.review_status, wk.note
    from wk
    order by wk.resident_id, wk.checked_at desc
  ),
  last_any as (
    select distinct on (c.resident_id) c.resident_id, c.checked_at, c.outcome
    from public.weekly_insurance_check c
    where c.review_status <> 'wrong'
    order by c.resident_id, c.checked_at desc
  ),
  anthem as (
    select distinct on (ip.resident_id) ip.resident_id, ip.insurance_start_date, ip.insurance_expiration_date
    from public.insurance_policy ip
    where ip.policy_name = 'Anthem Blue Cross (Medi-Cal)'
      and ip.status in ('active', 'renewed')
    order by ip.resident_id, ip.insurance_start_date desc nulls last, ip.created_at desc
  )
  select sc.resident_id,
         btrim(coalesce(r.first_name, '') || ' ' || coalesce(r.last_name, '')),
         h.facility_id,
         f.home_number,
         f.name,
         'Anthem Blue Cross (Medi-Cal)'::text,
         sc.scope_source,
         not sc.has_anthem,
         la.checked_at,
         la.outcome,
         v_week,
         (v_week + 4)::date,
         (d.id is null and v_today > v_week + 4),
         case
           when d.id is not null then 'done'
           when l.id is null then 'not_checked'
           when l.review_status = 'wrong' then 'reopened'
           when l.outcome = 'unable_to_verify' then 'unable_to_verify'
           else 'not_checked'
         end,
         coalesce(d.id, l.id),
         l.note,
         r.date_of_birth,
         nullif(btrim(r.medi_cal_cin), ''),
         r.pcp_status,
         case
           when r.pcp_status = 'cheema' then 'Cheema PCP'
           when r.pcp_status = 'existing' then nullif(btrim(r.current_pcp_name), '')
         end,
         public.resident_has_crm_pcp(sc.resident_id),
         an.insurance_start_date,
         an.insurance_expiration_date
  from sc
  join public.resident r on r.id = sc.resident_id
  left join home h on h.resident_id = sc.resident_id
  left join public.facility f on f.id = h.facility_id
  left join done d on d.resident_id = sc.resident_id
  left join latest l on l.resident_id = sc.resident_id
  left join last_any la on la.resident_id = sc.resident_id
  left join anthem an on an.resident_id = sc.resident_id
  order by r.last_name, r.first_name, sc.resident_id;
end;
$$;

revoke all on function public.get_weekly_insurance_worklist(date) from public, anon;
grant execute on function public.get_weekly_insurance_worklist(date) to authenticated;

notify pgrst, 'reload schema';
