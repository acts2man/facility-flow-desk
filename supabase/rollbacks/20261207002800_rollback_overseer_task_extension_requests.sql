-- Rollback for 20261207002800_overseer_task_extension_requests.sql.  NOT in supabase/migrations on purpose (never auto-applied).
-- Run it by hand, once, only if the extension-request feature must come out. It:
--   * drops the request table, its functions and both triggers,
--   * puts the live v_task_metrics back (days_late from due_date again),
--   * puts the task_event UPDATE / DELETE policies and the authenticated UPDATE / DELETE privileges back as they were on live
--     (read 2026-12-07; anon had no grant that this restores, and none is added),
--   * drops task.original_due_date.  DATA LOSS, said plainly: every stamped original date is gone, and every requested / approved /
--     declined request with it. Task due dates already moved by approvals stay where they are; task_event rows already written stay.
-- Order matters: the view is recreated first so nothing depends on the column when it is dropped.
begin;

drop trigger if exists trg_task_due_date_guard on public.task;
drop trigger if exists trg_task_event_append_only on public.task_event;

create or replace view public.v_task_metrics with (security_invoker = true) as
 SELECT id AS task_id,
    title,
    assigned_to AS assignee,
    reviewer_id AS reviewer,
    assigned_by,
    priority,
    status,
    due_date,
    created_at,
    first_submitted_at,
    closed_at,
    last_activity_at,
    COALESCE(rework_count, 0) AS rework_count,
        CASE
            WHEN first_submitted_at IS NOT NULL THEN round(EXTRACT(epoch FROM first_submitted_at - created_at) / 86400.0)::integer
            ELSE NULL::integer
        END AS days_to_first_submit,
        CASE
            WHEN closed_at IS NOT NULL THEN round(EXTRACT(epoch FROM closed_at - created_at) / 86400.0)::integer
            ELSE NULL::integer
        END AS days_to_close,
        CASE
            WHEN due_date IS NULL THEN 0
            WHEN closed_at IS NOT NULL THEN GREATEST(0, (closed_at AT TIME ZONE 'America/Los_Angeles'::text)::date - due_date)
            ELSE GREATEST(0, (now() AT TIME ZONE 'America/Los_Angeles'::text)::date - due_date)
        END AS days_late,
        CASE
            WHEN last_activity_at IS NOT NULL THEN GREATEST(0, (now() AT TIME ZONE 'America/Los_Angeles'::text)::date - (last_activity_at AT TIME ZONE 'America/Los_Angeles'::text)::date)
            ELSE NULL::integer
        END AS days_since_activity,
    (status = ANY (ARRAY['pending'::text, 'rework'::text])) AND due_date IS NOT NULL AND due_date < (now() AT TIME ZONE 'America/Los_Angeles'::text)::date AS is_overdue,
    task_type,
    error_corrected,
    to_char((created_at AT TIME ZONE 'America/Los_Angeles'::text), 'YYYY-MM'::text) AS created_month,
        CASE
            WHEN closed_at IS NOT NULL THEN to_char((closed_at AT TIME ZONE 'America/Los_Angeles'::text), 'YYYY-MM'::text)
            ELSE NULL::text
        END AS closed_month
   FROM task t;

grant update, delete on public.task_event to authenticated;
drop policy if exists task_event_update on public.task_event;
create policy task_event_update on public.task_event for update to authenticated
  using (exists (select 1 from public.task t where t.id = task_event.task_id)) with check (true);
drop policy if exists task_event_delete on public.task_event;
create policy task_event_delete on public.task_event for delete to authenticated
  using (exists (select 1 from public.task t where t.id = task_event.task_id));

drop table if exists public.task_extension_request;   -- its policies call can_decide_task_extension(), so the table goes before the functions
drop function if exists public.task_extension_inbox();
drop function if exists public.task_extension_decide(uuid, text, text);
drop function if exists public.task_extension_submit(uuid, date, text);
drop function if exists public.can_decide_task_extension(uuid);
drop function if exists public.task_extension_approvers(uuid);
drop function if exists public.task_event_append_only();
drop function if exists public.task_due_date_guard();
drop function if exists public.task_assignee_is_overseer(uuid);

alter table public.task drop column if exists original_due_date;

commit;
