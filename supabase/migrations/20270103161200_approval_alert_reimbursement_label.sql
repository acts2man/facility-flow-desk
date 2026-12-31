-- Plain label for the reimbursement category in the executive approval alert.
-- Body is the live task_approval_notify_executives (md5 of prosrc checked against 20261230053500), plus one label line.
set local lock_timeout = '3s';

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
         t.approval_category, t.approval_amount, t.approval_rate_unit, t.created_at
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
  -- A pay rate change asks for an INCREASE (owner rule 2026-12-29), so the alert says so: "+$2.00 per day increase".
  if v_amount <> '' and v_task.approval_category = 'contractor_rate' then
    v_amount := '+' || v_amount
                || case when v_task.approval_rate_unit is not null then ' per ' || v_task.approval_rate_unit else '' end
                || ' increase';
  end if;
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
    when 'holiday_pay' then 'Holiday / special day pay'
    when 'reimbursement' then 'Reimbursement'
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
