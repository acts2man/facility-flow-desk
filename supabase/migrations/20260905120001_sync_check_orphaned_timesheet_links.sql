-- ============================================================================
-- check_orphaned_timesheet_links() — sync the repo to production
-- ============================================================================
-- REPO HYGIENE, NOT A BEHAVIOUR CHANGE. On 2026-09-03 this function was fixed
-- DIRECTLY IN PRODUCTION with an ad-hoc migration that never landed here. The
-- repo carried no definition of it at all, so a fresh environment built from
-- these migrations got the cron job's target function missing entirely, and the
-- next migration that touched the function would have re-created it from
-- whatever an author remembered — silently reintroducing the bug below.
--
-- ⚠️ PRODUCTION ALREADY HAS THIS EXACT FUNCTION BODY. This migration exists so
-- the repo matches production and so a fresh environment builds correctly. It is
-- written to be a no-op against production: `create or replace` re-installs an
-- identical body, and the cron install below only schedules the job if it is not
-- already there (rather than the unschedule/re-schedule pattern used elsewhere),
-- so running this against production changes nothing.
--
-- WHAT WAS WRONG. The function watches for a SYMPTOM: a timesheet_link marked
-- 'used' — a status set only AFTER a timecard insert succeeds — with no timecard
-- behind it, i.e. a signed submission that has gone missing.
--
-- It matched timecard on staff_id + facility_id + work_date. A caregiver is paid
-- for a DAY, not for a home. When someone covers a home they were not scheduled
-- at, the link carries the scheduled facility and the timecard carries the one
-- they actually worked — so every coverage shift read as a lost submission.
--
-- THE FIX. Both timecard joins now match on staff_id + work_date ONLY.
-- THERE ARE TWO OF THEM: the detection loop, and the self-resolve UPDATE below
-- it. The old code had the three-column join in both places; miss the second and
-- the alerts stop closing themselves.
--
-- Everything else is unchanged: the 120-day window, the alert shape, the
-- context_key, severity, notify_roles, wording, and the 15:35 UTC cron schedule.
--
-- KNOWN DEVIATION, DELIBERATELY PRESERVED. `current_date - 120` is a bare UTC
-- date and so is technically at odds with the Pacific-date rule in CLAUDE.md §3.10.
-- It is left exactly as production has it: this migration's whole job is to make
-- the repo equal production, and a one-day wobble at the far edge of a 120-day
-- detector lookback changes nothing that matters. Fix it in its own change, not
-- in the sync that is supposed to prove the two are identical.
-- ============================================================================

create or replace function public.check_orphaned_timesheet_links()
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare r record; v_n int := 0;
begin
  -- A link marked 'used' means the portal accepted a submission: it is only set
  -- AFTER the timecard insert succeeds. So a used link with no timecard means a
  -- signed submission is GONE. Watches for the SYMPTOM, whatever the cause.
  --
  -- MATCHED ON staff_id + work_date ONLY — deliberately NOT facility_id.
  -- A caregiver is paid for a DAY, not for a home. When someone covers a home
  -- they were not scheduled at, the link carries the scheduled facility and the
  -- timecard carries the one they actually worked. Joining on facility_id read
  -- every one of those coverage shifts as a lost submission. On 2026-09-02 that
  -- was the ONLY row this function flagged (Asena Motubula, 08/15: link at
  -- #19 Villa Natomas, timecard at #25 Sacramento Senior Living, status paid) —
  -- a false positive, and very likely the same explanation for the 08/13
  -- "11 days / 5 caregivers / ~$3,390" report, whose missing audit_log delete
  -- entries were the tell that nothing was ever deleted.
  --
  -- A timecard filed against a different home than the board IS a real problem —
  -- it pays the wrong LLC — but it is a MISFILED submission, not a lost one, and
  -- it needs its own alert with its own message. It does not belong here.
  for r in
    select tl.id as link_id, tl.staff_id, sa.service_date, sa.facility_id,
           s.first_name||' '||s.last_name as worker,
           coalesce(l.dba_name, l.name) as company, f.name as home,
           tl.used_at, coalesce(s.pay_rate,0) as rate
    from timesheet_link tl
    join schedule_assignment sa on sa.id = tl.schedule_assignment_id
    join staff s on s.id = tl.staff_id
    join facility f on f.id = sa.facility_id
    join llc l on l.llc_id = coalesce(s.payout_llc_override, f.llc_id)
    where tl.used_at is not null
      and sa.service_date > current_date - 120
      and not exists (select 1 from timecard tc
                      where tc.staff_id = tl.staff_id
                        and tc.work_date = sa.service_date)
  loop
    v_n := v_n + 1;
    insert into system_alert (alert_type, alert_domain, severity, notify_roles, context_key,
      title, description, action_url, triggered_at, source_entity_type, escalation_status)
    values ('lost_timesheet_submission','workforce','critical',
      array['executive_director'],
      'lost_submission:'||r.link_id::text,
      'A signed timesheet has gone missing - '||r.worker,
      r.worker||' submitted for '||to_char(r.service_date,'FMDay FMMon FMDD')||' at '||r.home||
      ' ('||r.company||') and the link was consumed at '||
      to_char(r.used_at at time zone 'America/Los_Angeles','Mon DD HH12:MI AM')||
      ', but NO TIMECARD EXISTS for that day at ANY home. The submission was accepted and is '||
      'now gone. They will not be paid for this day - about $'||to_char(r.rate,'FM999999.00')||
      ' - unless it is entered by hand. The caregiver believes they have submitted it.',
      '/timesheets', now(), 'timesheet_link','none')
    on conflict do nothing;
  end loop;

  -- THE SECOND JOIN. Same staff_id + work_date rule as the detection loop above.
  -- If these two ever disagree the function raises alerts it can never close.
  update system_alert a set resolved_at=now(), resolved_by='system',
    resolved_notes='A timecard now exists for this caregiver on this day.', updated_at=now()
  where a.context_key like 'lost_submission:%' and a.resolved_at is null
    and exists (
      select 1 from timesheet_link tl
      join schedule_assignment sa on sa.id=tl.schedule_assignment_id
      join timecard tc on tc.staff_id=tl.staff_id
                      and tc.work_date=sa.service_date
      where 'lost_submission:'||tl.id::text = a.context_key);

  return jsonb_build_object('ok',true,'orphaned_links',v_n);
end
$function$;

-- ── NIGHTLY JOB ─────────────────────────────────────────────────────────────
-- 15:35 UTC = 08:35 PT (07:35 PST), five minutes ahead of
-- check-missing-timesheet-links at 15:40 — the two answer opposite halves of the
-- same question (a submission with no timecard, and a caregiver with no link).
-- Production already runs this job on exactly this schedule, so this block
-- deliberately does NOT unschedule-and-reschedule: it installs the job only if
-- it is absent, which is what a fresh environment needs and what makes this
-- migration inert against production.
create extension if not exists pg_cron;

do $$
begin
  if not exists (select 1 from cron.job where jobname = 'check-orphaned-timesheet-links') then
    perform cron.schedule(
      'check-orphaned-timesheet-links',
      '35 15 * * *',
      $job$select public.check_orphaned_timesheet_links();$job$
    );
  end if;
end
$$;

notify pgrst, 'reload schema';

-- ── Observability ────────────────────────────────────────────────────────────
--   select public.check_orphaned_timesheet_links();
--   select * from system_alert
--    where context_key like 'lost_submission:%' and resolved_at is null;
--
-- The coverage shifts the OLD three-column join used to flag — every one of them
-- a false positive, and all of them correctly ignored now:
--   select tl.id, tl.staff_id, sa.service_date,
--          sa.facility_id as scheduled_at, tc.facility_id as worked_at
--     from timesheet_link tl
--     join schedule_assignment sa on sa.id = tl.schedule_assignment_id
--     join timecard tc on tc.staff_id = tl.staff_id and tc.work_date = sa.service_date
--    where tl.used_at is not null
--      and tc.facility_id is distinct from sa.facility_id;
