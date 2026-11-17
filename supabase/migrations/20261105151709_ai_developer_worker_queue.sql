-- Queue contract for the isolated GitHub Actions worker (no automatic DB execution).
alter table public.ai_developer_job
  add column if not exists area text not null default 'dashboard_ui',
  add column if not exists scoped_task jsonb,
  add column if not exists investigation jsonb,
  add column if not exists plan_summary text;

alter table public.ai_developer_job
  add constraint ai_developer_job_area_check
  check (area in ('dashboard_ui', 'resident_ui', 'facility_ui', 'task_ui', 'reports_ui'));

-- Browser may choose an approved module when creating the job, but cannot
-- overwrite the worker's scoped task, investigation, cost, or status.
grant insert (area) on public.ai_developer_job to authenticated;

-- Only an admin who owns a job can approve a fully investigated plan.
-- The only browser-writable field is status; the policy pins its sole valid
-- transition from plan_ready to approved. All other status writes are denied.
grant update (status) on public.ai_developer_job to authenticated;
create policy "ai_developer_job_owner_approve_plan"
  on public.ai_developer_job for update to authenticated
  using (
    status = 'plan_ready'
    and requested_by = (select auth.uid())
    and exists (
      select 1 from public.user_profile p
      where p.id = (select auth.uid()) and p.role = 'admin'
    )
  )
  with check (
    status = 'approved'
    and requested_by = (select auth.uid())
    and exists (
      select 1 from public.user_profile p
      where p.id = (select auth.uid()) and p.role = 'admin'
    )
  );
