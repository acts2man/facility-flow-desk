-- Live grants and row-security policies on task / task_event (read 2026-12-07). Loaded AFTER the real can_see_task exists.
grant select on public.user_profile, public.functional_assignment, public.facility, public.user_coverage to authenticated;
grant select, insert, update, delete, references, trigger on public.task to authenticated;
grant select, insert, update, delete, references, trigger on public.task_event to authenticated;
grant select on public.v_task_metrics to authenticated;

alter table public.task enable row level security;
create policy task_select on public.task for select to authenticated
  using (public.can_see_task(assigned_to, assigned_by, reviewer_id, requested_approver_id, escalated_to));
create policy task_insert on public.task for insert to authenticated with check (true);
create policy task_update on public.task for update to authenticated
  using (public.can_see_task(assigned_to, assigned_by, reviewer_id, requested_approver_id, escalated_to)) with check (true);
create policy task_delete on public.task for delete to authenticated
  using (public.can_see_task(assigned_to, assigned_by, reviewer_id, requested_approver_id, escalated_to));

alter table public.task_event enable row level security;
create policy task_event_select on public.task_event for select to authenticated using (exists (select 1 from public.task t where t.id = task_event.task_id));
create policy task_event_insert on public.task_event for insert to authenticated with check (true);
create policy task_event_update on public.task_event for update to authenticated using (exists (select 1 from public.task t where t.id = task_event.task_id)) with check (true);
create policy task_event_delete on public.task_event for delete to authenticated using (exists (select 1 from public.task t where t.id = task_event.task_id));


-- system_alert: live has one permissive policy, authenticated_all (every signed-in login can read and write it).
grant select, insert, update, delete on public.system_alert to authenticated;
alter table public.system_alert enable row level security;
create policy authenticated_all on public.system_alert for all to authenticated using (true) with check (true);

-- service_role: on Supabase it has BYPASSRLS and full table grants. The proof's "scheduler" cases depend on that.
do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'service_role') then create role service_role nologin bypassrls; end if;
  alter role service_role bypassrls;
end $$;
grant usage on schema public to service_role;
grant all on all tables in schema public to service_role;
