-- Collections/accounting meeting (2026-12-16): when an intercompany transfer is marked in transit,
-- accounting gets a task due on the transfer's expected date, to confirm the money arrived.
--
-- One AFTER trigger on intercompany_transfer (status / expected_by changes only):
--   * becomes in_transit, with no open task for it  -> one task (task_type 'intercompany_in_transit'),
--     due expected_by (today, Pacific, when blank), assigned to the oldest active primary
--     accounting_manager who is not excluded from task assignment; reviewer = assignee, so Mark done closes it;
--   * expected_by changes while in transit           -> the open task's due date moves with it;
--   * confirmed                                      -> the open task closes as approved;
--   * canceled, or back to pending                   -> the open task is cancelled with the reason.
-- At most one open task per transfer (partial unique index). The trigger never blocks a transfer save:
-- any fault becomes a WARNING. It writes task and task_event only; nothing about money changes.
-- Transfers already in transit before this ships get no task (not backfilled).

create or replace function public.intercompany_transit_assignee()
returns uuid
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select up.id
    from public.user_profile up
    join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
   where coalesce(up.is_active, false)
     and not coalesce(up.exclude_from_task_assignment, false)
     and public.normalize_role(fa.assigned_role) = 'accounting_manager'
   order by up.created_at
   limit 1;
$$;

revoke all on function public.intercompany_transit_assignee() from public, anon, authenticated;
grant execute on function public.intercompany_transit_assignee() to service_role;

create unique index if not exists uq_task_intercompany_in_transit_open
  on public.task (source_entity_id)
  where task_type = 'intercompany_in_transit' and status not in ('approved', 'cancelled');

create or replace function public.intercompany_transfer_transit_task()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_open     uuid;
  v_assignee uuid;
  v_actor    uuid := public.effective_actor_uuid(auth.uid());
  v_today    date := (now() at time zone 'America/Los_Angeles')::date;
  v_due      date;
  v_from     text;
  v_to       text;
  v_task     uuid;
begin
  begin
    select id into v_open
      from public.task
     where task_type = 'intercompany_in_transit'
       and source_entity_id = new.id
       and status not in ('approved', 'cancelled')
     limit 1;

    if new.status = 'in_transit' then
      v_due := greatest(coalesce(new.expected_by, v_today), v_today);
      if v_open is null then
        v_assignee := public.intercompany_transit_assignee();
        select coalesce(name, new.from_llc_id) into v_from from public.llc where llc_id = new.from_llc_id;
        select coalesce(name, new.to_llc_id) into v_to from public.llc where llc_id = new.to_llc_id;
        insert into public.task (title, description, acceptance_criteria, due_date, priority, source, task_type,
                                 assigned_to, assigned_by, reviewer_id, status, source_entity_type, source_entity_id,
                                 department, last_activity_at)
        values (
          'Confirm intercompany transfer arrived: ' || '$' || to_char(coalesce(new.amount, 0), 'FM999,999,990.00'),
          'An intercompany transfer was marked in transit.'
            || E'\nFrom: ' || coalesce(v_from, new.from_llc_id, 'not set')
            || E'\nTo: ' || coalesce(v_to, new.to_llc_id, 'not set')
            || E'\nExpected by: ' || coalesce(to_char(new.expected_by, 'Mon DD, YYYY'), 'not set')
            || coalesce(E'\nReference: ' || nullif(btrim(new.reference), ''), '')
            || E'\nOpen: Intercompany Transfers',
          'The money shows in the receiving account and the transfer is marked confirmed. '
            || 'This task closes by itself when the transfer is confirmed.',
          v_due, 'normal', 'auto', 'intercompany_in_transit',
          v_assignee, coalesce(v_actor, v_assignee), v_assignee, 'pending',
          'intercompany_transfer', new.id, 'accounting', now()
        )
        returning id into v_task;

        insert into public.task_event (task_id, event, from_status, to_status, actor_id, detail)
        values (v_task, 'created', null, 'pending', v_actor, 'Created when the transfer was marked in transit');
      elsif tg_op = 'UPDATE' and new.expected_by is distinct from old.expected_by then
        update public.task set due_date = v_due, last_activity_at = now(), updated_at = now() where id = v_open;
        insert into public.task_event (task_id, event, from_status, to_status, actor_id, detail)
        values (v_open, 'due_date_changed', null, null, v_actor, 'Transfer expected date changed');
      end if;

    elsif v_open is not null and new.status = 'confirmed' then
      update public.task
         set status = 'approved', closed_at = now(), reviewed_at = now(),
             review_note = 'Closed automatically: the transfer was confirmed.',
             last_activity_at = now(), updated_at = now()
       where id = v_open;
      insert into public.task_event (task_id, event, from_status, to_status, actor_id, detail)
      values (v_open, 'approved', 'pending', 'approved', v_actor, 'Transfer confirmed');

    elsif v_open is not null and new.status in ('canceled', 'pending') then
      update public.task
         set status = 'cancelled', closed_at = now(),
             review_note = case when new.status = 'canceled'
                                then 'Closed automatically: the transfer was canceled.'
                                else 'Closed automatically: the transfer is no longer in transit.' end,
             last_activity_at = now(), updated_at = now()
       where id = v_open;
      insert into public.task_event (task_id, event, from_status, to_status, actor_id, detail)
      values (v_open, 'cancelled', 'pending', 'cancelled', v_actor,
              'Transfer ' || case when new.status = 'canceled' then 'canceled' else 'moved back to pending' end);
    end if;
  exception when others then
    raise warning 'intercompany_transfer_transit_task: % (%)', sqlerrm, sqlstate;
  end;
  return null;
end;
$$;

revoke all on function public.intercompany_transfer_transit_task() from public, anon;

drop trigger if exists trg_intercompany_transfer_transit_task on public.intercompany_transfer;
create trigger trg_intercompany_transfer_transit_task
  after insert or update of status, expected_by on public.intercompany_transfer
  for each row execute function public.intercompany_transfer_transit_task();
