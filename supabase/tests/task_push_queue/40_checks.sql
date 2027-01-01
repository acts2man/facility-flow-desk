-- Task phone notifications (migration task_push_queue). Run after the calendar push migration and its checks
-- (scripts/verify-calendar-push-sql.sh). The edge functions call these as the service role, so the calls below do too.
do $$
declare
  O1 uuid := '00000000-0000-0000-0000-0000000000a1'; O2 uuid := '00000000-0000-0000-0000-0000000000a2';
  P256 text := repeat('B', 87); AUTH text := repeat('a', 22);
  S text := 'You have 2 tasks due today. Open the CRM.'; TSK text := '/tasks?task=0f0e0d0c-1111-4222-8333-444455556666';
  e1 text; e2 text; n int; v jsonb; r record; fn text; who text; bad text; refused boolean;
begin
  select email into e1 from public.user_profile where id = O1;
  select email into e2 from public.user_profile where id = O2;
  delete from public.push_subscription;
  v := t.as_user(O1, format('select public.push_subscribe(%L, %L, %L, %L)', 'https://fcm.googleapis.com/task-1', P256, AUTH, 'phone'));
  perform t.ok('tasks: O1 has one phone on', jsonb_array_length(public.push_devices_of(O1)) = 1, v::text);

  -- who can touch it
  perform t.ok('task queue: row security on', (select relrowsecurity from pg_class where oid = 'public.task_push_queue'::regclass));
  foreach who in array array['anon', 'authenticated'] loop
    perform t.ok('task queue: no privilege for ' || who, not has_table_privilege(who, 'public.task_push_queue', 'select,insert,update,delete,truncate,references,trigger'));
    foreach fn in array array['public.task_push_enqueue(text,text,text)', 'public.task_push_take(integer)', 'public.task_push_record(uuid,integer,integer)'] loop
      perform t.ok(who || ' cannot run ' || fn, not has_function_privilege(who, fn, 'execute'));
      perform t.ok('service role can run ' || fn, has_function_privilege('service_role', fn, 'execute'));
    end loop;
  end loop;
  foreach who in array array['anon', 'authenticated'] loop
    refused := false;
    begin execute format('set local role %I', who); perform 1 from public.task_push_queue; exception when insufficient_privilege then refused := true; end;
    execute 'reset role';
    perform t.ok('a real ' || who || ' read is refused', refused);
  end loop;
  perform t.ok('task functions end their search_path with pg_temp',
    (select count(*) from pg_proc p where p.pronamespace = 'public'::regnamespace and p.prosecdef and p.proname like 'task\_push\_%'
       and exists (select 1 from unnest(p.proconfig) c where c = 'search_path=public, pg_temp')) = 3);

  -- queueing
  perform t.ok('a person with a phone is queued (any letter case)', public.task_push_enqueue(upper(e1), S, TSK) = 1);
  n := public.task_push_enqueue(e1, S, '/tasks?task=1f0e0d0c-1111-4222-8333-444455556666');
  perform t.ok('the same sentence still waiting is not queued twice', n = 0 and (select count(*) = 1 from public.task_push_queue), n::text);
  perform t.ok('... and then opens the Tasks page', (select min(url) = '/tasks' from public.task_push_queue));
  perform t.ok('a person with no phone is not queued', public.task_push_enqueue(e2, S, '/tasks') = 0);
  perform t.ok('an unknown address is not queued', public.task_push_enqueue('nobody@example.test', S, '/tasks') = 0);
  foreach bad in array array['Overdue: call A.B.', S || ' A.B.', 'Call (916) 555-0100. Open the CRM.'] loop
    refused := false;
    begin perform public.task_push_enqueue(e1, bad, '/tasks'); exception when check_violation then refused := true; end;
    perform t.ok('the database refuses a text that is not a general sentence: ' || bad, refused);
  end loop;
  refused := false;
  begin perform public.task_push_enqueue(e1, 'You have 1 new task. Open the CRM.', 'https://evil.example'); exception when check_violation then refused := true; end;
  perform t.ok('the database refuses a link outside Tasks', refused);

  -- sending
  select * into r from public.task_push_take(50);
  perform t.ok('take hands out the row with the phone', r.user_id = O1 and r.body = S and r.url = '/tasks' and jsonb_array_length(r.devices) = 1);
  select count(*) into n from public.task_push_take(50);
  perform t.ok('a row is handed out once', n = 0, n::text);
  perform public.task_push_record(r.id, 1, 1);
  perform t.ok('the result is kept', (select devices = 1 and delivered = 1 from public.task_push_queue where id = r.id));
  perform t.ok('once sent, the same sentence can be queued again', public.task_push_enqueue(e1, S, '/tasks') = 1);
  update public.task_push_queue set created_at = now() - interval '7 hours' where claimed_at is null;
  select count(*) into n from public.task_push_take(50);
  perform t.ok('a row older than 6 hours is never sent', n = 0, n::text);
  update public.task_push_queue set created_at = now() - interval '31 days' where claimed_at is null;
  perform public.task_push_take(50);
  perform t.ok('rows are removed after 30 days', (select count(*) from public.task_push_queue) = 1);

  -- someone turned off between queueing and sending
  perform public.task_push_enqueue(e1, S, '/tasks');
  update public.user_profile set is_active = false where id = O1;
  select coalesce(sum(jsonb_array_length(q.devices)), 0) into n from public.task_push_take(50) q;
  perform t.ok('a login turned off while waiting gets nothing', n = 0, n::text);
  perform t.ok('an inactive login is not queued', public.task_push_enqueue(e1, S, '/tasks') = 0);
  update public.user_profile set is_active = true where id = O1;
end $$;
