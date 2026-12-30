-- Restores live's task_recurring_task_guard() exactly (20261117180100) and drops the helper.
create or replace function public.task_recurring_task_guard()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
declare
  v_rpc boolean := coalesce(current_setting('app.recurring_task_rpc', true), '') = 'on';
  v_uid uuid;
begin
  if v_rpc then
    return case when tg_op = 'DELETE' then old else new end;
  end if;

  if tg_op = 'INSERT' then
    raise exception 'Recurring tasks are created by the recurring task schedule, not by hand.'
      using errcode = '42501';
  elsif tg_op = 'DELETE' then
    raise exception 'A recurring task cannot be deleted; cancel it instead.' using errcode = '42501';
  end if;

  -- UPDATE
  if new.task_type is distinct from old.task_type
     or new.source_entity_type is distinct from old.source_entity_type
     or new.source_entity_id is distinct from old.source_entity_id then
    raise exception 'A recurring task cannot be re-typed or re-linked.' using errcode = '42501';
  end if;

  -- Nothing protected changes → no role check at all.
  if new.due_date is not distinct from old.due_date
     and new.assigned_to is not distinct from old.assigned_to
     and new.reviewer_id is not distinct from old.reviewer_id
     and new.status is not distinct from old.status then
    return new;
  end if;

  if public.can_manage_recurring_tasks() then
    return new;
  end if;

  v_uid := auth.uid();

  if new.due_date is distinct from old.due_date then
    raise exception 'Only an executive director or app manager can change a recurring task''s due date.'
      using errcode = '42501';
  end if;

  if new.assigned_to is distinct from old.assigned_to
     and not (public._has_functional_role(array['operations'])
              and exists (select 1 from public.user_profile up
                           where up.id = v_uid and coalesce(up.is_active, false))) then
    raise exception 'Only an executive director, app manager or Operations can change a recurring task''s assignee.'
      using errcode = '42501';
  end if;

  if new.reviewer_id is distinct from old.reviewer_id then
    raise exception 'Only an executive director or app manager can change a recurring task''s reviewer.'
      using errcode = '42501';
  end if;

  if new.status is distinct from old.status then
    -- A closed copy stays closed (a superseded / missed copy must not be
    -- turned into "done"); reopening is a manager action, as in the Tasks page.
    if old.status in ('cancelled', 'approved') then
      raise exception 'Only an executive director or app manager can reopen a closed recurring task.'
        using errcode = '42501';
    elsif new.status = 'cancelled' then
      raise exception 'Only an executive director or app manager can cancel a recurring task.'
        using errcode = '42501';
    elsif new.status = 'submitted' and old.reviewer_id is null then
      raise exception 'A recurring task can be submitted for review only when it already has a reviewer; with no reviewer, use Mark done.'
        using errcode = '42501';
    elsif (new.status = 'approved'
           -- 'submitted' with reviewer = assignee becomes 'approved' in
           -- task_sync_completed_flag (Rule 1), so it is held to the same rule
           or (new.status = 'submitted' and new.reviewer_id = new.assigned_to))
          and not (   (v_uid = old.assigned_to and new.assigned_to is not distinct from old.assigned_to
                       and (old.reviewer_id is null or old.reviewer_id = old.assigned_to))
                   or (new.status = 'approved' and v_uid = old.reviewer_id and old.status = 'submitted')) then
      raise exception 'A recurring task is closed by its assignee (Mark done, when it has no reviewer) or by its reviewer after it is submitted.'
        using errcode = '42501';
    end if;
  end if;
  return new;
end;
$$;

drop function if exists public.is_home_director_for_recurring_copies();
