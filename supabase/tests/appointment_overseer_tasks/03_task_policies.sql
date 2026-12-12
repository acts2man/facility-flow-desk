-- Live's task policies, narrowed to the branches this proof exercises (the legal / permit / licensing branches and the
-- overseer-delete branch are not part of this change and are left out of the fixture). Loaded after 01c, because
-- can_see_task has to exist first.
create policy task_select on public.task for select to authenticated
  using (public.can_see_task(assigned_to, assigned_by, reviewer_id, requested_approver_id, escalated_to));
create policy task_insert on public.task for insert to authenticated with check (true);
create policy task_update on public.task for update to authenticated
  using (public.can_see_task(assigned_to, assigned_by, reviewer_id, requested_approver_id, escalated_to))
  with check (true);
