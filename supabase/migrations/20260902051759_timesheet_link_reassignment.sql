-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.
create or replace function public.current_open_pay_period()
returns table (period_start date, period_end date, lock_at timestamptz)
language sql
stable
security definer
set search_path to 'public'
as $$
  select p.period_start, p.period_end, p.lock_at
    from pay_period p
   where (now() at time zone 'America/Los_Angeles')::date between p.period_start and p.period_end
     and coalesce(p.status, 'open') = 'open'
   order by p.period_start
   limit 1;
$$;

comment on function public.current_open_pay_period() is
  'The open pay period containing today''s PACIFIC date, or no rows. The single definition of "the open pay period" shared by the reassignment trigger and check_missing_timesheet_links().';

create or replace function public.tg_timesheet_link_on_schedule_change()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $$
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
begin
  if NEW.staff_id is null then return NEW; end if;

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
$$;

comment on function public.tg_timesheet_link_on_schedule_change() is
  'Retires timesheet_link rows stranded by a staff/facility change and queues a replacement send. Never touches a used link. Never calls net.http_post.';

drop trigger if exists trg_timesheet_link_on_schedule_change on public.schedule_assignment;
create trigger trg_timesheet_link_on_schedule_change
  after insert or update of staff_id, facility_id
  on public.schedule_assignment
  for each row
  execute function public.tg_timesheet_link_on_schedule_change();

notify pgrst, 'reload schema';
