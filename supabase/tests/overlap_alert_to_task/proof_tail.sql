-- Rolled-back live proof for 20261215184500_overlap_alert_to_task.sql.
-- Run as ONE batch: the migration text first, then this block. It always ends in RAISE EXCEPTION, so nothing persists.
do $$
declare
  v_alert uuid; v_task uuid; v_ttype text; v_assignee uuid; v_role_ok boolean; v_ac text; v_due date;
  v_md5_other text; v_tasks_before int; v_tasks_after int; v_rows int; r record;
begin
  -- 1. The default list now includes the overlap type, and the old six are still there.
  if pg_get_function_arguments('public.promote_alerts_to_tasks(boolean,text[])'::regprocedure) not like '%invoice_period_overlap%'
     or pg_get_function_arguments('public.promote_alerts_to_tasks(boolean,text[])'::regprocedure) not like '%cpr_renewal_expired%'
     or pg_get_function_arguments('public.promote_alerts_to_tasks(boolean,text[])'::regprocedure) not like '%lost_timesheet_submission%' then
    raise exception 'FAIL 1 default list';
  end if;

  -- 2. Raise a real overlap alert (profile d4dfa2a4, a period inside an existing invoice) and promote it.
  v_alert := public.invoice_overlap_alert_raise('d4dfa2a4-46a3-4ac7-801c-3aaf27c1d365', '3db27ba4-ba21-44be-b26f-c98d40fd9898',
              null, 'LLC-0004', '2026-11-01', '2026-11-10', 1920, 'proof', 'CalAIM ASC');
  if v_alert is null then raise exception 'FAIL 2 no alert raised'; end if;

  select count(*) into v_tasks_before from public.task;
  for r in select * from public.promote_alerts_to_tasks(false) loop
    if r.alert_id = v_alert then v_task := r.task_id; end if;
  end loop;
  select count(*) into v_tasks_after from public.task;
  if v_task is null then raise exception 'FAIL 3 alert not promoted'; end if;

  select t.task_type, t.assigned_to, t.acceptance_criteria, t.due_date into v_ttype, v_assignee, v_ac, v_due from public.task t where t.id = v_task;
  select exists (select 1 from public.functional_assignment fa join public.user_profile up on lower(up.email)=lower(fa.user_email)
                  where up.id = v_assignee and fa.assigned_role in ('accounting_manager','executive_director')) into v_role_ok;
  if v_ttype <> 'invoice_period_overlap' or not v_role_ok or v_ac not like 'Decided which invoice stands%'
     or v_due <> (now() at time zone 'America/Los_Angeles')::date then
    raise exception 'FAIL 4 task shape % % %', v_ttype, v_role_ok, v_due;
  end if;
  if (select task_id from public.system_alert where id = v_alert) is distinct from v_task then raise exception 'FAIL 5 alert not linked'; end if;

  -- 3. A second run makes no second task for the same alert.
  select count(*) into v_rows from public.promote_alerts_to_tasks(false) p where p.alert_id = v_alert;
  if v_rows <> 0 then raise exception 'FAIL 6 promoted twice'; end if;

  raise exception 'PROOF PASS: alert % -> task % (type %, accounting/exec assignee %, due %); tasks before % after % (other promoted types included)',
    v_alert, v_task, v_ttype, v_role_ok, v_due, v_tasks_before, v_tasks_after;
end $$;
