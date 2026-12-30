-- Home Director may edit, cancel, reopen and reassign a recurring task copy (owner decision 2026-12-30).
-- The only change to task_recurring_task_guard() is one extra condition on its manager bypass; every other line is live's
-- (md5 of the body read from live 2026-12-30 = aad1ec06a271c5af34cff703a98f18b8, identical to 20261117180100).
-- Insert / delete / re-type of a copy, templates and holidays stay executive-only. Rollback: supabase/rollbacks/20261230234500_rollback_home_director_recurring_copies.sql
set local lock_timeout = '3s';

create or replace function public.is_home_director_for_recurring_copies()
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1
      from public.user_profile up
      join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
     where up.id = auth.uid()
       and coalesce(up.is_active, false)
       and fa.assigned_role = 'home_director'
  );
$$;
revoke all on function public.is_home_director_for_recurring_copies() from public, anon;
grant execute on function public.is_home_director_for_recurring_copies() to authenticated, service_role;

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

  -- Home Director (owner decision 2026-12-30): may edit, cancel, reopen and reassign a recurring COPY like the executive tier. Templates,
  -- holidays, creating and deleting copies are not touched (they use can_manage_recurring_tasks(), which is unchanged).
  if public.can_manage_recurring_tasks() or public.is_home_director_for_recurring_copies() then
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
