-- ============================================================================
-- check_missing_timesheet_links() — nightly "who cannot submit tonight?"
-- ============================================================================
-- Every other part of this work is a mechanism: a queue, a trigger, a run log.
-- This is the BACKSTOP that assumes all of them can fail. Once a night it asks the
-- only question that matters, from the caregiver's side rather than the shift's:
--
--   is there anybody on the board, in the pay period payroll is currently working,
--   whose shift has already started, who holds NO live link of their own and has
--   filed NO timecard?
--
-- THE JOIN IS ON BOTH COLUMNS — schedule_assignment_id AND staff_id. That is the
-- entire point. A link belonging to the caregiver who USED to hold the shift sits
-- on schedule_assignment_id and satisfies every "does this shift have a link?"
-- test in the system, which is exactly how Deaja Colline Malcolm's missing link
-- stayed invisible behind Shanice Downer's (see the reassignment migration).
--
-- Follows the conventions of the check_* functions already in this database
-- (check_orphaned_timesheet_links, check_pay_period_coverage): returns jsonb,
-- SECURITY DEFINER, one grouped self-resolving system_alert on a fixed
-- context_key, and idempotent — running it twice changes nothing.
--
-- WHO IS DELIBERATELY NOT LISTED. Only rows a human can actually clear by sending
-- a link, which is the rule the scheduling board's NO LINK ISSUED detector already
-- follows (src/lib/schedulingIssues.js) for the same reason: a list that cannot be
-- emptied is a list people learn to ignore, and this alert self-resolves off being
-- empty. So it excludes
--   • cancelled shifts — not work anybody owes;
--   • shifts at a facility that is not an ACTIVE 'main' care home — the issuer
--     skips those as `not_a_care_home` and always will;
--   • a caregiver with no contact_email, or one Resend has flagged as bouncing —
--     the issuer skips those as `no_email` / `email_bouncing`. They surface on the
--     board under NO EMAIL, which is the heading that owns them and names the real
--     fix (put a working address on the directory record).
-- Everything left is a shift where a link would land if it were sent — so each one
-- is also queued into timesheet_link_dispatch on the way past.
-- ============================================================================

create or replace function public.check_missing_timesheet_links()
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_period_start date;
  v_period_end   date;
  v_n        int := 0;
  v_queued   int := 0;
  v_people   int;
  v_dates    text;
  v_names    text;
  v_resolved int := 0;
  r record;
begin
  select p.period_start, p.period_end into v_period_start, v_period_end
    from current_open_pay_period() p;

  -- No open period containing today means payroll has nothing in flight and a
  -- link would have nothing to attach to. Say so rather than sweeping blindly —
  -- check_pay_period_coverage() owns that problem and alerts on it separately.
  if v_period_start is null then
    return jsonb_build_object('ok', true, 'skipped', 'no_open_pay_period');
  end if;

  -- ON COMMIT DROP alone is not enough to make a SECOND call inside the SAME
  -- transaction work — the create would collide with the first call's table. The
  -- explicit drop is what makes this function genuinely safe to run twice.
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
     -- The shift has already started, so a link is genuinely overdue. A shift
     -- still ahead of the issuer's 15-hour staging window has nothing missing yet.
     and sa.shift_start < now()
     and coalesce(sa.status, 'scheduled') not in ('cancelled', 'canceled')
     and f.status = 'active' and f.facility_type = 'main'
     and coalesce(trim(s.contact_email), '') <> ''
     and s.email_bounced_at is null
     -- THE PERSON ON THE BOARD, not the shift.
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
           resolved_notes = 'Every caregiver on the board for this pay period now holds '
                            'a timesheet link of their own, or has already submitted.',
           updated_at = now()
     where context_key = 'missing_timesheet_links' and resolved_at is null;
    get diagnostics v_resolved = row_count;
    return jsonb_build_object('ok', true, 'missing', 0, 'queued', 0,
                              'alerts_resolved', v_resolved,
                              'period_start', v_period_start, 'period_end', v_period_end);
  end if;

  -- Queue every one of them. ON CONFLICT DO NOTHING against the queued-only unique
  -- index is what makes a second run of this function a no-op rather than a
  -- duplicate send.
  insert into timesheet_link_dispatch (schedule_assignment_id, reason)
  select m.assignment_id, 'reconciliation' from _missing_links m
  on conflict (schedule_assignment_id) where status = 'queued' do nothing;
  get diagnostics v_queued = row_count;

  -- The alert names people and days, not row counts: "12 shifts" sends nobody
  -- anywhere, "Deaja Colline Malcolm — Aug 31" is a phone call.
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
$$;

comment on function public.check_missing_timesheet_links() is
  'Nightly reconciliation: every shift in the open pay period whose caregiver holds no '
  'live link of their own and has filed no timecard. Raises one grouped self-resolving '
  'system_alert and queues each shift into timesheet_link_dispatch. Idempotent.';

-- ── NIGHTLY JOB ─────────────────────────────────────────────────────────────
-- 15:40 UTC = 08:40 PT (07:40 PST), immediately after the existing
-- check-orphaned-timesheet-links job at 15:35 — the two answer opposite halves of
-- the same question (a submission with no timecard, and a caregiver with no link).
-- Idempotent install and idempotent function: running it twice raises the same one
-- alert and queues nothing new.
create extension if not exists pg_cron;

do $$
begin
  if exists (select 1 from cron.job where jobname = 'check-missing-timesheet-links') then
    perform cron.unschedule('check-missing-timesheet-links');
  end if;
  perform cron.schedule(
    'check-missing-timesheet-links',
    '40 15 * * *',
    $job$ select public.check_missing_timesheet_links(); $job$
  );
end
$$;

notify pgrst, 'reload schema';

-- ── Observability ────────────────────────────────────────────────────────────
--   select public.check_missing_timesheet_links();
--   select * from system_alert
--    where context_key = 'missing_timesheet_links' and resolved_at is null;
--
-- The same population, by hand:
--   select sa.id, sa.service_date, s.first_name || ' ' || s.last_name as on_board, f.display_name
--     from schedule_assignment sa
--     join staff s on s.id = sa.staff_id
--     join facility f on f.id = sa.facility_id
--     join current_open_pay_period() p
--       on sa.service_date between p.period_start and p.period_end
--    where sa.shift_start < now()
--      and not exists (select 1 from timesheet_link tl
--                       where tl.schedule_assignment_id = sa.id and tl.staff_id = sa.staff_id
--                         and tl.status in ('issued','used'))
--      and not exists (select 1 from timecard tc
--                       where tc.staff_id = sa.staff_id and tc.work_date = sa.service_date);
