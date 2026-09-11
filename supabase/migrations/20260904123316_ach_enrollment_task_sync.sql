-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.
create or replace function public.add_business_days(p_from date, p_n int)
returns date
language plpgsql
immutable
as $fix$
declare
  v_date date := p_from;
  v_left int  := greatest(coalesce(p_n, 0), 0);
begin
  if p_from is null then
    return null;
  end if;
  while v_left > 0 loop
    v_date := v_date + 1;
    if extract(isodow from v_date) < 6 then
      v_left := v_left - 1;
    end if;
  end loop;
  return v_date;
end;
$fix$;

comment on function public.add_business_days(date, int) is
  'p_from plus p_n business days, skipping Saturdays and Sundays. No holiday calendar — this repo has no holiday table — so a bank holiday in the window makes the result optimistic by a day.';

create or replace function public.sync_ach_enrollment_to_task()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $fix$
declare
  v_today      date := (now() at time zone 'America/Los_Angeles')::date;
  v_op         text := tg_op;
  v_old_status text := case when tg_op = 'UPDATE' then old.status else null end;
  v_old_subm   date := case when tg_op = 'UPDATE' then old.submitted_on else null end;
  v_ctx        text := 'ach_gap:' || new.staff_id::text || ':' || new.llc_id;
  v_alert      public.system_alert%rowtype;
  v_task       public.task%rowtype;
  v_actor      uuid;
  v_actor_name text;
  v_author     uuid;
  v_cutoff     date;
  v_recheck    date;
  v_new_due    date;
  v_reopened   int := 0;
begin
  begin
    if v_op = 'UPDATE'
       and new.submitted_on is not distinct from old.submitted_on
       and new.status      is not distinct from old.status then
      return new;
    end if;

    v_actor := auth.uid();
    if v_actor is not null then
      select coalesce(nullif(trim(up.display_name), ''),
                      nullif(trim(coalesce(up.first_name, '') || ' ' || coalesce(up.last_name, '')), ''),
                      up.email)
        into v_actor_name
        from public.user_profile up
       where up.id = v_actor;
    end if;
    v_actor_name := coalesce(v_actor_name, 'the payout run or a manual correction');

    select * into v_alert
      from public.system_alert a
     where a.alert_type = 'ach_enrollment_gap'
       and a.context_key = v_ctx
       and a.resolved_at is null
     order by a.triggered_at desc nulls last, a.created_at desc nulls last
     limit 1;

    if new.status = 'active' and v_old_status is distinct from 'active' then
      if v_alert.id is not null then
        update public.system_alert
           set resolved_at    = now(),
               resolved_by    = 'ach_enrollment_sync',
               resolved_notes = 'Payee approved at the bank on '
                                || to_char(coalesce(new.approved_on, v_today), 'Mon DD, YYYY') || '.',
               updated_at     = now()
         where id = v_alert.id;
        perform public.resolve_alert_tasks();
      end if;
      return new;
    end if;

    if new.submitted_on is not null and v_old_subm is null then
      if v_alert.id is null or v_alert.task_id is null then
        return new;
      end if;

      select * into v_task from public.task where id = v_alert.task_id;
      if v_task.id is null or v_task.status in ('approved', 'cancelled') then
        return new;
      end if;

      v_cutoff  := v_task.due_date;
      v_recheck := public.add_business_days(new.submitted_on, 3);

      v_new_due := least(v_recheck, v_cutoff);
      v_new_due := greatest(v_new_due, v_today);
      v_new_due := coalesce(v_new_due, v_task.due_date);

      update public.task
         set due_date         = v_new_due,
             reminder_stage   = case when v_new_due <> v_task.due_date then null else v_task.reminder_stage end,
             last_reminder_at = case when v_new_due <> v_task.due_date then null else v_task.last_reminder_at end,
             last_activity_at = now(),
             snoozed_until    = null,
             updated_at       = now()
       where id = v_task.id;

      v_author := coalesce(v_actor, v_task.assigned_to);
      if v_author is not null then
        insert into public.task_comment (task_id, author_id, body, attachments)
        values (
          v_task.id, v_author,
          'Submitted to the bank on ' || to_char(new.submitted_on, 'Mon DD, YYYY')
            || ' by ' || v_actor_name || '. Waiting on approval — re-check on '
            || to_char(v_new_due, 'Mon DD, YYYY') || '.',
          '[]'::jsonb);

        if v_recheck is not null and v_cutoff is not null and v_recheck > v_cutoff then
          insert into public.task_comment (task_id, author_id, body, attachments)
          values (
            v_task.id, v_author,
            'Three business days from submission is '
              || to_char(v_recheck, 'Mon DD, YYYY') || ', which is after the bank cutoff of '
              || to_char(v_cutoff, 'Mon DD, YYYY') || '. The due date stays on the cutoff — if the '
              || 'bank has not approved the payee by then, this period goes out as a live check.',
            '[]'::jsonb);
        end if;
      end if;

      return new;
    end if;

    if v_op = 'UPDATE' and v_old_status = 'active' and new.status is distinct from 'active' then
      if v_alert.id is null then
        select * into v_alert
          from public.system_alert a
         where a.alert_type = 'ach_enrollment_gap'
           and a.context_key = v_ctx
         order by a.triggered_at desc nulls last, a.created_at desc nulls last
         limit 1;

        if v_alert.id is not null then
          update public.system_alert
             set resolved_at = null, resolved_by = null, resolved_notes = null, updated_at = now()
           where id = v_alert.id;
        end if;
      end if;

      if v_alert.task_id is not null then
        select * into v_task from public.task where id = v_alert.task_id;

        update public.task
           set status           = 'pending',
               closed_at        = null,
               due_date         = v_today,
               review_note      = null,
               reminder_stage   = null,
               last_reminder_at = null,
               snoozed_until    = null,
               last_activity_at = now(),
               updated_at       = now()
         where id = v_alert.task_id
           and status = 'cancelled';
        get diagnostics v_reopened = row_count;

        v_author := coalesce(v_actor, v_task.assigned_to);
        if v_reopened > 0 and v_author is not null then
          insert into public.task_comment (task_id, author_id, body, attachments)
          values (
            v_alert.task_id, v_author,
            'The bank payee is no longer active at this company (status is now "'
              || coalesce(new.status, 'unknown') || '", changed by ' || v_actor_name
              || '). Reopened and due today — this worker cannot be paid by ACH here until '
              || 'the payee is set up again.',
            '[]'::jsonb);
        end if;
      end if;
      return new;
    end if;

  exception when others then
    raise warning 'sync_ach_enrollment_to_task: staff=% llc=% op=% failed: %',
      new.staff_id, new.llc_id, tg_op, sqlerrm;
  end;

  return new;
end;
$fix$;

drop trigger if exists trg_ach_enrollment_task_sync on public.staff_llc_ach_enrollment;
create trigger trg_ach_enrollment_task_sync
  after insert or update on public.staff_llc_ach_enrollment
  for each row execute function public.sync_ach_enrollment_to_task();

revoke all on function public.add_business_days(date, int) from public;
grant execute on function public.add_business_days(date, int) to authenticated, service_role;

notify pgrst, 'reload schema';
