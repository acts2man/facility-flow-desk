-- part 2: pre-flight, seats (real active logins, labelled by ROLE only), victim tasks and fixture alerts. Owner role; nothing here persists.
do $pf$
declare v_max text; a uuid[]; vs uuid[]; n int; r record; u uuid; em text; f1 uuid; f2 uuid; f3 uuid; fp uuid;
begin
  if current_user in ('authenticated', 'anon') then raise exception 'SYSTEM-ALERT PROOF STOP: the session is %, not the owner role', current_user; end if;
  select max(version) into v_max from supabase_migrations.schema_migrations;
  perform pg_temp.say('ledger max ' || v_max || '; migration stamp 20261215065100; session user ' || current_user);
  if v_max >= '20261215065100' then raise exception 'SYSTEM-ALERT PROOF STOP: ledger max % is not older than the migration stamp', v_max; end if;
  if to_regprocedure('public.system_alert_task_link_guard()') is not null then raise exception 'SYSTEM-ALERT PROOF STOP: the guard already exists on live'; end if;
  perform pg_temp.say('the guard does not exist on live yet (this run is the BEFORE state)');

  for r in select * from (values ('OV','home_overseer',0), ('TL','compliance_manager',0), ('ADDR','compliance_manager',1), ('HD','home_director',0),
                                 ('EX','executive_director',0), ('ACCT','accounting_manager',0), ('CG','placement_agent',0)) t(lbl, rl, off) loop
    select up.id, up.email into u, em from public.user_profile up
      join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
     where coalesce(up.is_active, false) and public.normalize_role(fa.assigned_role) = r.rl
       and not (r.lbl = 'OV' and left(up.id::text, 8) = '9951dc70')          -- skip the overseer test login
     order by up.created_at, up.id offset r.off limit 1;
    if u is null then raise exception 'SYSTEM-ALERT PROOF STOP: no active login for seat % (%)', r.lbl, r.rl; end if;
    insert into pg_temp.seats values (r.lbl, u, case when r.lbl = 'CG' then 'caregiver (a placement agent relabelled for this transaction only; no ACTIVE caregiver login exists on live)' else r.rl end);
    if r.lbl = 'CG' then update public.functional_assignment set assigned_role = 'caregiver' where lower(user_email) = lower(em); end if;
  end loop;
  perform pg_temp.say('seats: ' || (select string_agg(label || '=' || left(uid::text, 8) || ' (' || role || ')', '; ' order by label) from pg_temp.seats));
  select count(distinct uid) into n from pg_temp.seats; if n <> 7 then raise exception 'SYSTEM-ALERT PROOF STOP: the 7 seats are not 7 different logins (%)', n; end if;

  -- four open ordinary tasks that none of the non-leadership seats is a party to (HD and EX see every task by rule)
  select array_agg(uid) into a from pg_temp.seats where label in ('OV','CG','TL','ADDR','ACCT');
  select array_agg(id order by id) into vs from (
    select t.id from public.task t where t.task_type = 'task' and t.status not in ('approved','cancelled')
       and not coalesce(t.assigned_to = any (a), false) and not coalesce(t.assigned_by = any (a), false) and not coalesce(t.reviewer_id = any (a), false)
       and not coalesce(t.requested_approver_id = any (a), false) and not coalesce(t.escalated_to = any (a), false) order by t.id limit 4) x;
  if coalesce(array_length(vs, 1), 0) < 4 then raise exception 'SYSTEM-ALERT PROOF STOP: need 4 open ordinary tasks that no seat is a party to'; end if;
  insert into pg_temp.fx values ('V_A', vs[1]::text), ('V_F1', vs[2]::text), ('V_F2', vs[3]::text), ('V_F3', vs[4]::text);

  -- fixtures made by the owner (a promoted alert is an alert the server linked to a task)
  fp := gen_random_uuid(); f1 := gen_random_uuid(); f2 := gen_random_uuid(); f3 := gen_random_uuid();
  insert into public.system_alert (id, alert_type, alert_domain, severity, title, context_key, promotable) values (fp, 'proof_plain', 'task', 'info', 'proof plain', 'proof:plain', false);
  insert into public.system_alert (id, alert_type, alert_domain, severity, title, context_key, task_id, assigned_to_user_id, promotable)
    values (f1, 'proof_promoted', 'compliance', 'info', 'proof promoted, addressed to ADDR', 'proof:f1', vs[2], (select uid::text from pg_temp.seats where label = 'ADDR'), false);
  insert into public.system_alert (id, alert_type, alert_domain, severity, title, context_key, task_id, assigned_role, promotable)
    values (f2, 'proof_promoted', 'compliance', 'info', 'proof promoted, addressed to a role', 'proof:f2', vs[3], 'accounting_manager', false);
  insert into public.system_alert (id, alert_type, alert_domain, severity, title, context_key, task_id, promotable)
    values (f3, 'proof_promoted', 'compliance', 'info', 'proof promoted, addressed to nobody', 'proof:f3', vs[4], false);
  insert into pg_temp.fx values ('F_PLAIN', fp::text), ('F1', f1::text), ('F2', f2::text), ('F3', f3::text);
  perform pg_temp.say('fixtures: 4 open ordinary victim tasks, 1 plain alert, 3 promoted alerts (to ADDR, to role accounting_manager, to nobody)');
  -- the nightly sweep as it is today, before any forged row: does it already run clean?
  begin perform public.resolve_alert_tasks(); perform pg_temp.say('baseline resolve_alert_tasks() ran clean');
  exception when others then perform pg_temp.say('baseline resolve_alert_tasks() ERRORED ' || sqlstate || ' ' || left(sqlerrm, 160)); end;
end $pf$;
