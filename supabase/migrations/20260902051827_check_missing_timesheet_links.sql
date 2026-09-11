-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.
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
begin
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
$$;

comment on function public.check_missing_timesheet_links() is
  'Nightly reconciliation: every shift in the open pay period whose caregiver holds no live link of their own and has filed no timecard. Raises one grouped self-resolving system_alert and queues each shift into timesheet_link_dispatch. Idempotent.';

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
