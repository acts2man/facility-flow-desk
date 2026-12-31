set local lock_timeout = '3s';
-- Placement approval tasks and the "approved / denied" notice tasks are made by the database, which wrote no
-- task_assigned alert, so send-alert-task-emails (it mails every alert that carries a task_id) never told the
-- approvers or the asking agent (meeting 2026-12-28). One AFTER INSERT trigger adds the same alert the browser
-- and the recurring-task generator already write. Writes system_alert only; no billing table is touched.
create or replace function public.placement_task_assigned_alert()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
begin
  if new.task_type in ('placement_approval', 'placement_decision_notice')
     and new.assigned_to is not null
     and exists (select 1 from public.user_profile up where up.id = new.assigned_to and up.is_active) then
    insert into public.system_alert (
      alert_type, alert_domain, severity, assigned_to_user_id, title, description, action_url, context_key,
      source_entity_type, source_entity_id, triggered_by_action, escalation_status, task_id, promotable)
    values (
      'task_assigned', 'task', 'info', new.assigned_to::text,
      'New task: ' || new.title || coalesce(' (due ' || new.due_date::text || ')', ''),
      left(coalesce(new.description, ''), 500),
      '/tasks?task=' || new.id::text, 'task_assigned_' || new.id::text,
      'task', new.id::text, new.task_type, 'none', new.id, false)
    on conflict do nothing;
  end if;
  return new;
exception when others then
  raise warning 'placement_task_assigned_alert failed: %', sqlerrm; -- never block the task
  return new;
end;
$fn$;
revoke all on function public.placement_task_assigned_alert() from public, anon, authenticated;

drop trigger if exists trg_task_placement_assigned_alert on public.task;
create trigger trg_task_placement_assigned_alert
  after insert on public.task
  for each row execute function public.placement_task_assigned_alert();

-- Backfill: tasks still open that never got an alert.
insert into public.system_alert (
  alert_type, alert_domain, severity, assigned_to_user_id, title, description, action_url, context_key,
  source_entity_type, source_entity_id, triggered_by_action, escalation_status, task_id, promotable)
select 'task_assigned', 'task', 'info', t.assigned_to::text,
       'New task: ' || t.title || coalesce(' (due ' || t.due_date::text || ')', ''), left(coalesce(t.description, ''), 500),
       '/tasks?task=' || t.id::text, 'task_assigned_' || t.id::text,
       'task', t.id::text, t.task_type, 'none', t.id, false
  from public.task t
  join public.user_profile up on up.id = t.assigned_to and up.is_active
 where t.task_type in ('placement_approval', 'placement_decision_notice')
   and t.status in ('pending', 'rework')
   and not exists (select 1 from public.system_alert a where a.task_id = t.id and a.alert_type = 'task_assigned')
on conflict do nothing;
