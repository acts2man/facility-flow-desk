-- Approval requests: the alert to the executives is written by the database, not by the requester's browser.
--
-- WHY. When someone raises an approval request, the Tasks page works out "who are the executives" by reading functional_assignment, then
-- writes one system_alert per executive. An Administrator Overseer cannot read those rows (restrictive policy
-- functional_assignment_overseer_home_lock), so her screen found ZERO executives, wrote no alert, and showed the red toast
-- "Approval request saved - nobody notified". On live (read 2026-12-12) that happened twice, both Dec 9, both by the overseer login; the
-- $2,000 request sat with no alert to any executive until one approved it on Dec 10.
--
-- WHAT. One SECURITY DEFINER function the requester calls right after she saves the request. It decides the recipients with exactly the
-- rule the screen used (src/lib/taskApprovals.js approvalRecipients): the named approver when one is named and still valid
-- (executive_director or home_director, active), otherwise every ACTIVE executive_director; never the requester. app_manager and
-- home_director are NOT in the untargeted tier, as before. Nobody's right to approve changes. It writes the same system_alert rows
-- (same type, same context_key per recipient, same title and description), idempotent on the open context_key.
--
-- WHAT IT WILL NOT DO. It returns user ids and counts only, never an email, a name or a role. It works only for the request's own
-- requester, only while the request is pending and under 30 minutes old, and never for an extension-request approval (those have their
-- own server-side notifier). It sends no email and creates no task. No existing request is touched (nothing is backfilled).
--
-- WHO CAN CALL IT: any signed-in login, but it answers only for an approval request that login raised (task.assigned_by = auth.uid()).
-- anon and PUBLIC have no EXECUTE. WHO CAN READ / WRITE: it reads user_profile, functional_assignment, task; it inserts system_alert only.

create or replace function public.task_approval_notify_executives(p_task_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_uid     uuid := auth.uid();
  v_task    record;
  v_named   boolean := false;
  v_all     uuid[] := '{}';
  v_new     uuid[] := '{}';
  v_r       uuid;
  v_amount  text;
  v_label   text;
  v_title   text;
  v_desc    text;
  v_rows    int;
begin
  if v_uid is null then
    raise exception 'Sign in to send an approval request.' using errcode = '42501';
  end if;

  select t.id, t.title, t.task_type, t.status, t.assigned_by, t.requested_approver_id,
         t.approval_category, t.approval_amount, t.created_at
    into v_task
    from public.task t
   where t.id = p_task_id;

  -- One answer for "no such task", "not an approval", "not yours", "already decided" and "too old", so this cannot be used to probe tasks.
  if not found
     or v_task.task_type is distinct from 'approval_request'
     or v_task.approval_category is not distinct from 'task_extension'
     or v_task.status is distinct from 'pending'
     or v_task.assigned_by is distinct from v_uid
     or v_task.created_at < now() - interval '30 minutes' then
    raise exception 'This is not an open approval request of yours.' using errcode = '42501';
  end if;

  -- A named approver counts only while still valid (active executive_director or home_director); a stale name falls back to the tier.
  if v_task.requested_approver_id is not null and exists (
       select 1
         from public.user_profile up
         join public.functional_assignment fa on lower(btrim(fa.user_email)) = lower(btrim(up.email))
        where up.id = v_task.requested_approver_id
          and up.is_active is true
          and lower(btrim(fa.assigned_role)) in ('executive_director', 'home_director')) then
    v_named := true;
    v_all := array(select v_task.requested_approver_id where v_task.requested_approver_id <> v_uid);
  else
    v_all := array(
      select distinct up.id
        from public.user_profile up
        join public.functional_assignment fa on lower(btrim(fa.user_email)) = lower(btrim(up.email))
       where up.is_active is true
         and lower(btrim(fa.assigned_role)) = 'executive_director'
         and up.id <> v_uid
       order by up.id);
  end if;

  v_amount := case when v_task.approval_amount is null then ''
                   else '$' || to_char(v_task.approval_amount, 'FM999,999,999,990.00') end;
  v_label := case v_task.approval_category
    when 'payment_plan' then 'Payment plan'   when 'write_off' then 'Write-off'
    when 'fee_waiver' then 'Fee waiver'       when 'refund' then 'Refund'
    when 'ap_disbursement' then 'AP disbursement' when 'rate_exception' then 'Rate exception'
    when 'subscription' then 'Subscription / membership' when 'software' then 'Software / license'
    when 'equipment' then 'Equipment / furniture' when 'supplies' then 'Supplies / bulk order'
    when 'vendor_contract' then 'New vendor or contract' when 'repair' then 'Repair / maintenance'
    when 'marketing' then 'Marketing / advertising' when 'travel' then 'Travel'
    when 'hiring' then 'Hiring / new contractor' when 'contractor_rate' then 'Contractor pay rate change'
    when 'bonus' then 'Bonus / incentive pay'   when 'policy_exception' then 'Policy exception'
    when 'other' then 'Other'
    else coalesce(v_task.approval_category, '—') end;
  v_title := 'Approval needed' || case when v_amount <> '' then ' (' || v_amount || ')' else '' end
             || ': ' || coalesce(nullif(v_task.title, ''), 'Task');
  v_desc  := v_label || ' request awaiting an executive decision. The first approval closes it.';

  foreach v_r in array v_all loop
    insert into public.system_alert
      (alert_type, alert_domain, severity, assigned_to_user_id, title, description, action_url,
       context_key, source_entity_type, source_entity_id, triggered_by_action, escalation_status)
    values
      ('task_approval_requested', 'task', 'warning', v_r::text, v_title, v_desc,
       '/tasks?task=' || v_task.id::text,
       'task_approval_requested_' || v_task.id::text || '_' || v_r::text,
       'task', v_task.id::text, 'task_module', 'none')
    on conflict (context_key) where resolved_at is null do nothing;
    get diagnostics v_rows = row_count;
    if v_rows > 0 then v_new := v_new || v_r; end if;
  end loop;

  -- Ids and counts only. No email, name or role leaves this function.
  return jsonb_build_object(
    'ok', true,
    'targeted', v_named,
    'recipient_count', coalesce(cardinality(v_all), 0),
    'new_recipient_ids', to_jsonb(v_new));
end;
$$;

revoke all on function public.task_approval_notify_executives(uuid) from public, anon;
grant execute on function public.task_approval_notify_executives(uuid) to authenticated;

comment on function public.task_approval_notify_executives(uuid) is
  'Writes the "Approval needed" system_alert rows for an approval request, as the database, so a login that cannot read functional_assignment (the Administrator Overseer) still alerts the executives. Recipients: the valid named approver, else every active executive_director, never the requester. Caller must be the request''s own requester, request pending and under 30 minutes old. Returns ids and counts only. Idempotent on the open context_key. Sends no email.';
