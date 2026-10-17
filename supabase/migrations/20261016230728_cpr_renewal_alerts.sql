-- ─────────────────────────────────────────────────────────────────────────────
-- CPR/First Aid renewal reminders (PR 2 of 2). PR 1 (20261016122144) added
-- care_home_file.expiration_date and the Renewal Date box.
--
-- WHAT
--   1. NEW public.sync_cpr_renewal_alerts(p_as_of date default null), its
--      read-only helper public.cpr_renewal_due(p_as_of date), and
--      public.cpr_renewal_job_failed_alert(text). EXECUTE on all three is
--      revoked from public/anon/authenticated (pg_cron runs as postgres).
--      For each ACTIVE staff member's CURRENT CPR/First Aid card (latest
--      renewal date) it raises one system_alert per active compliance_manager
--      login (primary functional role) for the current stage only:
--        cpr_renewal_30       16–30 days left   info
--        cpr_renewal_15        8–15 days left   warning
--        cpr_renewal_7         0–7 days left    critical
--        cpr_renewal_expired   from the day after the date   critical
--      Each alert is addressed to ONE login: assigned_to_user_id set,
--      assigned_role NULL, notify_roles '{}' (each person sees only their own
--      copy in the Alert Center). context_key
--      'cpr_renewal:<file>:<stage>:<user>' is never raised twice, open or
--      resolved. Open reminders that no longer apply (next stage, newer card,
--      date changed/cleared, card removed, staff inactive, login no longer a
--      compliance manager) are resolved, and their tasks are cancelled in the
--      same step by a CPR-only UPDATE (alert and task type must both be one of
--      the four stage types).
--      Dates are Pacific time (CLAUDE.md §3 rule 10).
--   2. REPLACES public.refresh_compliance_alerts(): live text copied byte for
--      byte (md5 of the live definition 957a099fffe9e9094e4543f777371963,
--      2026-10-16), plus ONE guarded call to public.sync_cpr_renewal_alerts().
--      The guard is an exception block around that call only: a CPR failure
--      undoes only the CPR work (the other 8 calls are untouched and keep
--      their rows), the result line reads 'cpr_renewal: FAILED <error>', and
--      cpr_renewal_job_failed_alert() raises one open 'cpr_renewal_job_failed'
--      alert for executive_director. If even that alert can't be written, the
--      result line says so and the day's other work is still kept.
--      This is the first committed copy of this function; it was created in
--      live outside any migration. It still runs in the existing 7am job
--      (refresh-compliance-alerts-daily). No new scheduled job.
--   3. REPLACES public.promote_alerts_to_tasks(): last committed copy
--      (20260907141033, identical to live, prosrc md5 3592e7ea…) plus
--        • the 4 cpr_renewal_* types in the p_alert_types default (the daily
--          job calls promote_alerts_to_tasks(false), i.e. the default list);
--        • an alert with assigned_to_user_id becomes that login's task when
--          the login is active, otherwise the unchanged role path runs. The
--          two original types never set assigned_to_user_id (their writers
--          check_orphaned_timesheet_links / check_pay_period_coverage do not
--          write it; 0 live rows have it), so their result is unchanged;
--        • acceptance text for the 4 CPR types;
--        • due date = the card's renewal date for 30/15/7, today for expired.
--      Signature, return type, SECURITY DEFINER and search_path unchanged.
--
-- Not changed: send-alert-task-emails (it already mails every promoted alert
-- to its own assignee), any other alert function, any cron job, any table,
-- index or policy, and the grants on the two replaced functions (CREATE OR
-- REPLACE keeps them).
-- ─────────────────────────────────────────────────────────────────────────────

create or replace function public.cpr_renewal_due(p_as_of date)
returns table (file_id uuid, staff_id uuid, staff_name text, facility_id uuid, llc_id text,
               expiration_date date, days int, stage text, user_id uuid, ckey text)
language sql
stable
set search_path to 'public'
as $function$
  -- What is due on p_as_of: one row per (current card, current stage,
  -- active compliance_manager login). Read-only; used twice by
  -- sync_cpr_renewal_alerts().
  with cards as (
    -- Only the CURRENT card per staff member: the latest renewal date (ties
    -- broken by newest upload). An older card never fires, so a replaced
    -- card's remaining reminders stop and it never gets an expired alert.
    select distinct on (f.primary_entity_id)
           f.id file_id, s.id staff_id,
           trim(coalesce(s.first_name, '') || ' ' || coalesce(s.last_name, '')) staff_name,
           s.assigned_facility_id facility_id, fac.llc_id,
           f.expiration_date, (f.expiration_date - p_as_of) days
      from public.care_home_file f
      join public.staff s on s.id::text = f.primary_entity_id
      left join public.facility fac on fac.id = s.assigned_facility_id
     where f.card_title_or_source_group = 'CPR/First Aid'
       and f.primary_entity_type = 'staff'
       and f.expiration_date is not null
       and s.status = 'active'
     order by f.primary_entity_id, f.expiration_date desc, f.created_at desc, f.id desc
  ), staged as (
    -- Only the CURRENT stage; a date entered late does not back-fill the
    -- stages it skipped.
    select c.*,
           case when c.days < 0 then 'expired'
                when c.days <= 7 then '7'
                when c.days <= 15 then '15'
                when c.days <= 30 then '30' end stage
      from cards c
  ), managers as (
    select distinct up.id user_id
      from public.functional_assignment fa
      join public.user_profile up on lower(up.email) = lower(fa.user_email)
     where fa.assigned_role = 'compliance_manager'
       and coalesce(up.is_active, false)
  )
  select st.file_id, st.staff_id, st.staff_name, st.facility_id, st.llc_id,
         st.expiration_date, st.days, st.stage, m.user_id,
         'cpr_renewal:' || st.file_id || ':' || st.stage || ':' || m.user_id
    from staged st cross join managers m
   where st.stage is not null
$function$;

create or replace function public.sync_cpr_renewal_alerts(p_as_of date default null)
returns text
language plpgsql
set search_path to 'public'
as $function$
-- CPR/First Aid renewal reminders (PR 2 of 2). Runs inside the 7am
-- refresh_compliance_alerts() job. One alert per (card, stage, compliance
-- manager login); promote_alerts_to_tasks() turns each into that login's task
-- and send-alert-task-emails mails it.
--
-- p_as_of: test hook for dry runs only; the daily job passes nothing and the
-- date is today in Pacific time (CLAUDE.md §3 rule 10).
declare
  v_today date := coalesce(p_as_of, (now() at time zone 'America/Los_Angeles')::date);
  n_res int := 0; n_can int := 0; n_ins int := 0;
begin
  -- 1. Resolve every open CPR reminder that is no longer due: the next stage
  --    fired, a newer card was uploaded, the date was changed or cleared, the
  --    card was removed, the staff member went inactive, or the login is no
  --    longer a compliance manager. promote_alerts_to_tasks() then closes the
  --    task through resolve_alert_tasks().
  update public.system_alert sa
     set resolved_at = now(),
         resolved_by = 'sync_cpr_renewal_alerts',
         resolved_notes = case
           when exists (select 1 from public.cpr_renewal_due(v_today) d
                         where d.file_id::text = sa.source_entity_id
                           and d.user_id::text = sa.assigned_to_user_id)
             then 'Auto-resolved: the next CPR/First Aid reminder for this card replaced this one.'
           when exists (select 1 from public.care_home_file f
                          join public.care_home_file f2
                            on f2.primary_entity_id = f.primary_entity_id
                           and f2.card_title_or_source_group = 'CPR/First Aid'
                           and f2.id <> f.id
                           and f2.expiration_date > f.expiration_date
                         where f.id::text = sa.source_entity_id)
             then 'Auto-resolved: a newer CPR/First Aid card with a later renewal date was uploaded.'
           else 'Auto-resolved: this CPR/First Aid reminder no longer applies (date changed or cleared, card removed, or staff inactive).'
         end,
         updated_at = now()
   where sa.alert_domain = 'compliance'
     and sa.alert_type in ('cpr_renewal_30', 'cpr_renewal_15', 'cpr_renewal_7', 'cpr_renewal_expired')
     and sa.resolved_at is null
     and not exists (select 1 from public.cpr_renewal_due(v_today) d where d.ckey = sa.context_key);
  get diagnostics n_res = row_count;

  -- 1b. Cancel the tasks of CPR reminders that are now resolved, in this same
  --     7am step. CPR task types ONLY: both the alert and the task must be one
  --     of the four stage types. (The generic resolve_alert_tasks(), run later
  --     by promote_alerts_to_tasks(), then finds nothing left to cancel here.)
  update public.task t
     set status           = 'cancelled',
         closed_at        = now(),
         review_note      = coalesce(nullif(trim(a.resolved_notes), ''),
                                     'Closed automatically: the CPR/First Aid reminder was resolved.'),
         last_activity_at = now(),
         updated_at       = now()
    from public.system_alert a
   where a.task_id = t.id
     and a.alert_type in ('cpr_renewal_30', 'cpr_renewal_15', 'cpr_renewal_7', 'cpr_renewal_expired')
     and t.task_type  in ('cpr_renewal_30', 'cpr_renewal_15', 'cpr_renewal_7', 'cpr_renewal_expired')
     and a.resolved_at is not null
     and t.status not in ('approved', 'cancelled');
  get diagnostics n_can = row_count;

  -- 2. Insert what is due and has NEVER been raised (open or resolved), so a
  --    stage fires once per card per login, however often the job runs.
  insert into public.system_alert
    (alert_domain, alert_type, severity, assigned_role, notify_roles, assigned_to_user_id,
     resident_id, facility_id, llc_id, triggered_at, triggered_by_action, context_key,
     title, description, action_url, source_entity_type, source_entity_id, escalation_status)
  select 'compliance',
         'cpr_renewal_' || d.stage,
         case d.stage when '30' then 'info' when '15' then 'warning' else 'critical' end,
         null, '{}'::text[], d.user_id::text,
         null, d.facility_id, d.llc_id, now(), 'sync_cpr_renewal_alerts', d.ckey,
         case when d.stage = 'expired'
              then 'CPR/First Aid EXPIRED — ' || d.staff_name
              when d.days = 0 then 'CPR/First Aid renewal due TODAY — ' || d.staff_name
              else 'CPR/First Aid renewal due in ' || d.days
                   || case when d.days = 1 then ' day — ' else ' days — ' end || d.staff_name end,
         case when d.stage = 'expired'
              then 'CPR/First Aid card for ' || d.staff_name || ' expired on '
                   || to_char(d.expiration_date, 'FMMon FMDD, YYYY') || ' (' || abs(d.days)
                   || case when abs(d.days) = 1 then ' day' else ' days' end
                   || ' ago). Get a renewed card and upload it on their staff profile with the new renewal date.'
              else 'CPR/First Aid card for ' || d.staff_name || ' expires on '
                   || to_char(d.expiration_date, 'FMMon FMDD, YYYY') || ' (' || d.days
                   || case when d.days = 1 then ' day' else ' days' end
                   || '). Get a renewed card and upload it on their staff profile with the new renewal date.' end,
         '/staff/' || d.staff_id,
         'care_home_file', d.file_id::text, 'none'
    from public.cpr_renewal_due(v_today) d
   where not exists (select 1 from public.system_alert x where x.context_key = d.ckey)
  on conflict (context_key) where resolved_at is null do nothing;
  get diagnostics n_ins = row_count;

  return 'cpr_renewal: resolved=' || n_res || ' tasks_cancelled=' || n_can || ' inserted=' || n_ins;
end;
$function$;

create or replace function public.cpr_renewal_job_failed_alert(p_error text)
returns void
language plpgsql
set search_path to 'public'
as $function$
-- Called ONLY from the guard around sync_cpr_renewal_alerts() in
-- refresh_compliance_alerts(), when the CPR step throws. Makes the failure
-- visible as one open alert for the executive_director role.
--
-- No duplicates: there is at most ONE open failure alert (fixed context_key
-- 'cpr_renewal_job_failed', enforced by the partial unique index
-- system_alert_open_context_key_uidx on open rows). A failure on a later day
-- while it is still open updates that alert (latest error, last-failed date);
-- once someone resolves it, the next failure opens a new one.
declare
  v_today date := (now() at time zone 'America/Los_Angeles')::date;
  v_desc  text := 'The daily CPR/First Aid renewal reminder step failed (last failure: '
                  || to_char(v_today, 'FMMon FMDD, YYYY')
                  || ', Pacific). No CPR/First Aid reminders were raised or updated on that run; '
                  || 'the other compliance alerts ran normally. Error: '
                  || left(coalesce(nullif(trim(p_error), ''), '(no message)'), 500);
begin
  update public.system_alert
     set description = v_desc, severity = 'critical', triggered_at = now(), updated_at = now()
   where context_key = 'cpr_renewal_job_failed'
     and resolved_at is null;
  if not found then
    insert into public.system_alert
      (alert_domain, alert_type, severity, assigned_role, notify_roles, triggered_at,
       triggered_by_action, context_key, title, description, escalation_status)
    values
      ('compliance', 'cpr_renewal_job_failed', 'critical', 'executive_director', array['executive_director'], now(),
       'refresh_compliance_alerts', 'cpr_renewal_job_failed',
       'CPR/First Aid reminder job FAILED', v_desc, 'none')
    on conflict (context_key) where resolved_at is null do nothing;
  end if;
end;
$function$;

-- Only the daily job (pg_cron runs as postgres, the owner) calls these. Unlike
-- the older sync_* functions, they are not exposed to signed-in or anonymous
-- callers: sync_cpr_renewal_alerts(p_as_of) with a far-future date would
-- otherwise let any login raise reminders and tasks.
revoke execute on function public.cpr_renewal_due(date) from public, anon, authenticated;
revoke execute on function public.sync_cpr_renewal_alerts(date) from public, anon, authenticated;
revoke execute on function public.cpr_renewal_job_failed_alert(text) from public, anon, authenticated;

CREATE OR REPLACE FUNCTION public.refresh_compliance_alerts()
 RETURNS text
 LANGUAGE plpgsql
AS $function$
declare a text; b text; c text; d text; e text; f text; g text; h text; i text;
begin
  a := public.generate_compliance_alerts();
  b := public.sync_compliance_system_alerts();
  c := public.sync_income_followup_alerts();
  d := public.sync_motivecare_prep_alerts();
  e := public.sync_revised_sba_alerts();
  f := public.sync_insurance_address_verify_alerts();
  g := public.sync_insurance_renewal_due_alerts();
  h := public.sync_ils_auth_expiry_alerts();
  begin
    i := public.sync_cpr_renewal_alerts();
  exception when others then
    i := 'cpr_renewal: FAILED ' || sqlerrm;
    begin
      perform public.cpr_renewal_job_failed_alert(sqlerrm);
    exception when others then
      i := i || ' (failure alert not written: ' || sqlerrm || ')';
    end;
  end;
  return a||'  ||  '||b||'  ||  '||c||'  ||  '||d||'  ||  '||e||'  ||  '||f||'  ||  '||g||'  ||  '||h||'  ||  '||i;
end; $function$;

create or replace function public.promote_alerts_to_tasks(p_dry_run boolean DEFAULT true, p_alert_types text[] DEFAULT ARRAY['lost_timesheet_submission'::text, 'pay_period_gap'::text, 'cpr_renewal_30'::text, 'cpr_renewal_15'::text, 'cpr_renewal_7'::text, 'cpr_renewal_expired'::text])
 RETURNS TABLE(alert_id uuid, task_id uuid, assignee_email text, title text, action text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  r           record;
  v_today     date := (now() at time zone 'America/Los_Angeles')::date;
  v_assignee  uuid;
  v_email     text;
  v_task      uuid;
  v_due       date;
  v_ac        text;
  v_prio      text;
  v_acc       jsonb := '[]'::jsonb;
begin
  begin
    for r in
      select a.id, a.alert_type, a.severity, a.notify_roles, a.title, a.description,
             a.resident_id, a.facility_id, a.assigned_to_user_id, a.source_entity_id
        from public.system_alert a
       where a.resolved_at is null
         and a.task_id is null
         and coalesce(a.alert_type, '') not like 'task\_%'
         and a.alert_type is distinct from 'ach_enrollment_gap'
         and (p_alert_types is null or a.alert_type = any (p_alert_types))
         and coalesce(trim(a.title), '') <> ''
       order by a.triggered_at, a.id
    loop
      v_assignee := null; v_email := null;

      -- An alert addressed to ONE login (assigned_to_user_id) becomes that
      -- login's task, if it is active. Today only sync_cpr_renewal_alerts()
      -- writes such alerts into the promoted types; the two original types
      -- never set assigned_to_user_id, so they take the role path below
      -- exactly as before.
      if r.assigned_to_user_id is not null then
        select up.id, up.email
          into v_assignee, v_email
          from public.user_profile up
         where up.id::text = r.assigned_to_user_id
           and coalesce(up.is_active, false);
      end if;

      if v_assignee is null then
      select up.id, up.email
        into v_assignee, v_email
        from public.functional_assignment fa
        join public.user_profile up on lower(up.email) = lower(fa.user_email)
       where fa.assigned_role = any (coalesce(r.notify_roles, array[]::text[]))
         and coalesce(up.is_active, false)
         and (
           not exists (
             select 1 from public.functional_assignment fa2
              where lower(fa2.user_email) = lower(up.email)
                and lower(fa2.assigned_role) in ('app_manager', 'it_department'))
           or exists (
             select 1 from unnest(coalesce(r.notify_roles, array[]::text[])) x
              where lower(x) in ('app_manager', 'it_department'))
         )
       order by array_position(r.notify_roles, fa.assigned_role),
                up.created_at, lower(up.email)
       limit 1;
      end if;

      if v_assignee is null then
        select up.id, up.email
          into v_assignee, v_email
          from public.functional_assignment fa
          join public.user_profile up on lower(up.email) = lower(fa.user_email)
         where lower(fa.assigned_role) = 'executive_director'
           and coalesce(up.is_active, false)
           and not exists (
             select 1 from public.functional_assignment fa2
              where lower(fa2.user_email) = lower(up.email)
                and lower(fa2.assigned_role) in ('app_manager', 'it_department'))
         order by up.created_at, lower(up.email)
         limit 1;
      end if;

      if v_assignee is null then
        v_acc := v_acc || jsonb_build_object(
          'alert_id', r.id, 'task_id', null, 'assignee_email', null,
          'title', r.title, 'action', 'skipped: no assignee');
        continue;
      end if;

      v_ac := case r.alert_type
        when 'lost_timesheet_submission' then
          'Timecard located or re-issued, and the submission accounted for.'
        when 'orphaned_timesheet_link' then
          'Timecard located or re-issued, and the submission accounted for.'
        when 'pay_period_gap' then
          'Missing pay period created, or confirmed not needed.'
        when 'pay_period_coverage_gap' then
          'Missing pay period created, or confirmed not needed.'
        when 'cpr_renewal_30' then
          'New CPR/First Aid card uploaded with its renewal date entered.'
        when 'cpr_renewal_15' then
          'New CPR/First Aid card uploaded with its renewal date entered.'
        when 'cpr_renewal_7' then
          'New CPR/First Aid card uploaded with its renewal date entered.'
        when 'cpr_renewal_expired' then
          'New CPR/First Aid card uploaded with its renewal date entered.'
        else
          'Reviewed and resolved. Note what action was taken.'
      end;

      v_due := v_today;
      -- CPR/First Aid 30/15/7-day reminders are due on the renewal date itself
      -- (the card's expiration_date); the expired reminder is due today.
      if r.alert_type in ('cpr_renewal_30', 'cpr_renewal_15', 'cpr_renewal_7') then
        v_due := coalesce(
          (select f.expiration_date from public.care_home_file f
            where f.id::text = r.source_entity_id),
          v_today);
      end if;
      v_prio := case when r.severity = 'critical' then 'high' else 'normal' end;

      insert into public.task (
        title, description, acceptance_criteria, due_date, priority,
        source, source_entity_type, source_entity_id,
        task_type, assigned_to, status,
        resident_id, facility_id, last_activity_at)
      values (
        r.title, r.description, v_ac, v_due, v_prio,
        'system_alert', 'system_alert', r.id,
        r.alert_type, v_assignee, 'pending',
        r.resident_id, r.facility_id, now())
      returning id into v_task;

      update public.system_alert
         set task_id = v_task, updated_at = now()
       where id = r.id;

      v_acc := v_acc || jsonb_build_object(
        'alert_id', r.id, 'task_id', v_task, 'assignee_email', v_email,
        'title', r.title, 'action', case when p_dry_run then 'would create' else 'created' end);
    end loop;

    perform public.resolve_alert_tasks();
    perform public.sync_ach_setup_rollup_task();

    if p_dry_run then
      raise exception using errcode = 'ALRT1', message = 'dry_run_rollback';
    end if;
  exception
    when sqlstate 'ALRT1' then
      null;
  end;

  return query
    select (x->>'alert_id')::uuid, (x->>'task_id')::uuid,
           x->>'assignee_email', x->>'title', x->>'action'
      from jsonb_array_elements(v_acc) x;
end;
$function$;
