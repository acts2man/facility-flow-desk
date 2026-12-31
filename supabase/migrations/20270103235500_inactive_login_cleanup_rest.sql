-- Second part of the cleanup for the turned-off login (see 20270103232500): four open tasks the first part skipped.
-- Reviewer and escalation contact move off the inactive login, old values kept in inactive_login_cleanup_backup.
--   * three resident-services follow-ups -> the current Resident Services seat (weekly_insurance_rsc_assignee())
--   * one accounting follow-up already assigned to the accountant -> the Operations seat (holder of the 'operations' token)
-- Only rows still pointing at the old login are touched; nothing is deleted.
do $$
declare
  v_old constant uuid := '9e7213a0-728c-446f-bcc6-9d6c06170b7d';
  v_rsc uuid;
  v_ops uuid;
  v_rsc_ids constant uuid[] := array['23021466-f6e5-4e96-99a6-79dcf2c9b749','c9a817b8-39e9-4b4a-b09e-3c0aee6d88b9','9a4754c7-9612-4ba0-a315-9fb28758b5fe']::uuid[];
  v_ops_id constant uuid := '63438bd4-d640-4df6-8224-e6f48a1cc339';
begin
  if exists (select 1 from public.user_profile where id = v_old and is_active is true) then return; end if;
  select user_id into v_rsc from public.weekly_insurance_rsc_assignee() limit 1;
  select up.id into v_ops
    from public.functional_assignment fa
    join public.user_profile up on lower(up.email) = lower(fa.user_email)
   where up.is_active is true and fa.additional_roles @> '"operations"'::jsonb
   order by up.id limit 1;

  if v_rsc is not null and v_rsc <> v_old then
    insert into public.inactive_login_cleanup_backup (kind, row_id, old_value)
    select 'task_reviewer', t.id::text, t.reviewer_id::text from public.task t where t.id = any (v_rsc_ids) and t.reviewer_id = v_old;
    insert into public.inactive_login_cleanup_backup (kind, row_id, old_value)
    select 'task_escalated_to', t.id::text, t.escalated_to::text from public.task t where t.id = any (v_rsc_ids) and t.escalated_to = v_old;
    update public.task t set reviewer_id = v_rsc, updated_at = now() where t.id = any (v_rsc_ids) and t.reviewer_id = v_old;
    update public.task t set escalated_to = v_rsc, updated_at = now() where t.id = any (v_rsc_ids) and t.escalated_to = v_old;
  end if;

  if v_ops is not null and v_ops <> v_old then
    insert into public.inactive_login_cleanup_backup (kind, row_id, old_value)
    select 'task_reviewer', t.id::text, t.reviewer_id::text from public.task t where t.id = v_ops_id and t.reviewer_id = v_old;
    insert into public.inactive_login_cleanup_backup (kind, row_id, old_value)
    select 'task_escalated_to', t.id::text, t.escalated_to::text from public.task t where t.id = v_ops_id and t.escalated_to = v_old;
    update public.task t set reviewer_id = v_ops, updated_at = now() where t.id = v_ops_id and t.reviewer_id = v_old;
    update public.task t set escalated_to = v_ops, updated_at = now() where t.id = v_ops_id and t.escalated_to = v_old;
  end if;
end $$;
