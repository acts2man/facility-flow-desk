create or replace function public.check_mismatched_timesheet_links(p_dry_run boolean default true)
returns table (
  link_id uuid, schedule_assignment_id uuid, service_date date, home text, llc_id text,
  link_holder text, on_board text, mismatch_on text, link_status text,
  used boolean, timecard_id uuid, timecard_status text, paid boolean, severity text
)
language plpgsql
security definer
set search_path to 'public'
as $$
#variable_conflict use_column
declare r record;
begin
  drop table if exists _link_mismatch;
  create temp table _link_mismatch on commit drop as
  select tl.id                      as link_id,
         tl.schedule_assignment_id  as sa_id,
         sa.service_date            as service_date,
         coalesce(f.display_name, '(unknown home)') as home,
         sa.facility_id             as sched_fac,
         f.llc_id                   as llc,
         nullif(trim(coalesce(ls.first_name,'') || ' ' || coalesce(ls.last_name,'')), '') as link_holder,
         nullif(trim(coalesce(bs.first_name,'') || ' ' || coalesce(bs.last_name,'')), '') as on_board,
         trim(
           case when tl.staff_id    is distinct from sa.staff_id    then 'staff '    else '' end ||
           case when tl.facility_id is distinct from sa.facility_id then 'facility ' else '' end ||
           case when tl.llc_id      is distinct from f.llc_id       then 'llc'       else '' end
         )                          as mismatch_on,
         tl.status                  as link_status,
         (tl.used_at is not null)   as used,
         tc.id                      as timecard_id,
         tc.status                  as timecard_status,
         (tc.contractor_payment_id is not null) as paid,
         case when tl.used_at is not null then 'critical'
              when tl.status = 'issued'   then 'warning'
              else 'info' end       as severity
    from timesheet_link tl
    join schedule_assignment sa on sa.id = tl.schedule_assignment_id
    left join facility f  on f.id  = sa.facility_id
    left join staff    ls on ls.id = tl.staff_id
    left join staff    bs on bs.id = sa.staff_id
    left join timecard tc on tc.staff_id    = tl.staff_id
                         and tc.facility_id = tl.facility_id
                         and tc.work_date   = sa.service_date
   where tl.staff_id    is distinct from sa.staff_id
      or tl.facility_id is distinct from sa.facility_id
      or tl.llc_id      is distinct from f.llc_id;

  if not p_dry_run then
    for r in select * from _link_mismatch loop
      insert into system_alert (
        alert_type, alert_domain, severity, notify_roles, context_key,
        title, description, action_url, facility_id, llc_id,
        source_entity_type, source_entity_id, triggered_at, triggered_by_action,
        escalation_status)
      values (
        'timesheet_link_mismatch', 'workforce', r.severity,
        array['executive_director', 'accounting_manager'],
        'timesheet_link_mismatch:' || r.link_id::text,
        'Timesheet link belongs to the wrong person - '
          || coalesce(r.link_holder, 'unknown caregiver') || ', ' || to_char(r.service_date, 'FMMon FMDD'),
        'The ' || to_char(r.service_date, 'FMMon FMDD') || ' shift at ' || r.home
          || ' is assigned to ' || coalesce(r.on_board, 'nobody')
          || ', but its timesheet link was issued to ' || coalesce(r.link_holder, 'an unknown caregiver')
          || ' (mismatch on ' || coalesce(nullif(r.mismatch_on, ''), 'identity') || ', link ' || r.link_status || '). '
          || case
               when r.timecard_id is null and r.link_status = 'issued'
                 then 'It has NOT been used yet - revoke it and send the caregiver on the board their own link.'
               when r.timecard_id is null
                 then 'It was never used and is already inert; no action needed unless the board is wrong.'
               when r.paid
                 then 'A time report WAS filed against it and has ALREADY BEEN PAID (timecard '
                      || r.timecard_id::text || '). Do not adjust it here - this needs a payroll decision.'
               else 'A time report WAS filed against it and is currently ' || coalesce(r.timecard_status, 'unknown')
                      || ' (timecard ' || r.timecard_id::text || '). Decide who actually worked this shift before approving it.'
             end
          || ' This alert closes itself once the link and the shift agree.',
        '/timesheets', r.sched_fac,
        r.llc, 'timesheet_link', r.link_id::text, now(),
        'check_mismatched_timesheet_links', 'none')
      on conflict (context_key) where resolved_at is null
      do update set description = excluded.description,
                    severity = excluded.severity,
                    triggered_at = now(), updated_at = now();
    end loop;

    update system_alert a
       set resolved_at = now(), resolved_by = 'system',
           resolved_notes = 'This timesheet link now agrees with the shift it points at, or it no longer exists.',
           updated_at = now()
     where a.alert_type = 'timesheet_link_mismatch'
       and a.resolved_at is null
       and not exists (select 1 from _link_mismatch g
                        where 'timesheet_link_mismatch:' || g.link_id::text = a.context_key);
  end if;

  return query
    select g.link_id, g.sa_id, g.service_date, g.home, g.llc,
           g.link_holder, g.on_board, g.mismatch_on, g.link_status,
           g.used, g.timecard_id, g.timecard_status, g.paid, g.severity
      from _link_mismatch g
     order by (g.severity = 'critical') desc, g.service_date desc;
end;
$$;

comment on function public.check_mismatched_timesheet_links(boolean) is
  'Flags every timesheet_link whose staff_id, facility_id or llc_id disagrees with the schedule_assignment it references. critical when the link was used, warning when it is still live, info when already revoked. Alerts self-resolve. p_dry_run defaults to true.';

notify pgrst, 'reload schema';
