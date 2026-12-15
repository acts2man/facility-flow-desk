-- system_alert: a signed-in login can no longer link an alert to a task, or resolve a task-linked alert that is not theirs.
-- DRAFT. Pending owner approval and a separate reviewer. Not live until merged and the merge deploy applies it.
--
-- The finding (read on live 2026-12-12): public.system_alert has ONE permissive policy, authenticated_all (FOR ALL, true / true), and
-- authenticated holds INSERT / UPDATE / DELETE. public.resolve_alert_tasks() (SECURITY DEFINER, runs as the owner) cancels EVERY open task
-- whose linked alert has resolved_at set, except recurring_task and walkthrough_item. It is called by the daily cron job
-- promote_alerts_to_tasks and by two server functions. So any signed-in login could (A) insert an alert that already carries a victim's
-- task_id and resolved_at, or (B) update any alert to set task_id and resolved_at, and the next run cancelled that person's task. The three
-- restrictive policies already on the table only shield legal, licensing and permit tasks.
--
-- The smallest change that closes it, without touching resolve_alert_tasks() or any writer that works today:
--   1. A browser (a DIRECT signed-in statement) may never set or change system_alert.task_id. The only code that sets it is
--      promote_alerts_to_tasks (SECURITY DEFINER); no browser code does (src/ was read: no SystemAlert write sends task_id).
--   2. On an alert that ALREADY carries a task_id, a browser may not change who it is addressed to (assigned_role, notify_roles,
--      assigned_to_user_id), and may set or change resolved_at only if the caller is allowed to act on it: they can see the task
--      (task party, executive, Home Director, or covering user: the task_select rule), OR the alert is addressed to them, OR their PRIMARY
--      functional role is the alert's assigned_role or in its notify_roles. That keeps a person resolving an alert addressed to them (what
--      AlertCenter does today) working, and refuses a stranger.
--   3. Everything else is unchanged: any signed-in login can still create alerts without a task_id and resolve alerts that carry none
--      (all but 108 of the 5,240 live rows carry no task_id; every browser flow in src/ that resolves an alert touches only those).
--
-- "Direct" is the same test task_stamp_created_by() and the notes insert stamp use: current_user = 'authenticated', a signed-in uid, and the
-- statement has exactly one call frame (this trigger). A SECURITY DEFINER function (promote_alerts_to_tasks, the check_* and sync_* sweeps,
-- task_close_*_siblings, walkthrough_task_cancel, ...), the service role (edge functions), pg_cron and the table owner run as another
-- role and pass untouched. An invoker function called by a signed-in login (discharge_resident, the sync_*_alerts) adds a frame and passes
-- untouched too; none of those mentions task_id except sync_cpr_renewal_alerts, which only service_role can execute.
--
-- Refusal is SQLSTATE 42501 with a plain sentence. No table, policy, grant on the table or existing function is changed.
-- No billing, payment, payout or resident object is touched.
-- Rollback: supabase/rollbacks/20261215065100_rollback_system_alert_task_link_lock.sql

-- 1. the yes / no helper (reads the caller's own access only; same facts the task policies and the alert screens already use)
create or replace function public.system_alert_may_resolve_task_alert(
  p_task_id uuid, p_assigned_role text, p_notify_roles text[], p_assigned_to_user_id text)
returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce(auth.uid() is not null    -- coalesce: an alert addressed to nobody makes the OR chain NULL, which must read as "no", never as "yes"
     and (
       -- can see the task (the task_select rule). Legal, permit and licensing tasks have their own gates and no client path here.
       exists (select 1 from public.task t
                where t.id = p_task_id
                  and t.task_type is distinct from 'legal_case'
                  and t.task_type is distinct from 'permit_item'
                  and t.task_type is distinct from 'licensing_item'
                  and public.can_see_task(t.assigned_to, t.assigned_by, t.reviewer_id, t.requested_approver_id, t.escalated_to))
       -- the alert is addressed to this login
       or p_assigned_to_user_id = auth.uid()::text
       -- the alert is addressed to this login's PRIMARY functional role
       or exists (select 1 from public.user_profile up
                    join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
                   where up.id = auth.uid() and coalesce(up.is_active, false)
                     and public.normalize_role(fa.assigned_role) = any (array[p_assigned_role] || coalesce(p_notify_roles, array[]::text[])))
     ), false)
$$;
revoke all on function public.system_alert_may_resolve_task_alert(uuid, text, text[], text) from public, anon;
grant execute on function public.system_alert_may_resolve_task_alert(uuid, text, text[], text) to authenticated, service_role;

-- 2. the guard (SECURITY INVOKER on purpose: current_user must stay the caller's role for the "direct statement" test)
create or replace function public.system_alert_task_link_guard() returns trigger
language plpgsql set search_path = public, pg_temp as $$
declare v_ctx text;
begin
  if current_user <> 'authenticated' or auth.uid() is null then
    return new;                                   -- owner, service role, pg_cron, SECURITY DEFINER code: untouched
  end if;
  get diagnostics v_ctx = pg_context;
  if position(E'\n' in btrim(v_ctx, E'\n')) > 0 then
    return new;                                   -- issued by a function, trigger or DO block (trusted server code), not a direct statement
  end if;

  if tg_op = 'INSERT' then
    if new.task_id is not null then
      raise exception 'An alert cannot be linked to a task from the app. The server links promoted alerts to their tasks.' using errcode = '42501';
    end if;
    return new;
  end if;

  -- UPDATE
  if new.task_id is distinct from old.task_id then
    raise exception 'An alert cannot be linked to, or moved off, a task from the app. The server links promoted alerts to their tasks.' using errcode = '42501';
  end if;
  if old.task_id is not null then
    if new.assigned_role is distinct from old.assigned_role
       or new.notify_roles is distinct from old.notify_roles
       or new.assigned_to_user_id is distinct from old.assigned_to_user_id then
      raise exception 'Who a task-linked alert is addressed to cannot be changed from the app.' using errcode = '42501';
    end if;
    if new.resolved_at is not null and new.resolved_at is distinct from old.resolved_at
       and not public.system_alert_may_resolve_task_alert(old.task_id, old.assigned_role, old.notify_roles, old.assigned_to_user_id) then
      raise exception 'You cannot resolve this alert: it is linked to a task that belongs to someone else, and resolving it would cancel that task.' using errcode = '42501';
    end if;
  end if;
  return new;
end $$;
revoke all on function public.system_alert_task_link_guard() from public, anon;

drop trigger if exists system_alert_task_link_guard on public.system_alert;
create trigger system_alert_task_link_guard
  before insert or update on public.system_alert
  for each row execute function public.system_alert_task_link_guard();

comment on function public.system_alert_task_link_guard() is
  'BEFORE INSERT/UPDATE on system_alert. For a DIRECT signed-in statement only: task_id is server-only; on a task-linked alert the addressee is fixed and resolved_at may be set only by someone who can act on it. Pass-through for the owner, service role, pg_cron, SECURITY DEFINER and invoker-function writers. Added 20261215065100.';
comment on function public.system_alert_may_resolve_task_alert(uuid, text, text[], text) is
  'True when the signed-in caller can see the task, the alert is addressed to them, or their PRIMARY functional role is the alert''s assigned_role / in notify_roles. Used only by system_alert_task_link_guard(). Added 20261215065100.';

notify pgrst, 'reload schema';
