-- Stop the daily pay-period lock from killing timesheet links that are still owed.
--
-- Before (read from live 2026-10-21, ntkmjjfjlipdqxkykrtw): close_lapsed_pay_periods()
-- (cron 'close-lapsed-pay-periods', 15 15 * * *) ran
--     UPDATE pay_period SET status='locked' WHERE status='open' AND lock_at < now();
-- with no idea whether anyone still owed a timesheet. Every unsubmitted link in the
-- period died with it: timesheet-portal refuses once status <> 'open' OR now > lock_at,
-- issue-timesheet-links skips catch-up/targeted sends with period_closed, and
-- enforce_timesheet_link_grace() only reaches for an OPEN period's lock_at. The office
-- then reopened the period by hand in SQL, every period. The function and its cron were
-- created outside any migration; this file is their first committed copy.
--
-- After: close_lapsed_pay_periods() keeps its signature and its cron, and now calls
-- pay_period_lock_sweep(false). For each OPEN period whose lock_at has passed:
--
--   nothing outstanding        -> lock exactly as before, and stamp locked_at.
--   shifts outstanding         -> do NOT lock. Move lock_at to the next step on a
--                                 ladder of `pay_period_hold_grace_days` (default 7)
--                                 from the ORIGINAL lock, never past
--                                 original + `pay_period_hold_max_days` (default 21).
--                                 Unused 'issued' links on the outstanding shifts get
--                                 the same new valid_until (they were minted with the
--                                 old lock and would otherwise stay dead). One
--                                 system_alert per period per extension.
--   outstanding, at the cap    -> lock it, and raise one critical system_alert naming
--                                 who is still outstanding.
--
-- "Outstanding" = the /timesheets Past due tab: a schedule_assignment in the period,
-- status not 'cancelled', with a caregiver, shift_end < now(), and no timecard for that
-- staff_id + work_date (pay_period_outstanding_shifts below).
--
-- "Original lock" = (period_end + 2) 06:59 America/Los_Angeles, the rule that
-- ensure_pay_periods() writes and set_timesheet_link_expiry() uses. It is computed, not
-- stored, so lock_at values moved by hand earlier do not move the cap.
--
-- Known gap, kept on purpose: the decision is made only once lock_at has passed, so
-- between the 06:59 PT lock and the 15:15 UTC run (about 1h15m in PDT, 15m in PST) the
-- portal still says period_locked. That run then moves the lock and revives the links.
-- Deciding a day early was tried in the dry run and rejected: it counts the last day's
-- shifts while their caregivers are still inside the normal 24h grace, so it would hold
-- a period open for people who are not late.
--
-- Not changed: enforce_timesheet_link_grace(), the portal's two gates, the issuer's
-- period gate, every payout / payment / timecard / contractor_payment path. A period
-- that is already locked or closed is never touched (only status = 'open' is read).
--
-- Settings live in app_config, so they change without a migration:
--   update app_config set value = '10' where key = 'pay_period_hold_grace_days';
-- A blank, non-numeric or zero value falls back to the default; max < grace -> grace.
--
-- Also: close_lapsed_pay_periods() was SECURITY DEFINER and executable by anon. It is
-- now revoked from PUBLIC, anon and authenticated (no client calls it; the cron runs as
-- postgres). The new functions get the same treatment.
--
-- Dry run (no writes; postgres / service_role only):
--   select * from pay_period_lock_sweep(true);
--   select * from pay_period_lock_sweep(true, '2026-10-24 08:15 America/Los_Angeles');
-- p_as_of is honoured ONLY in a dry run; a real run always uses now().
--
-- Rollback: supabase/rollback/20261021021900_close_lapsed_pay_periods_before.sql.

insert into public.app_config (key, value) values
  ('pay_period_hold_grace_days', '7'),
  ('pay_period_hold_max_days', '21')
on conflict (key) do nothing;


-- The lock time the pay-period cadence gives a period, before anyone moves it.
create or replace function public.pay_period_original_lock(p_period_end date)
returns timestamptz
language sql
stable
set search_path to 'public'
as $$
  select ((p_period_end + 2)::text || ' 06:59')::timestamp at time zone 'America/Los_Angeles';
$$;


-- The Past due list for one period, as of p_at. created_at <= p_at only matters for a
-- dry run with an earlier p_as_of; at now() every visible timecard passes it.
create or replace function public.pay_period_outstanding_shifts(p_period_id uuid, p_at timestamptz default now())
returns table(schedule_assignment_id uuid, staff_id uuid, facility_id uuid, service_date date,
              shift_end timestamptz, caregiver_name text)
language sql
stable
set search_path to 'public'
as $$
  select sa.id, sa.staff_id, sa.facility_id, sa.service_date, sa.shift_end,
         coalesce(nullif(trim(coalesce(s.first_name, '') || ' ' || coalesce(s.last_name, '')), ''),
                  'Unknown caregiver')
    from pay_period pp
    join schedule_assignment sa on sa.service_date between pp.period_start and pp.period_end
    left join staff s on s.id = sa.staff_id
   where pp.id = p_period_id
     and sa.status is distinct from 'cancelled'
     and sa.staff_id is not null
     and sa.shift_end < p_at
     and not exists (select 1 from timecard tc
                      where tc.staff_id = sa.staff_id
                        and tc.work_date = sa.service_date
                        and tc.created_at <= p_at);
$$;


-- Counts plus "Name (Oct 5, Oct 9); Name (Oct 12)" for an alert. At most 40 names.
create or replace function public.pay_period_outstanding_summary(p_period_id uuid, p_at timestamptz default now())
returns table(shifts int, caregivers int, names text)
language sql
stable
set search_path to 'public'
as $$
  with o as (select * from pay_period_outstanding_shifts(p_period_id, p_at)),
  per as (
    select o.staff_id, min(o.caregiver_name) as nm,
           string_agg(to_char(o.service_date, 'FMMon FMDD'), ', ' order by o.service_date) as ds
      from o group by o.staff_id),
  ranked as (
    select per.*, row_number() over (order by per.nm, per.staff_id) as rn, count(*) over () as tot
      from per)
  select (select count(*)::int from o),
         (select count(*)::int from per),
         coalesce((select string_agg(r.nm || ' (' || r.ds || ')', '; ' order by r.rn)
                     from ranked r where r.rn <= 40), '')
         || coalesce((select '; and ' || (max(r.tot) - 40)::text || ' more'
                        from ranked r having max(r.tot) > 40), '');
$$;


create or replace function public.pay_period_lock_sweep(p_dry_run boolean default true,
                                                        p_as_of timestamptz default null)
returns table(period_id uuid, period_start date, period_end date, action text,
              original_lock_at timestamptz, lock_at_before timestamptz, lock_at_after timestamptz,
              cap_lock_at timestamptz, outstanding_shifts int, outstanding_caregivers int,
              caregivers text, links_extended int, alert_context_key text)
language plpgsql
security definer
set search_path to 'public'
as $function$
#variable_conflict use_column
declare
  v_tz      constant text := 'America/Los_Angeles';
  v_now     timestamptz;
  v_grace   int;
  v_max     int;
  r         record;
  p         record;
  l         record;
  a         record;
  s         record;
  v_orig    timestamptz;
  v_cap     timestamptz;
  v_new     timestamptz;
  v_n       int;
  v_label   text;
  v_key     text;
begin
  if p_as_of is not null and not p_dry_run then
    raise exception 'p_as_of is for dry runs only; a real run always uses now().'
      using errcode = '22023';
  end if;
  v_now := coalesce(p_as_of, now());

  select case when trim(c.value) ~ '^\d{1,3}$' then trim(c.value)::int end
    into v_grace from app_config c where c.key = 'pay_period_hold_grace_days';
  select case when trim(c.value) ~ '^\d{1,3}$' then trim(c.value)::int end
    into v_max from app_config c where c.key = 'pay_period_hold_max_days';
  v_grace := coalesce(nullif(v_grace, 0), 7);
  v_max   := greatest(coalesce(nullif(v_max, 0), 21), v_grace);

  for r in
    select pp.id from pay_period pp
     where pp.status = 'open'
       and pp.lock_at < v_now
     order by pp.period_start
  loop
    if p_dry_run then
      select * into p from pay_period pp where pp.id = r.id;
    else
      select * into p from pay_period pp where pp.id = r.id for update;
      continue when p.status is distinct from 'open';
    end if;

    v_orig := pay_period_original_lock(p.period_end);
    v_cap  := ((v_orig at time zone v_tz) + make_interval(days => v_max)) at time zone v_tz;
    v_label := to_char(p.period_start, 'FMMon FMDD') || ' - ' || to_char(p.period_end, 'FMMon FMDD');
    select * into s from pay_period_outstanding_summary(p.id, v_now);

    period_id := p.id; period_start := p.period_start; period_end := p.period_end;
    original_lock_at := v_orig; lock_at_before := p.lock_at; lock_at_after := p.lock_at;
    cap_lock_at := v_cap; outstanding_shifts := s.shifts; outstanding_caregivers := s.caregivers;
    caregivers := nullif(s.names, ''); links_extended := 0; alert_context_key := null;

    if s.shifts = 0 then
      -- Nothing owed: today's behaviour.
      action := 'locked';
    else
      -- The next step on the ladder from the ORIGINAL lock that is later than now (and
      -- so later than the lock, which has passed), in local time so DST does not shift
      -- the 06:59. Past the cap, or a lock already moved by hand past it: lock.
      v_n := 1;
      loop
        v_new := ((v_orig at time zone v_tz) + make_interval(days => v_grace * v_n)) at time zone v_tz;
        exit when v_new > v_now or v_new >= v_cap;
        v_n := v_n + 1;
      end loop;
      v_new := least(v_new, v_cap);

      if v_new > v_now then
        action := 'extended';
      else
        action := 'locked_at_cap';
      end if;
    end if;

    if action = 'extended' then
      lock_at_after := v_new;
      v_key := 'pay_period_held_open:' || p.id::text || ':'
               || to_char(v_new at time zone v_tz, 'YYYYMMDD"T"HH24MI');
      alert_context_key := v_key;

      for l in
        select tl.id, tl.valid_until, tl.schedule_assignment_id
          from timesheet_link tl
          join pay_period_outstanding_shifts(p.id, v_now) o
            on o.schedule_assignment_id = tl.schedule_assignment_id
           and o.staff_id = tl.staff_id
           and o.facility_id = tl.facility_id
         where tl.status = 'issued'
           and tl.used_at is null
           and tl.valid_until < v_new
      loop
        links_extended := links_extended + 1;
        if not p_dry_run then
          update timesheet_link set valid_until = v_new where id = l.id;
          insert into audit_log (occurred_at, actor_name, source, event_category, action,
                                 entity_type, entity_id, field_changes, notes)
          values (now(), 'System (pay period lock sweep)', 'system', 'mutation',
                  'timesheet_link_extend', 'timesheet_link', l.id::text,
                  jsonb_build_object(
                    'valid_until', jsonb_build_object('old', l.valid_until, 'new', v_new),
                    'schedule_assignment_id', l.schedule_assignment_id),
                  'Pay period ' || v_label || ' held open: the shift has no timesheet yet.');
        end if;
      end loop;

      if not p_dry_run then
        update pay_period set lock_at = v_new where id = p.id;
        insert into audit_log (occurred_at, actor_name, source, event_category, action,
                               entity_type, entity_id, field_changes, notes)
        values (now(), 'System (pay period lock sweep)', 'system', 'mutation',
                'pay_period_lock_extended', 'pay_period', p.id::text,
                jsonb_build_object('lock_at', jsonb_build_object('old', p.lock_at, 'new', v_new)),
                s.shifts || ' shifts by ' || s.caregivers || ' caregivers had no timesheet.');

        -- One open alert per period: the new extension supersedes the last one.
        update system_alert
           set resolved_at = now(), resolved_by = 'system', updated_at = now(),
               resolved_notes = 'Superseded: the lock was moved again, see the newer alert.'
         where alert_type = 'pay_period_held_open' and resolved_at is null
           and source_entity_id = p.id::text and context_key <> v_key;

        insert into system_alert (
          alert_type, alert_domain, severity, notify_roles, context_key, title, description,
          action_url, source_entity_type, source_entity_id, triggered_at, triggered_by_action,
          escalation_status)
        values ('pay_period_held_open', 'workforce', 'warning',
          array['executive_director', 'accounting_manager'], v_key,
          'Pay period ' || v_label || ' held open - ' || s.caregivers || ' caregiver'
            || case when s.caregivers = 1 then '' else 's' end || ' still owe timesheets',
          'The ' || v_label || ' pay period was due to lock '
            || to_char(p.lock_at at time zone v_tz, 'FMMon FMDD, FMHH12:MI AM') || ' PT, but '
            || s.shifts || ' shift' || case when s.shifts = 1 then '' else 's' end
            || ' ended with no timesheet, so it was NOT locked. It now locks '
            || to_char(v_new at time zone v_tz, 'FMMon FMDD, FMHH12:MI AM') || ' PT (no later than '
            || to_char(v_cap at time zone v_tz, 'FMMon FMDD, FMHH12:MI AM') || ' PT), and their unused links work until then. '
            || 'Outstanding: ' || s.names || '. '
            || 'This is the list at the time of the extension; the live list is the Past due tab on Timesheets. '
            || 'This alert closes itself once every one of these shifts has a timesheet.',
          '/timesheets', 'pay_period', p.id::text, now(), 'pay_period_lock_sweep', 'none')
        on conflict (context_key) where resolved_at is null
        do update set description = excluded.description, title = excluded.title, updated_at = now();
      end if;

    else  -- 'locked' or 'locked_at_cap'
      if not p_dry_run then
        update pay_period set status = 'locked', locked_at = coalesce(locked_at, now())
         where id = p.id and status = 'open';
        insert into audit_log (occurred_at, actor_name, source, event_category, action,
                               entity_type, entity_id, field_changes, notes)
        values (now(), 'System (pay period lock sweep)', 'system', 'mutation',
                'pay_period_locked', 'pay_period', p.id::text,
                jsonb_build_object('status', jsonb_build_object('old', 'open', 'new', 'locked')),
                case when action = 'locked' then 'Nothing outstanding.'
                     else s.shifts || ' shifts by ' || s.caregivers
                          || ' caregivers still had no timesheet at the cap.' end);

        update system_alert
           set resolved_at = now(), resolved_by = 'system', updated_at = now(),
               resolved_notes = case when action = 'locked'
                                     then 'Every shift had a timesheet; the pay period locked.'
                                     else 'The pay period reached its extension cap and locked; see the locked-with-outstanding alert.' end
         where alert_type = 'pay_period_held_open' and resolved_at is null
           and source_entity_id = p.id::text;
      end if;

      if action = 'locked_at_cap' then
        v_key := 'pay_period_locked_outstanding:' || p.id::text;
        alert_context_key := v_key;
        if not p_dry_run then
          insert into system_alert (
            alert_type, alert_domain, severity, notify_roles, context_key, title, description,
            action_url, source_entity_type, source_entity_id, triggered_at, triggered_by_action,
            escalation_status)
          values ('pay_period_locked_outstanding', 'workforce', 'critical',
            array['executive_director', 'accounting_manager'], v_key,
            'Pay period ' || v_label || ' locked with ' || s.caregivers || ' caregiver'
              || case when s.caregivers = 1 then '' else 's' end || ' still owing timesheets',
            'The ' || v_label || ' pay period was held open as long as allowed ('
              || v_max || ' days past its original lock of '
              || to_char(v_orig at time zone v_tz, 'FMMon FMDD, FMHH12:MI AM') || ' PT) and has now locked. '
              || s.shifts || ' shift' || case when s.shifts = 1 then '' else 's' end
              || ' ended with no timesheet, and these caregivers can no longer submit them: '
              || s.names || '. Enter the hours from Timesheets, or record that nothing is owed. '
              || 'This alert closes itself once every one of these shifts has a timecard.',
            '/timesheets', 'pay_period', p.id::text, now(), 'pay_period_lock_sweep', 'none')
          on conflict (context_key) where resolved_at is null
          do update set description = excluded.description, title = excluded.title, updated_at = now();
        end if;
      end if;
    end if;

    return next;
  end loop;

  -- Self-resolve: an open alert whose period now has nothing outstanding, or a held-open
  -- alert whose period is no longer open (locked or closed by someone else).
  for a in
    select sa.id, sa.alert_type, sa.context_key, pp.id as pid, pp.period_start as ps,
           pp.period_end as pe, pp.status as pstatus, pp.lock_at as plock
      from system_alert sa
      left join pay_period pp on pp.id::text = sa.source_entity_id
     where sa.resolved_at is null
       and sa.alert_type in ('pay_period_held_open', 'pay_period_locked_outstanding')
  loop
    select * into s from pay_period_outstanding_summary(a.pid, v_now);
    continue when a.pid is not null and s.shifts > 0
              and not (a.alert_type = 'pay_period_held_open' and a.pstatus is distinct from 'open');
    if not p_dry_run then
      update system_alert
         set resolved_at = now(), resolved_by = 'system', updated_at = now(),
             resolved_notes = case
               when a.pid is null then 'The pay period no longer exists.'
               when s.shifts = 0 and a.alert_type = 'pay_period_held_open'
                 then 'Every shift now has a timesheet. The pay period locks '
                      || to_char(a.plock at time zone v_tz, 'FMMon FMDD, FMHH12:MI AM') || ' PT.'
               when s.shifts = 0 then 'Every shift now has a timecard.'
               else 'The pay period is no longer open (status ' || a.pstatus || ').' end
       where id = a.id and resolved_at is null;
    end if;
    period_id := a.pid; period_start := a.ps; period_end := a.pe;
    action := 'alert_resolved'; original_lock_at := null; lock_at_before := a.plock;
    lock_at_after := a.plock; cap_lock_at := null; outstanding_shifts := s.shifts;
    outstanding_caregivers := s.caregivers; caregivers := nullif(s.names, '');
    links_extended := 0; alert_context_key := a.context_key;
    return next;
  end loop;
end;
$function$;


-- Same name, signature and return type the cron calls. Returns the periods locked.
create or replace function public.close_lapsed_pay_periods()
returns integer
language plpgsql
security definer
set search_path to 'public'
as $function$
declare v_closed integer;
begin
  -- Locks a pay period once its lock_at has passed, UNLESS a shift in it has ended
  -- with no timesheet: then the lock moves (pay_period_lock_sweep, above). Before
  -- 2026-10-21 this locked unconditionally and killed every link still owed.
  select count(*)::int into v_closed
    from pay_period_lock_sweep(false) s
   where s.action in ('locked', 'locked_at_cap');
  return v_closed;
end; $function$;


revoke all on function public.close_lapsed_pay_periods() from public, anon, authenticated;
revoke all on function public.pay_period_lock_sweep(boolean, timestamptz) from public, anon, authenticated;
revoke all on function public.pay_period_outstanding_shifts(uuid, timestamptz) from public, anon, authenticated;
revoke all on function public.pay_period_outstanding_summary(uuid, timestamptz) from public, anon, authenticated;
revoke all on function public.pay_period_original_lock(date) from public, anon, authenticated;
grant execute on function public.close_lapsed_pay_periods() to service_role;
grant execute on function public.pay_period_lock_sweep(boolean, timestamptz) to service_role;
