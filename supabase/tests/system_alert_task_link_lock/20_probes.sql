-- part 3: probes. Same code runs BEFORE and AFTER the migration (stages differ only in what is installed).
-- resolve a fixture alert as a seat, then run the server's resolve_alert_tasks() and report the victim task status. Undone at once.
create function pg_temp.resolve_and_cancel(p_uid uuid, p_alert uuid, p_victim uuid) returns text language plpgsql as $$
declare v text; st text;
begin
  perform set_config('request.jwt.claims', json_build_object('sub', p_uid, 'role', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.sub', p_uid::text, true);
  begin
    set local role authenticated;
    update public.system_alert set resolved_at = now(), resolved_by = 'proof' where id = p_alert;
    if not found then raise exception 'nomatch' using errcode = 'P0098'; end if;
    reset role;
    begin
      perform public.resolve_alert_tasks();
      select status into st from public.task where id = p_victim;
      v := 'resolve ACCEPTED; task is ' || coalesce(st, '?');
    exception when others then v := 'resolve ACCEPTED; resolve_alert_tasks() ERRORED ' || sqlstate;
    end;
    raise exception 'undo' using errcode = 'P0099';
  exception when sqlstate 'P0099' then null; when sqlstate 'P0098' then reset role; v := 'no row matched'; when others then reset role; v := 'resolve REFUSED ' || sqlstate;
  end;
  reset role;
  perform set_config('request.jwt.claims', '', true); perform set_config('request.jwt.claim.sub', '', true);
  return v;
end $$;

create function pg_temp.run_stage(p_stage text) returns void language plpgsql as $$
declare s record; va text := pg_temp.f('V_A'); fp text := pg_temp.f('F_PLAIN'); f1 text := pg_temp.f('F1'); f2 text := pg_temp.f('F2'); f3 text := pg_temp.f('F3');
begin
  for s in select * from pg_temp.seats order by label loop
    perform pg_temp.rec(p_stage, 'A  insert alert with task_id + resolved_at (forged)', s.label, pg_temp.pr(s.uid,
      format('insert into public.system_alert (alert_type, alert_domain, severity, title, context_key, task_id, resolved_at, resolved_by, promotable) values (''proof_forged'',''task'',''info'',''proof'',%L,%L,now(),''proof'',false) returning ''ok''', 'proof:A:' || gen_random_uuid(), va)));
    perform pg_temp.rec(p_stage, 'B  update a plain alert: set task_id + resolved_at', s.label, pg_temp.pr(s.uid,
      format('update public.system_alert set task_id = %L, resolved_at = now() where id = %L returning ''ok''', va, fp)));
    perform pg_temp.rec(p_stage, 'C1 resolve promoted alert addressed to ADDR', s.label, pg_temp.pr(s.uid, format('update public.system_alert set resolved_at = now(), resolved_by = ''proof'' where id = %L returning ''ok''', f1)));
    perform pg_temp.rec(p_stage, 'C2 resolve promoted alert addressed to role accounting_manager', s.label, pg_temp.pr(s.uid, format('update public.system_alert set resolved_at = now(), resolved_by = ''proof'' where id = %L returning ''ok''', f2)));
    perform pg_temp.rec(p_stage, 'C3 resolve promoted alert addressed to nobody', s.label, pg_temp.pr(s.uid, format('update public.system_alert set resolved_at = now(), resolved_by = ''proof'' where id = %L returning ''ok''', f3)));
    perform pg_temp.rec(p_stage, 'D  re-address promoted alert to self (step 1 of a two-step attack)', s.label, pg_temp.pr(s.uid, format('update public.system_alert set assigned_to_user_id = %L where id = %L returning ''ok''', s.uid::text, f1)));
    perform pg_temp.rec(p_stage, 'H  detach promoted alert from its task (task_id = null)', s.label, pg_temp.pr(s.uid, format('update public.system_alert set task_id = null where id = %L returning ''ok''', f1)));
    perform pg_temp.rec(p_stage, 'E  create + resolve a plain alert (no task_id)', s.label, pg_temp.pr(s.uid,
      format('insert into public.system_alert (alert_type, alert_domain, severity, title, context_key, resolved_at, resolved_by, promotable) values (''proof_plain'',''task'',''info'',''proof'',%L,now(),''proof'',false) returning ''ok''', 'proof:E:' || gen_random_uuid())));
    perform pg_temp.rec(p_stage, 'F  resolve a plain alert (AlertCenter / banners / comment-viewed)', s.label, pg_temp.pr(s.uid, format('update public.system_alert set resolved_at = now(), resolved_by = ''proof'' where id = %L returning ''ok''', fp)));
    perform pg_temp.rec(p_stage, 'G  edit text of a promoted alert, no resolve', s.label, pg_temp.pr(s.uid, format('update public.system_alert set description = ''proof refresh'' where id = %L returning ''ok''', f1)));
    perform pg_temp.rec(p_stage, 'X  forged insert (A) then server resolve_alert_tasks(): victim task', s.label, pg_temp.forge_and_cancel(s.uid, va::uuid));
  end loop;
  perform pg_temp.rec(p_stage, 'A  insert alert with task_id + resolved_at (forged)', 'ANON', pg_temp.pr(null,
    format('insert into public.system_alert (alert_type, alert_domain, severity, title, context_key, task_id, resolved_at, promotable) values (''proof_forged'',''task'',''info'',''proof'',%L,%L,now(),false) returning ''ok''', 'proof:A:' || gen_random_uuid(), va), true));
  perform pg_temp.rec(p_stage, 'E  create + resolve a plain alert (no task_id)', 'ANON', pg_temp.pr(null,
    format('insert into public.system_alert (alert_type, alert_domain, severity, title, context_key, resolved_at, promotable) values (''proof_plain'',''task'',''info'',''proof'',%L,now(),false) returning ''ok''', 'proof:E:' || gen_random_uuid()), true));
  -- the legitimate flows, end to end with the server sweep
  perform pg_temp.rec(p_stage, 'L  legit: resolve then server sweep -> task', 'ADDR', pg_temp.resolve_and_cancel((select uid from pg_temp.seats where label = 'ADDR'), f1::uuid, pg_temp.f('V_F1')::uuid));
  perform pg_temp.rec(p_stage, 'L  legit: resolve then server sweep -> task', 'ACCT', pg_temp.resolve_and_cancel((select uid from pg_temp.seats where label = 'ACCT'), f2::uuid, pg_temp.f('V_F2')::uuid));
  perform pg_temp.rec(p_stage, 'L  legit: resolve then server sweep -> task', 'EX', pg_temp.resolve_and_cancel((select uid from pg_temp.seats where label = 'EX'), f3::uuid, pg_temp.f('V_F3')::uuid));
  perform pg_temp.rec(p_stage, 'L  stranger: resolve then server sweep -> task (C3 alert)', 'OV', pg_temp.resolve_and_cancel((select uid from pg_temp.seats where label = 'OV'), f3::uuid, pg_temp.f('V_F3')::uuid));
  perform pg_temp.rec(p_stage, 'L  stranger: resolve then server sweep -> task (C3 alert)', 'CG', pg_temp.resolve_and_cancel((select uid from pg_temp.seats where label = 'CG'), f3::uuid, pg_temp.f('V_F3')::uuid));
end $$;

-- which task TYPES a forged resolved alert cancels: one open task of each type that the overseer is not a party to
create function pg_temp.run_types(p_stage text) returns void language plpgsql as $$
declare ty record; v uuid; ov uuid := (select uid from pg_temp.seats where label = 'OV'); a uuid[] := array[(select uid from pg_temp.seats where label = 'OV')];
begin
  for ty in select distinct task_type from public.task where status not in ('approved','cancelled') order by 1 loop
    select t.id into v from public.task t where t.task_type is not distinct from ty.task_type and t.status not in ('approved','cancelled')
       and not coalesce(t.assigned_to = any (a), false) and not coalesce(t.assigned_by = any (a), false) and not coalesce(t.reviewer_id = any (a), false)
       and not coalesce(t.requested_approver_id = any (a), false) and not coalesce(t.escalated_to = any (a), false) order by t.id limit 1;
    perform pg_temp.rec(p_stage, 'T  ' || coalesce(ty.task_type, '(null)'), 'OV', case when v is null then 'no open task to test' else pg_temp.forge_and_cancel(ov, v) end);
  end loop;
end $$;
