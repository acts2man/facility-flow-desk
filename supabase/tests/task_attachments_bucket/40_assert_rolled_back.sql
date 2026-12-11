\set ON_ERROR_STOP 1
do $r$
declare r text;
begin
  perform public.chk('rolled_back', 'both new policies are gone',
    not exists (select 1 from pg_policy where polname in ('task_attachments_insert', 'task_attachments_select')));
  perform public.chk('rolled_back', 'the five helper functions are gone',
    not exists (select 1 from pg_proc where pronamespace = 'public'::regnamespace and proname like 'task\_attachment\_%'));
  perform public.chk('rolled_back', 'lock functions no longer name task-attachments',
    not public.overseer_can_add_object('task-attachments', 'x/y') and public.overseer_can_read_object('task-attachments', 'x/y'));  -- read falls to `else true`, as live
  perform public.as_seat('00000000-0000-0000-0000-000000000021', 'authenticated');
  r := public.probe('insert into storage.objects(bucket_id,name) values (''task-attachments'', ''a0000000-0000-0000-0000-000000000001/x.png'') returning id');
  perform public.chk('rolled_back', 'nobody can insert into the (now policy-less) task-attachments bucket', r = 'err:42501', r);
  reset role;
end $r$;
