-- Rolled-back proof for 20261216163000_extension_walkthrough_mar_tasks.sql. Run the migration text FIRST in the same call, then this
-- block: it ends in RAISE EXCEPTION, so nothing persists. Seat ids: the test overseer login, and a Team Lead as approver.
do $t$
declare
  ov uuid := '9951dc70-566d-4dca-af54-24f110540de3'; tl uuid := '00e331ef-95d2-4d7a-bed9-96900b569ccf';
  out text := ''; r jsonb; tid uuid; ty text; d0 date; v_due date; v_orig date; rid uuid; fac uuid;
begin
  select id into fac from public.facility where facility_type = 'main' limit 1;
  foreach ty in array array['walkthrough_item','mar_check_item','recurring_task'] loop
    d0 := (now() at time zone 'America/Los_Angeles')::date + 1;
    insert into public.task (title, assigned_to, assigned_by, due_date, status, task_type, facility_id, source)
      values ('TEST '||ty, ov, ov, d0, 'pending', ty, fac, 'auto') returning id into tid;
    perform set_config('request.jwt.claims', json_build_object('sub', ov, 'role', 'authenticated')::text, true);
    set local role authenticated;
    begin
      r := public.task_extension_submit(tid, d0 + 3, 'Need three more days for the repair vendor visit.');
      reset role;
      select due_date, original_due_date into v_due, v_orig from public.task where id = tid;
      out := out || format(E'\n%s #1 first ask: kind=%s applied=%s due %s -> %s original=%s', ty, r->>'kind', r->>'applied', d0, v_due, v_orig);
    exception when others then reset role; out := out || format(E'\n%s #1 REFUSED: %s', ty, sqlerrm); end;
    if ty = 'recurring_task' then continue; end if;
    perform set_config('request.jwt.claims', json_build_object('sub', ov, 'role', 'authenticated')::text, true);
    set local role authenticated;
    begin
      r := public.task_extension_submit(tid, d0 + 5, 'Still not finished, need two more days please.');
      reset role;
      select due_date into v_due from public.task where id = tid;
      select id into rid from public.task_extension_request where task_id = tid and status = 'pending';
      out := out || format(E'\n%s #2 second ask: kind=%s status=%s due still %s (was %s)', ty, r->>'kind', r->>'status', v_due, d0 + 3);
    exception when others then reset role; out := out || format(E'\n%s #2 REFUSED: %s', ty, sqlerrm); end;
    -- direct edit still refused
    perform set_config('request.jwt.claims', json_build_object('sub', ov, 'role', 'authenticated')::text, true);
    set local role authenticated;
    begin
      update public.task set due_date = d0 + 30 where id = tid;
      reset role; out := out || format(E'\n%s direct edit: NOT refused (BAD)', ty);
    exception when others then reset role; out := out || format(E'\n%s direct edit refused: %s', ty, sqlerrm); end;
    -- approver decides
    perform set_config('request.jwt.claims', json_build_object('sub', tl, 'role', 'authenticated')::text, true);
    set local role authenticated;
    begin
      r := public.task_extension_decide(rid, 'approved', 'ok');
      reset role;
      select due_date, original_due_date into v_due, v_orig from public.task where id = tid;
      out := out || format(E'\n%s approved: status=%s due now %s original=%s', ty, r->>'status', v_due, v_orig);
    exception when others then reset role; out := out || format(E'\n%s decide REFUSED: %s', ty, sqlerrm); end;
  end loop;
  raise exception E'PROOF RESULT:%', out;
end $t$;
