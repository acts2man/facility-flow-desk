-- One-time cleanup for the former RSC login (turned off; profile inactive, Auth login banned).
-- 1) Reviewer / escalation contact on open ordinary tasks moves to the current RSC seat
--    (weekly_insurance_rsc_assignee(): the active primary Resident Services Coordinator). Old values are kept in a
--    backup table so this can be reversed. Two tasks that fit neither seat are left alone and listed in the PR thread.
-- 2) Her open in-app alerts are marked resolved (not deleted); none is linked to a task, so resolve_alert_tasks()
--    cannot cancel anything. Old state kept in the backup table.
-- Writes no billing object. The authorization task is handled by its own PR.

create table if not exists public.inactive_login_cleanup_backup (
  id bigserial primary key,
  kind text not null check (kind in ('task_reviewer','task_escalated_to','alert_resolved')),
  row_id text not null,
  old_value text,
  done_at timestamptz not null default now()
);
alter table public.inactive_login_cleanup_backup enable row level security;
revoke all on public.inactive_login_cleanup_backup from public, anon, authenticated;

do $$
declare
  v_old constant uuid := '9e7213a0-728c-446f-bcc6-9d6c06170b7d';
  v_rsc uuid;
  v_skip constant uuid[] := array['63438bd4-d640-4df6-8224-e6f48a1cc339','9a4754c7-9612-4ba0-a315-9fb28758b5fe']::uuid[];
begin
  if exists (select 1 from public.user_profile up left join auth.users au on au.id = up.id
              where up.id = v_old and up.is_active is not true) is false then
    return; -- login not turned off: do nothing
  end if;
  select user_id into v_rsc from public.weekly_insurance_rsc_assignee() limit 1;

  if v_rsc is not null and v_rsc <> v_old then
    insert into public.inactive_login_cleanup_backup (kind, row_id, old_value)
    select 'task_reviewer', t.id::text, t.reviewer_id::text from public.task t
     where t.reviewer_id = v_old and t.status in ('pending','rework','submitted')
       and t.task_type is not distinct from 'task' and t.id <> all (v_skip);
    insert into public.inactive_login_cleanup_backup (kind, row_id, old_value)
    select 'task_escalated_to', t.id::text, t.escalated_to::text from public.task t
     where t.escalated_to = v_old and t.status in ('pending','rework','submitted')
       and t.task_type is not distinct from 'task' and t.id <> all (v_skip);

    update public.task t set reviewer_id = v_rsc, updated_at = now()
     where t.reviewer_id = v_old and t.status in ('pending','rework','submitted')
       and t.task_type is not distinct from 'task' and t.id <> all (v_skip);
    update public.task t set escalated_to = v_rsc, updated_at = now()
     where t.escalated_to = v_old and t.status in ('pending','rework','submitted')
       and t.task_type is not distinct from 'task' and t.id <> all (v_skip);
  end if;

  insert into public.inactive_login_cleanup_backup (kind, row_id, old_value)
  select 'alert_resolved', a.id::text, null from public.system_alert a
   where a.assigned_to_user_id::text = v_old::text and a.resolved_at is null and a.task_id is null;
  update public.system_alert a
     set resolved_at = now(), resolved_by = 'system',
         resolved_notes = 'Closed: this login was turned off.'
   where a.assigned_to_user_id::text = v_old::text and a.resolved_at is null and a.task_id is null;
end $$;
