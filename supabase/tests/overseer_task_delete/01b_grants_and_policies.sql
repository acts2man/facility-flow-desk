-- Live grants and row-security policies on task / task_comment / task_event (read 2026-12-07 from pg_policy). Loaded AFTER the real
-- can_see_task exists. task_delete / task_select / task_update carry the live CASE; nothing here is the migration's.
grant select on public.user_profile, public.functional_assignment, public.facility, public.user_coverage to authenticated;
grant select, insert, update, delete, references, trigger on public.task to authenticated;
grant select, insert, update, delete, references, trigger on public.task_event to authenticated;
grant select, insert, update, delete, references, trigger on public.task_comment to authenticated;

alter table public.task enable row level security;
create policy task_select on public.task for select to authenticated using (
  case when task_type = 'legal_case' then public.is_legal_exec()
       when task_type = 'permit_item' then public.is_exec_projects_access()
       when task_type = 'licensing_item' then public.is_licensing_access()
       else public.can_see_task(assigned_to, assigned_by, reviewer_id, requested_approver_id, escalated_to) end);
create policy task_insert on public.task for insert to authenticated with check (
  (task_type is distinct from 'legal_case' or public.is_legal_exec())
  and (task_type is distinct from 'permit_item' or public.is_exec_projects_access())
  and (task_type is distinct from 'licensing_item' or public.is_licensing_access()));
create policy task_update on public.task for update to authenticated using (
  case when task_type = 'legal_case' then public.is_legal_exec()
       when task_type = 'permit_item' then public.is_exec_projects_access()
       when task_type = 'licensing_item' then public.is_licensing_access()
       else public.can_see_task(assigned_to, assigned_by, reviewer_id, requested_approver_id, escalated_to) end)
  with check (
  (task_type is distinct from 'legal_case' or public.is_legal_exec())
  and (task_type is distinct from 'permit_item' or public.is_exec_projects_access())
  and (task_type is distinct from 'licensing_item' or public.is_licensing_access()));
create policy task_delete on public.task for delete to authenticated using (
  case when task_type = 'legal_case' then public.is_legal_exec()
       when task_type = 'permit_item' then public.is_exec_projects_access()
       when task_type = 'licensing_item' then public.is_licensing_access()
       else public.can_see_task(assigned_to, assigned_by, reviewer_id, requested_approver_id, escalated_to) end);

alter table public.task_event enable row level security;
create policy task_event_select on public.task_event for select to authenticated using (exists (select 1 from public.task t where t.id = task_event.task_id));
create policy task_event_insert on public.task_event for insert to authenticated with check (true);
create policy task_event_update on public.task_event for update to authenticated using (exists (select 1 from public.task t where t.id = task_event.task_id)) with check (true);
create policy task_event_delete on public.task_event for delete to authenticated using (exists (select 1 from public.task t where t.id = task_event.task_id));

alter table public.task_comment enable row level security;
create policy task_comment_select on public.task_comment for select to authenticated using (exists (select 1 from public.task t where t.id = task_comment.task_id));
create policy task_comment_insert on public.task_comment for insert to authenticated with check (true);
create policy task_comment_update on public.task_comment for update to authenticated using (exists (select 1 from public.task t where t.id = task_comment.task_id)) with check (true);
create policy task_comment_delete on public.task_comment for delete to authenticated using (exists (select 1 from public.task t where t.id = task_comment.task_id));

-- The service role bypasses row security on live; the fixture says so explicitly.
alter role service_role bypassrls;
grant all on public.task, public.task_event, public.task_comment, public.user_profile, public.functional_assignment to service_role;
