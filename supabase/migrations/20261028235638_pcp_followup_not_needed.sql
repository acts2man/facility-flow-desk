-- PCP follow-ups are not needed for Medicare - No PCP required or Bypass
-- residents (owner decisions 2026-10-27).
--
-- resident.pcp_status 'medicare_no_pcp' (Medicare - No PCP required, PR #963)
-- and 'override' (Bypass, expired or not) never get a pcp_followup task, a
-- pcp_home_gap row or a pcp_chase_home task. A "does not match" answer still
-- raises pcp_crm_correction for them. resident_has_crm_pcp() is NOT changed, so
-- the Weekly Insurance Check keeps showing the real CRM PCP status and the
-- "PCP now on file" badge keeps meaning a PCP is on file.
--
-- New: public.pcp_followup_not_needed(resident) — internal, no grants.
-- Replaced (same signatures, grants restated as they are live):
--   record_weekly_insurance_check  no pcp_followup when the answer is
--                                  not_verified and the resident is skipped
--   pcp_raise_chase                no chase for a skipped resident
--   task_pcp_followup_guard        Mark done allowed for a skipped resident
--                                  (a follow-up raised before a status change)
--   close_pcp_followup_home_gap    refused for a skipped resident (no home gap)
--   pcp_followup_chase_sweep       reports the skip
-- Each body is the text of 20261023160843_weekly_insurance_check_checklist_pcp.sql,
-- which matched live byte for byte on 2026-10-28 (md5 of pg_proc.prosrc), plus
-- only the lines marked above. No table, CHECK, index, grant or existing row
-- changes. The skipped list lives here and in PCP_FOLLOWUP_NOT_NEEDED_STATUSES
-- (src/lib/weeklyInsuranceCheck.js); weeklyInsuranceCheck.test.js fails if
-- they drift.
--
-- Proof: supabase/tests/weekly_insurance_check/03_pcp_followup_skip_rollback_test.sql
-- (live, BEGIN … ROLLBACK). Nothing in this file removes a function.

create or replace function public.pcp_followup_not_needed(p_resident_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select coalesce((
    select r.pcp_status in ('medicare_no_pcp', 'override')
    from public.resident r
    where r.id = p_resident_id
  ), false);
$$;

revoke all on function public.pcp_followup_not_needed(uuid) from public, anon, authenticated;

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
  -- Medicare - No PCP required and Bypass residents never get a pcp_followup
  -- (owner decision 2026-10-27). "Does not match" still raises a
  -- pcp_crm_correction for them. The check row above is recorded either way.
  if p_outcome = 'active'
     and (v_pcp = 'does_not_match'
          or (v_pcp = 'not_verified' and not public.pcp_followup_not_needed(p_resident_id))) then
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

  -- No chase for a resident who needs no PCP follow-up (Medicare / Bypass).
  if public.pcp_followup_not_needed(v_f.resident_id) then
    return query select 'skipped: no PCP follow-up needed'::text, v_f.id, v_f.name, null::text, null::text;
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
     and not public.resident_has_crm_pcp(new.resident_id)
     and not public.pcp_followup_not_needed(new.resident_id) then
    raise exception 'This PCP follow-up closes when a PCP is entered on the resident''s PCP & Transportation tab, or, once it is due, as "Home did not provide PCP" from the Weekly Insurance Check page.'
      using errcode = 'check_violation';
  end if;
  return new;
end;
$$;

revoke all on function public.task_pcp_followup_guard() from public, anon, authenticated;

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
  if public.pcp_followup_not_needed(v_t.resident_id) then
    raise exception 'No PCP follow-up is needed for this resident (Medicare - No PCP required, or Bypass). Use Mark done on the task instead.'
      using errcode = '22023';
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
    if public.pcp_followup_not_needed(f.resident_id) then
      return query select 'skipped: no PCP follow-up needed'::text, f.id, f.name, null::text, null::text;
      continue;
    end if;
    if public.resident_has_crm_pcp(f.resident_id) then
      return query select 'skipped: PCP now on file'::text, f.id, f.name, null::text, null::text;
      continue;
    end if;
    return query select * from public.pcp_raise_chase(f.id, v_today, p_dry_run, 'unresolved at its due date');
  end loop;
end;
$$;

revoke all on function public.pcp_followup_chase_sweep(boolean, date) from public, anon, authenticated;
