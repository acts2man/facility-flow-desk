-- Twice-monthly "pay transportation" task.
--   Trips done the 1st-15th are paid on the 20th  -> task created on the 15th, due the 20th.
--   Trips done the 16th-month end are paid on the 5th -> task created on the 1st, due the 5th.
-- Created by the daily cron below; the 08:50 PT send-alert-task-emails digest emails the assignee
-- the morning it is created, and task-reminder-sweep reminds at T-3, T-1, due day, and daily after.
-- To hand this to accounting later: change v_assignee_email below (one line).
CREATE OR REPLACE FUNCTION public.generate_transportation_payment_tasks(p_dry_run boolean DEFAULT false, p_date date DEFAULT NULL)
 RETURNS TABLE(action text, title text, due_date date)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_today          date := coalesce(p_date, (now() at time zone 'America/Los_Angeles')::date);
  v_assignee_email constant text := 'ninaj1984@gmail.com';
  v_assigner_email constant text := 'troy@reputationguardians.net';
  v_kind text; v_range text; v_pay date; v_title text; v_desc text; v_ac text;
  v_month text; v_key uuid; v_assignee uuid; v_by uuid; v_task uuid;
  v_action text := 'not a trigger day';
begin
  if extract(day from v_today) = 15 then
    v_kind  := 'mid';
    v_pay   := date_trunc('month', v_today)::date + 19;
    v_range := format('%s 1 through %s 15', trim(to_char(v_today,'Month')), trim(to_char(v_today,'Month')));
  elsif extract(day from v_today) = 1 then
    v_kind  := 'end';
    v_pay   := v_today + 4;
    v_range := format('%s 16 through %s %s', trim(to_char(v_today - 1,'Month')), trim(to_char(v_today - 1,'Month')), extract(day from (v_today - 1))::int);
  else
    return query select v_action, null::text, null::date;
    return;
  end if;

  v_month := to_char(v_today, 'YYYY-MM');
  v_key   := md5('transportation_payment:' || v_kind || ':' || v_month)::uuid;
  v_title := format('Pay transportation — trips %s (pay on %s)', v_range, trim(to_char(v_pay,'Month')) || ' ' || extract(day from v_pay)::int);
  v_desc  := format('Pay all resident transportation trips done %s. Payment date: %s. Before paying, check the CRM check register (Transportation category) so no trip is paid twice, then log each payment in the CRM.', v_range, trim(to_char(v_pay,'Day')) || ', ' || trim(to_char(v_pay,'Month')) || ' ' || extract(day from v_pay)::int);
  v_ac    := format('Every transportation trip done %s is paid on time and logged in the CRM (Transportation category).', v_range);

  if exists (select 1 from public.task t where t.source_entity_type = 'transportation_payment' and t.source_entity_id::text = v_key::text) then
    return query select 'skipped: already created'::text, v_title, v_pay;
    return;
  end if;

  select id into v_assignee from public.user_profile where lower(email) = v_assignee_email and coalesce(is_active,false) limit 1;
  select id into v_by       from public.user_profile where lower(email) = v_assigner_email limit 1;
  if v_assignee is null then
    raise exception 'generate_transportation_payment_tasks: assignee % not found or inactive', v_assignee_email;
  end if;

  begin
    insert into public.task (title, description, acceptance_criteria, due_date, priority, source, task_type, department,
                             assigned_to, assigned_by, status, source_entity_type, source_entity_id, last_activity_at)
    values (v_title, v_desc, v_ac, v_pay, 'high', 'auto', 'transportation_payment', 'accounting',
            v_assignee, v_by, 'pending', 'transportation_payment', v_key, now())
    returning id into v_task;

    insert into public.system_alert (alert_type, alert_domain, severity, assigned_to_user_id, title, description, action_url,
                                     context_key, source_entity_type, source_entity_id, triggered_at, triggered_by_action,
                                     task_id, promotable)
    values ('transportation_payment_due', 'task', 'warning', v_assignee::text, v_title, v_desc, '/tasks?task=' || v_task,
            'transportation_payment_' || v_kind || '_' || v_month, 'task', v_task::text, now(), 'transportation_payment_schedule',
            v_task, false);

    v_action := case when p_dry_run then 'would create' else 'created' end;
    if p_dry_run then raise exception using errcode = 'TPAY1', message = 'dry_run_rollback'; end if;
  exception when sqlstate 'TPAY1' then
    null;
  end;

  return query select v_action, v_title, v_pay;
end;
$function$;

-- Runs every day at 08:30 PT-ish (15:30 UTC); only acts on the 1st and 15th.
-- Before the 15:50 UTC send-alert-task-emails digest so the email goes out the same morning.
DO $$
BEGIN
  PERFORM cron.unschedule('transportation-payment-tasks-daily')
    WHERE EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'transportation-payment-tasks-daily');
  PERFORM cron.schedule('transportation-payment-tasks-daily', '30 15 * * *', 'select public.generate_transportation_payment_tasks(false);');
END $$;