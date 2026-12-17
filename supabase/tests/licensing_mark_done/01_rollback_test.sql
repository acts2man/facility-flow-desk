-- Live proof for 20261217020500_licensing_deadline_task_mark_done.sql.
-- RUN: the migration text FIRST, then this block, in ONE statement batch. Always ends in
-- RAISE EXCEPTION, so nothing persists.
do $do$
declare
  res text[] := '{}';
  v_ed uuid; v_cm uuid; v_hd uuid;
  v_today date := (now() at time zone 'America/Los_Angeles')::date;
  b public.licensing_item; c public.licensing_item; t public.task; v_old uuid; v_n int;
begin
  select up.id into v_ed from public.user_profile up join public.functional_assignment fa on lower(fa.user_email)=lower(up.email) where fa.assigned_role='executive_director' and up.is_active order by up.id limit 1;
  select up.id into v_cm from public.user_profile up join public.functional_assignment fa on lower(fa.user_email)=lower(up.email) where fa.assigned_role='compliance_manager' and up.is_active order by up.id limit 1;
  select up.id into v_hd from public.user_profile up join public.functional_assignment fa on lower(fa.user_email)=lower(up.email) where fa.assigned_role='home_director' and up.is_active order by up.id limit 1;

  perform set_config('request.jwt.claims', json_build_object('sub', v_cm, 'role', 'authenticated')::text, true);
  set local role authenticated;
  b := public.licensing_item_create(jsonb_build_object('kind','annual_visit','nickname','ZZDRY done','stage_reached_on',v_today::text));
  c := public.licensing_item_update(b.id, jsonb_build_object('responsible_user_id', v_hd, 'next_deadline_date', (v_today+10)::text, 'target_date', (v_today+20)::text));
  v_old := c.deadline_task_id;
  reset role;

  -- review task cannot be ticked done
  perform set_config('request.jwt.claims', json_build_object('sub', v_hd, 'role', 'authenticated')::text, true);
  set local role authenticated;
  begin perform public.licensing_task_mark_done(c.task_id); res := res || 'FAIL review task ticked';
  exception when others then res := res || format('review task refused: %s (expect 22023)', sqlstate); end;
  reset role;

  -- someone else (team lead, not assignee, not admin) refused
  perform set_config('request.jwt.claims', json_build_object('sub', v_cm, 'role', 'authenticated')::text, true);
  set local role authenticated;
  begin perform public.licensing_task_mark_done(v_old); res := res || 'FAIL non-assignee ticked';
  exception when others then res := res || format('non-assignee refused: %s (expect 42501)', sqlstate); end;
  -- direct status write still refused
  begin update public.task set status='approved' where id=v_old; get diagnostics v_n = row_count; res := res || format('direct update rows=%s (guard should raise)', v_n);
  exception when others then res := res || format('direct status change refused: %s (expect 42501)', sqlstate); end;
  reset role;

  -- assignee ticks it
  perform set_config('request.jwt.claims', json_build_object('sub', v_hd, 'role', 'authenticated')::text, true);
  set local role authenticated;
  t := public.licensing_task_mark_done(v_old);
  res := res || format('assignee mark done: status=%s closed=%s (expect approved / true)', t.status, t.closed_at is not null);
  begin perform public.licensing_task_mark_done(v_old); res := res || 'FAIL double tick';
  exception when others then res := res || format('second tick refused: %s (expect 22023)', sqlstate); end;
  -- unrelated update must NOT reopen / duplicate
  c := public.licensing_item_update(b.id, jsonb_build_object('responsible_person','ZZ'));
  select count(*) into v_n from public.task where source_entity_id=b.id and title like '% - deadline';
  res := res || format('after unrelated update: deadline tasks=%s task_id same=%s (expect 1 / true)', v_n, c.deadline_task_id = v_old);
  -- changed date -> a new open task
  c := public.licensing_item_update(b.id, jsonb_build_object('next_deadline_date', (v_today+12)::text));
  select count(*) into v_n from public.task where source_entity_id=b.id and title like '% - deadline';
  res := res || format('after date change: deadline tasks=%s new open=%s (expect 2 / pending)', v_n, (select status from public.task where id=c.deadline_task_id));
  reset role;

  -- executive may tick someone else's
  perform set_config('request.jwt.claims', json_build_object('sub', v_ed, 'role', 'authenticated')::text, true);
  set local role authenticated;
  t := public.licensing_task_mark_done(c.target_task_id);
  res := res || format('executive ticks target task: %s (expect approved)', t.status);
  reset role;

  raise exception E'ROLLBACK-PROOF\n%', array_to_string(res, E'\n');
end
$do$;
