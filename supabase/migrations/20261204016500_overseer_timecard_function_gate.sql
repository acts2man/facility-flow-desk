-- Administrator Overseer: three nightly detectors stop answering to an overseer.
--
-- WHY. check_mismatched_timesheet_links(boolean), check_missing_timesheet_links() and check_pay_period_coverage() are SECURITY DEFINER
-- (they run with their owner's rights, so row security does not apply to them) and carry no role test. Any signed-in login could call
-- them. For an overseer that was a way around the time card lock of 20261204016000: the first returns time card ids, status, paid flag and
-- worker names; all three read public.timecard; and all three WRITE (system_alert, and timesheet_link_dispatch for the second), so an
-- overseer could also raise alerts and queue timesheet-link sends. Read on live 2026-12-04: an overseer got 12 rows from the first call.
--
-- WHAT. One guard block at the top of each body, nothing else. The rest of each body is live's, byte for byte (the proof checks it:
-- body minus the guard block = the md5 read from live before the change).
--   * overseer_lock_applies() is the one existing lock predicate (true for ANY login holding a home_overseer role row). No new helper.
--   * check_mismatched_timesheet_links: a dry run returns no rows; p_dry_run => false writes alerts, so it is refused (42501). This is
--     exactly how the already-gated check_unbacked_paid_timecards behaves for a caller who is not allowed.
--   * check_missing_timesheet_links / check_pay_period_coverage: they always write, so an overseer is refused (42501), like the
--     already-gated record_contractor_payment and revert_unbacked_paid_timecards.
--   * Nobody else changes. The three daily pg_cron jobs that call them (check-pay-period-coverage-daily, check-missing-timesheet-links,
--     check-mismatched-timesheet-links) run as postgres with no login, so the lock reads false for them. No screen and no edge function
--     calls any of the three (searched src/, supabase/functions, scripts).
-- ORDER: stamped 20261204016500 so it merges right after the time card lock (20261204016000, #1413) and BEFORE the files stamped 20261204017000
-- and 20261204018000. A pending file older than the newest applied version is refused (CLAUDE.md section 0A rule 3), so re-read the ledger max
-- immediately before merging; it was 20261204016000 when this was written.
-- Grants, owner, search_path and the function comments are untouched (CREATE OR REPLACE keeps them); the revoke lines below are no-ops on
-- live and exist for scripts/lint-definer-grants.mjs. Rollback: supabase/rollbacks/20261204016500_rollback_overseer_timecard_function_gate.sql
-- (the same three bodies without the guard blocks; generated from this file by supabase/tests/overseer_timecard_function_gate/make_rollback.py).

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
          ||case when r.timecard_id is null
                   then 'It has NOT been used - revoke it and send the caregiver on the board their own link.'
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

create or replace function public.check_missing_timesheet_links()
 returns jsonb
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare
  v_period_start date;
  v_period_end   date;
  v_n        int := 0;
  v_queued   int := 0;
  v_people   int;
  v_dates    text;
  v_names    text;
  v_resolved int := 0;
begin
  -- guard begin check_missing_timesheet_links
  -- Administrator overseer: this check reads time cards and writes system_alert and timesheet-link sends, so it is refused. Everyone
  -- else, and the nightly pg_cron job (no login, so the lock reads false), pass straight through.
  if (select public.overseer_lock_applies()) then
    raise exception 'Not authorized to run the missing timesheet link check' using errcode = '42501';
  end if;
  -- guard end check_missing_timesheet_links
  select p.period_start, p.period_end into v_period_start, v_period_end
    from current_open_pay_period() p;

  if v_period_start is null then
    return jsonb_build_object('ok', true, 'skipped', 'no_open_pay_period');
  end if;

  drop table if exists _missing_links;
  create temp table _missing_links on commit drop as
  select sa.id as assignment_id, sa.staff_id, sa.service_date,
         nullif(trim(coalesce(s.first_name, '') || ' ' || coalesce(s.last_name, '')), '') as worker,
         f.display_name as home
    from schedule_assignment sa
    join staff s    on s.id = sa.staff_id
    join facility f on f.id = sa.facility_id
   where sa.staff_id is not null
     and sa.service_date between v_period_start and v_period_end
     and sa.shift_start < now()
     and coalesce(sa.status, 'scheduled') not in ('cancelled', 'canceled')
     and f.status = 'active' and f.facility_type = 'main'
     and coalesce(trim(s.contact_email), '') <> ''
     and s.email_bounced_at is null
     and not exists (
       select 1 from timesheet_link tl
        where tl.schedule_assignment_id = sa.id
          and tl.staff_id = sa.staff_id
          and tl.status in ('issued', 'used'))
     and not exists (
       select 1 from timecard tc
        where tc.staff_id = sa.staff_id
          and tc.work_date = sa.service_date);

  select count(*), count(distinct staff_id) into v_n, v_people from _missing_links;

  if v_n = 0 then
    update system_alert set resolved_at = now(), resolved_by = 'system',
           resolved_notes = 'Every caregiver on the board for this pay period now holds a timesheet link of their own, or has already submitted.',
           updated_at = now()
     where context_key = 'missing_timesheet_links' and resolved_at is null;
    get diagnostics v_resolved = row_count;
    return jsonb_build_object('ok', true, 'missing', 0, 'queued', 0,
                              'alerts_resolved', v_resolved,
                              'period_start', v_period_start, 'period_end', v_period_end);
  end if;

  insert into timesheet_link_dispatch (schedule_assignment_id, reason)
  select m.assignment_id, 'reconciliation' from _missing_links m
  on conflict (schedule_assignment_id) where status = 'queued' do nothing;
  get diagnostics v_queued = row_count;

  select string_agg(distinct to_char(service_date, 'FMMon FMDD'), ', ' order by to_char(service_date, 'FMMon FMDD'))
    into v_dates from _missing_links;
  select string_agg(x.line, '; ') into v_names from (
    select distinct coalesce(m.worker, m.staff_id::text) || ' (' || m.home || ', '
           || to_char(m.service_date, 'FMMon FMDD') || ')' as line
      from _missing_links m
     order by 1
     limit 40
  ) x;

  insert into system_alert (
    alert_type, alert_domain, severity, notify_roles, context_key,
    title, description, action_url, triggered_at, triggered_by_action,
    source_entity_type, escalation_status)
  values (
    'missing_timesheet_links', 'workforce', 'critical',
    array['executive_director', 'office_manager', 'home_director'],
    'missing_timesheet_links',
    v_n || ' shift' || case when v_n = 1 then ' has' else 's have' end
      || ' no timesheet link for the caregiver on the board',
    v_people || ' caregiver' || case when v_people = 1 then '' else 's' end
      || ' cannot submit hours for ' || v_n || ' shift'
      || case when v_n = 1 then '' else 's' end || ' in the '
      || to_char(v_period_start, 'FMMon FMDD') || ' – ' || to_char(v_period_end, 'FMMon FMDD')
      || ' period (' || v_dates || '). Each of those shifts has already started and the '
      || 'person shown on the board holds no link of their own — in some cases because a '
      || 'link on that shift belongs to a caregiver who was swapped off it. '
      || 'All of them have been queued for an automatic send; this alert closes itself '
      || 'once the list is empty. Affected: ' || coalesce(v_names, 'see the query below') || '.',
    '/timesheets', now(), 'check_missing_timesheet_links',
    'schedule_assignment', 'none')
  on conflict (context_key) where resolved_at is null
  do update set title = excluded.title, description = excluded.description,
                severity = excluded.severity, triggered_at = now(), updated_at = now();

  return jsonb_build_object('ok', true, 'missing', v_n, 'caregivers', v_people,
                            'queued', v_queued, 'alerts_resolved', 0,
                            'period_start', v_period_start, 'period_end', v_period_end);
end;
$function$;

create or replace function public.check_pay_period_coverage()
 returns jsonb
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare
  v_sched_orphans int;
  v_card_orphans  int;
  v_first_gap     date;
  v_last_gap      date;
  v_fwd_days      int;
  v_opened        int := 0;
  v_resolved      int := 0;
begin
  -- guard begin check_pay_period_coverage
  -- Administrator overseer: this check reads time cards and writes system_alert, so it is refused. Everyone else, and the nightly
  -- pg_cron job (no login, so the lock reads false), pass straight through.
  if (select public.overseer_lock_applies()) then
    raise exception 'Not authorized to run the pay period coverage check' using errcode = '42501';
  end if;
  -- guard end check_pay_period_coverage
  select count(*), min(sa.service_date), max(sa.service_date)
    into v_sched_orphans, v_first_gap, v_last_gap
  from schedule_assignment sa
  where not exists (select 1 from pay_period p
                    where sa.service_date between p.period_start and p.period_end);

  select count(*) into v_card_orphans
  from timecard t
  where not exists (select 1 from pay_period p
                    where t.work_date between p.period_start and p.period_end);

  select coalesce(max(period_end), (now() at time zone 'America/Los_Angeles')::date)
         - (now() at time zone 'America/Los_Angeles')::date
    into v_fwd_days from pay_period;

  -- 1. a hole under or between periods: work exists with no pay period behind it
  if v_sched_orphans > 0 or v_card_orphans > 0 then
    insert into system_alert (alert_type, alert_domain, severity, notify_roles, context_key,
                              title, description, action_url, triggered_at,
                              source_entity_type, escalation_status)
    values ('pay_period_gap','workforce','critical',
            array['executive_director','office_manager'],
            'pay_period_gap',
            'Pay period missing for dates that have work on them',
            v_sched_orphans || ' scheduled shift(s) and ' || v_card_orphans ||
            ' timecard(s) fall on dates with NO pay period. Those dates cannot generate ' ||
            'timecards and will read as an empty fortnight in Payout Preview. Earliest ' ||
            'affected date: ' || coalesce(v_first_gap::text,'n/a') ||
            '. Fix: run select ensure_pay_periods(12);',
            '/payout-preview', now(), 'pay_period','none')
    on conflict do nothing;
    v_opened := v_opened + 1;
  else
    update system_alert set resolved_at = now(), resolved_by = 'system',
           resolved_notes = 'Every scheduled shift and timecard now sits inside a pay period.',
           updated_at = now()
    where context_key = 'pay_period_gap' and resolved_at is null;
    get diagnostics v_resolved = row_count;
  end if;

  -- 2. forward coverage running out (the weekly job stopped or is failing)
  if v_fwd_days < 60 then
    insert into system_alert (alert_type, alert_domain, severity, notify_roles, context_key,
                              title, description, action_url, triggered_at,
                              source_entity_type, escalation_status)
    values ('pay_period_runway','workforce','warning',
            array['executive_director','office_manager'],
            'pay_period_runway',
            'Pay periods only cover the next ' || v_fwd_days || ' days',
            'The weekly ensure-pay-periods job may have stopped. Under 60 days of forward ' ||
            'coverage means a future fortnight could open with no pay period behind it.',
            '/payout-preview', now(), 'pay_period','none')
    on conflict do nothing;
    v_opened := v_opened + 1;
  else
    update system_alert set resolved_at = now(), resolved_by = 'system',
           resolved_notes = 'Forward coverage restored.', updated_at = now()
    where context_key = 'pay_period_runway' and resolved_at is null;
  end if;

  return jsonb_build_object('ok', true, 'sched_orphans', v_sched_orphans,
    'card_orphans', v_card_orphans, 'forward_days', v_fwd_days,
    'alerts_opened', v_opened, 'alerts_resolved', v_resolved);
end; $function$;

-- no-ops on live (the three already carry no PUBLIC / anon execute); here so the definer-grants lint sees them
revoke all on function public.check_mismatched_timesheet_links(boolean) from public, anon;
revoke all on function public.check_missing_timesheet_links() from public, anon;
revoke all on function public.check_pay_period_coverage() from public, anon;

notify pgrst, 'reload schema';
