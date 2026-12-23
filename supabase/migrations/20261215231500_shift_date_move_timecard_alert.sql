-- Shift moved to another date after a time report was filed: say so at once.
--
-- Incident 2026-11-14 (Abounding Peace II): a shift row was moved between two
-- caregivers, then the two rows' DATES were swapped to correct it. The time
-- reports already filed against those rows kept their old dates, and nothing
-- noticed until the 7:40 AM missing-link check fired the next morning, so one
-- caregiver's pay sat a day early and another's was attached to the wrong shift.
--
-- What this changes (nothing is blocked, nothing is moved, no pay is touched):
--   1. tg_timesheet_link_on_schedule_change now also fires on service_date.
--      When a shift's date changes and a time report filed for that shift
--      (timecard.schedule_assignment_id, not rejected) carries a different date,
--      it raises ONE critical system_alert 'timecard_shift_date_moved' for that
--      shift. Moving the shift back to the time report's date closes it. The
--      staff / facility branch below it is live's body, unchanged.
--      Owner decision (2026-12-15, under standing autonomy): WARN, do not block.
--      A date edit on the board is often the correction itself (it was on
--      2026-11-14), so refusing it would block the fix.
--   2. check_mismatched_timesheet_links: the alert said "It has NOT been used"
--      for a link that WAS used whenever the time report sat on another date.
--      Live body otherwise unchanged (overseer guard included).
--   3. The mismatch check runs hourly instead of once a day (it only writes and
--      resolves its own system_alert rows; it sends no email and no link).
--
-- Not changed: links are not revoked or re-sent on a date change, the missing-
-- link check (which queues caregiver emails) keeps its daily schedule, and no
-- timecard, payment or link row is written.

create or replace function public.tg_timesheet_link_on_schedule_change()
 returns trigger
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare
  v_reason    text;
  v_blocked   boolean := false;
  v_used_id   uuid;
  v_submitter text;
  v_board     text;
  v_home      text;
  v_fac       uuid;
  v_llc       text;
  v_revoked   int := 0;
  v_tc_count  int := 0;
  v_tc_paid   int := 0;
  v_tc_people text;
  v_tc_dates  text;
begin
  if NEW.staff_id is null then return NEW; end if;

  -- ── Date moved under a filed time report (added 20261215231500) ──────────
  if TG_OP = 'UPDATE' and NEW.service_date is distinct from OLD.service_date then
    begin
      select count(*),
             count(*) filter (where tc.contractor_payment_id is not null or tc.status = 'paid'),
             string_agg(distinct nullif(trim(coalesce(s.first_name, '') || ' ' || coalesce(s.last_name, '')), ''), ', '),
             string_agg(distinct to_char(tc.work_date, 'FMMon FMDD'), ', ')
        into v_tc_count, v_tc_paid, v_tc_people, v_tc_dates
        from timecard tc
        left join staff s on s.id = tc.staff_id
       where tc.schedule_assignment_id = NEW.id
         and tc.status <> 'rejected'
         and tc.work_date is distinct from NEW.service_date;

      if v_tc_count > 0 then
        select f.display_name, f.id, f.llc_id
          into v_home, v_fac, v_llc from facility f where f.id = NEW.facility_id;

        insert into system_alert (
          alert_type, alert_domain, severity, notify_roles, context_key,
          title, description, action_url, facility_id, llc_id,
          source_entity_type, source_entity_id, triggered_at, triggered_by_action,
          escalation_status)
        values (
          'timecard_shift_date_moved', 'workforce', 'critical',
          array['executive_director', 'office_manager', 'home_director', 'accounting_manager'],
          'timecard_shift_date_moved:' || NEW.id::text,
          'A shift was moved to another date after its time report was filed - '
            || to_char(NEW.service_date, 'FMMon FMDD'),
          'A shift at ' || coalesce(v_home, 'an unknown home')
            || ' was moved on the scheduling board from ' || to_char(OLD.service_date, 'FMMon FMDD')
            || ' to ' || to_char(NEW.service_date, 'FMMon FMDD')
            || ', but the time report filed for it by ' || coalesce(v_tc_people, 'a caregiver')
            || ' still says ' || coalesce(v_tc_dates, 'the old date')
            || '. Pay follows the time report''s date. Check who worked which day, then fix the time report '
            || 'or move the shift back. '
            || case when v_tc_paid > 0
                    then 'That time report has ALREADY BEEN PAID, so any change is a payroll decision.'
                    else 'It has not been paid yet.' end
            || ' This alert closes itself if the shift is moved back to the time report''s date.',
          '/timesheets', v_fac, v_llc,
          'schedule_assignment', NEW.id::text, now(),
          'tg_timesheet_link_on_schedule_change', 'none')
        on conflict (context_key) where resolved_at is null
        do update set description = excluded.description, title = excluded.title,
                      triggered_at = now(), updated_at = now();
      else
        update system_alert a
           set resolved_at = now(), resolved_by = 'system',
               resolved_notes = 'The shift date and its time report agree again.',
               updated_at = now()
         where a.context_key = 'timecard_shift_date_moved:' || NEW.id::text
           and a.resolved_at is null;
      end if;
    exception when others then
      raise warning 'tg_timesheet_link_on_schedule_change (date move) failed for assignment % : %',
        NEW.id, sqlerrm;
    end;
  end if;

  if TG_OP = 'INSERT' then
    if NEW.shift_start >= now() then return NEW; end if;
    v_reason := 'backdated_insert';
  else
    if NEW.staff_id     is not distinct from OLD.staff_id
   and NEW.facility_id  is not distinct from OLD.facility_id then
      return NEW;
    end if;
    v_reason := case when NEW.staff_id is distinct from OLD.staff_id
                     then 'staff_changed' else 'facility_changed' end;
  end if;

  begin
    if TG_OP = 'UPDATE' then
      select tl.id,
             nullif(trim(coalesce(su.first_name, '') || ' ' || coalesce(su.last_name, '')), '')
        into v_used_id, v_submitter
        from timesheet_link tl
        left join staff su on su.id = tl.staff_id
       where tl.schedule_assignment_id = NEW.id
         and tl.status = 'used'
         and (tl.staff_id <> NEW.staff_id or tl.facility_id <> NEW.facility_id)
       order by tl.used_at desc nulls last
       limit 1;

      if v_used_id is not null then
        v_blocked := true;

        select nullif(trim(coalesce(s.first_name, '') || ' ' || coalesce(s.last_name, '')), '')
          into v_board from staff s where s.id = NEW.staff_id;
        select f.display_name, f.id, f.llc_id
          into v_home, v_fac, v_llc from facility f where f.id = NEW.facility_id;

        insert into system_alert (
          alert_type, alert_domain, severity, notify_roles, context_key,
          title, description, action_url, facility_id, llc_id,
          source_entity_type, source_entity_id, triggered_at, triggered_by_action,
          escalation_status)
        values (
          'timesheet_link_submitted_by_other', 'workforce', 'critical',
          array['executive_director', 'office_manager', 'home_director', 'accounting_manager'],
          'link_submitted_by_other:' || NEW.id::text,
          'A time report was submitted by someone no longer on this shift — '
            || to_char(NEW.service_date, 'FMMon FMDD'),
          coalesce(v_submitter, 'Another caregiver')
            || ' submitted a time report for the ' || to_char(NEW.service_date, 'FMMon FMDD')
            || ' shift at ' || coalesce(v_home, 'an unknown home')
            || ' using a link issued before the shift was reassigned. The board now shows '
            || coalesce(v_board, 'a different caregiver')
            || '. That submission may be on the wrong home and the wrong LLC, and it may '
            || 'already be approved. NO replacement link has been sent: decide who actually '
            || 'worked this shift first, then send the link from the scheduling board.',
          '/timesheets', v_fac, v_llc,
          'schedule_assignment', NEW.id::text, now(),
          'tg_timesheet_link_on_schedule_change', 'none')
        on conflict (context_key) where resolved_at is null
        do update set description = excluded.description,
                      triggered_at = now(), updated_at = now();
      end if;

      update timesheet_link tl
         set status = 'revoked'
       where tl.schedule_assignment_id = NEW.id
         and tl.status = 'issued'
         and (tl.staff_id <> NEW.staff_id or tl.facility_id <> NEW.facility_id);
      get diagnostics v_revoked = row_count;
    end if;

    if v_blocked then return NEW; end if;
    if not exists (select 1 from current_open_pay_period() p
                    where NEW.service_date between p.period_start and p.period_end) then
      return NEW;
    end if;

    insert into timesheet_link_dispatch (schedule_assignment_id, reason)
    values (NEW.id, v_reason)
    on conflict (schedule_assignment_id) where status = 'queued' do nothing;

  exception when others then
    raise warning 'tg_timesheet_link_on_schedule_change failed for assignment % : %',
      NEW.id, sqlerrm;
  end;

  return NEW;
end;
$function$;

revoke all on function public.tg_timesheet_link_on_schedule_change() from public, anon;

create or replace trigger trg_timesheet_link_on_schedule_change
  after insert or update of staff_id, facility_id, service_date on public.schedule_assignment
  for each row execute function public.tg_timesheet_link_on_schedule_change();


create or replace function public.check_mismatched_timesheet_links(p_dry_run boolean default true)
 returns table(link_id uuid, schedule_assignment_id uuid, service_date date, home text, llc_id text, link_holder text, on_board text, mismatch_on text, link_status text, used boolean, timecard_id uuid, timecard_status text, paid boolean, severity text)
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
#variable_conflict use_column
declare r record;
begin
  -- guard begin check_mismatched_timesheet_links
  -- Administrator overseer: a dry run returns no rows; a real run writes system_alert, so it is refused. Everyone else, and the
  -- nightly pg_cron job (no login, so the lock reads false), pass straight through.
  if (select public.overseer_lock_applies()) then
    if not p_dry_run then
      raise exception 'Not authorized to run the mismatched timesheet link check' using errcode = '42501';
    end if;
    return;
  end if;
  -- guard end check_mismatched_timesheet_links
  -- Two scope rules, both about whether a human still has something to do.
  --
  -- 1. Only pay periods that can still be SUBMITTED TO: status 'open' AND lock_at
  --    in the future. Status alone is not enough - every period back to
  --    2026-07-11 still reads 'open' though its lock passed weeks ago, because
  --    nothing flips that column when the clock runs out.
  -- 2. Only ACTIONABLE mismatches. A link that is already revoked and was never
  --    used is the reassignment trigger having done its job: the wrong link is
  --    dead, nobody submitted, nothing is owed. Alerting on the system's own
  --    correct cleanup is how a task list becomes noise. Unscoped, the first run
  --    raised 73 rows; scoped, it raises the handful someone must act on.
  drop table if exists _link_mismatch;
  create temp table _link_mismatch on commit drop as
  select tl.id as link_id, tl.schedule_assignment_id as sa_id, sa.service_date,
         coalesce(f.display_name,'(unknown home)') as home,
         sa.facility_id as sched_fac, f.llc_id as llc,
         nullif(trim(coalesce(ls.first_name,'')||' '||coalesce(ls.last_name,'')),'') as link_holder,
         nullif(trim(coalesce(bs.first_name,'')||' '||coalesce(bs.last_name,'')),'') as on_board,
         trim(case when tl.staff_id is distinct from sa.staff_id then 'staff ' else '' end ||
              case when tl.facility_id is distinct from sa.facility_id then 'facility ' else '' end ||
              case when tl.llc_id is distinct from f.llc_id then 'llc' else '' end) as mismatch_on,
         tl.status as link_status, (tl.used_at is not null) as used,
         tc.id as timecard_id, tc.status as timecard_status,
         (tc.contractor_payment_id is not null) as paid,
         case when tl.used_at is not null then 'critical' else 'warning' end as severity
    from timesheet_link tl
    join schedule_assignment sa on sa.id = tl.schedule_assignment_id
    join pay_period pp on sa.service_date between pp.period_start and pp.period_end
                      and coalesce(pp.status,'open') = 'open'
                      and pp.lock_at > now()
    left join facility f on f.id = sa.facility_id
    left join staff ls on ls.id = tl.staff_id
    left join staff bs on bs.id = sa.staff_id
    left join timecard tc on tc.staff_id=tl.staff_id and tc.facility_id=tl.facility_id
                         and tc.work_date=sa.service_date
   where (tl.staff_id is distinct from sa.staff_id
       or tl.facility_id is distinct from sa.facility_id
       or tl.llc_id is distinct from f.llc_id)
     and (tl.used_at is not null or tl.status = 'issued');

  if not p_dry_run then
    for r in select * from _link_mismatch loop
      insert into system_alert (
        alert_type, alert_domain, severity, notify_roles, context_key,
        title, description, action_url, facility_id, llc_id,
        source_entity_type, source_entity_id, triggered_at, triggered_by_action, escalation_status)
      values ('timesheet_link_mismatch','workforce', r.severity,
        array['executive_director','accounting_manager'],
        'timesheet_link_mismatch:'||r.link_id::text,
        'Timesheet link belongs to the wrong person - '||coalesce(r.link_holder,'unknown caregiver')
          ||', '||to_char(r.service_date,'FMMon FMDD'),
        'The '||to_char(r.service_date,'FMMon FMDD')||' shift at '||r.home||' is assigned to '
          ||coalesce(r.on_board,'nobody')||', but its timesheet link was issued to '
          ||coalesce(r.link_holder,'an unknown caregiver')||' (mismatch on '
          ||coalesce(nullif(r.mismatch_on,''),'identity')||', link '||r.link_status||'). '
          ||case when r.timecard_id is null and not r.used
                   then 'It has NOT been used - revoke it and send the caregiver on the board their own link.'
                 when r.timecard_id is null
                   then 'It WAS used, but no time report from '||coalesce(r.link_holder,'that caregiver')
                        ||' is dated '||to_char(r.service_date,'FMMon FMDD')
                        ||' - it may have been saved under another date. Find it on Timesheets before sending a new link.'
                 when r.paid
                   then 'A time report WAS filed against it and has ALREADY BEEN PAID (timecard '||r.timecard_id::text
                        ||'). Do not adjust it here - this needs a payroll decision.'
                 else 'A time report WAS filed against it and is currently '||coalesce(r.timecard_status,'unknown')
                        ||' (timecard '||r.timecard_id::text||'). Decide who actually worked this shift before approving it.'
            end||' This alert closes itself once the link and the shift agree.',
        '/timesheets', r.sched_fac, r.llc, 'timesheet_link', r.link_id::text, now(),
        'check_mismatched_timesheet_links','none')
      on conflict (context_key) where resolved_at is null
      do update set description=excluded.description, severity=excluded.severity,
                    triggered_at=now(), updated_at=now();
    end loop;

    update system_alert a
       set resolved_at=now(), resolved_by='system',
           resolved_notes='This link now agrees with its shift, was revoked without being used, or its pay period has closed.',
           updated_at=now()
     where a.alert_type='timesheet_link_mismatch' and a.resolved_at is null
       and not exists (select 1 from _link_mismatch g
                        where 'timesheet_link_mismatch:'||g.link_id::text = a.context_key);
  end if;

  return query
    select g.link_id,g.sa_id,g.service_date,g.home,g.llc,g.link_holder,g.on_board,
           g.mismatch_on,g.link_status,g.used,g.timecard_id,g.timecard_status,g.paid,g.severity
      from _link_mismatch g order by (g.severity='critical') desc, g.service_date desc;
end; $function$;

revoke all on function public.check_mismatched_timesheet_links(boolean) from public, anon;

-- Hourly instead of daily (job 'check-mismatched-timesheet-links', was '32 15 * * *').
do $$
declare v_job bigint;
begin
  select jobid into v_job from cron.job where jobname = 'check-mismatched-timesheet-links';
  if v_job is not null then
    perform cron.alter_job(job_id := v_job, schedule := '32 * * * *');
  end if;
end $$;
