-- (i) Run AFTER the new migration has been applied a second time on top of
-- itself (and of the old trigger): exactly one trigger, its definition covers
-- 'cancelled', and the replaced function still behaves.
do $$
declare v_def text; v_n int;
begin
  select count(*), max(pg_get_triggerdef(oid)) into v_n, v_def
    from pg_trigger where tgrelid = 'public.task'::regclass and tgname = 'trg_task_close_cash_envelope_siblings';
  if v_n <> 1 then raise exception '(i) FAILED: % triggers', v_n; end if;
  if v_def not like '%''cancelled''%' or v_def not like '%''approved''%' then raise exception '(i) FAILED: def = %', v_def; end if;
  if (select count(*) from pg_trigger where tgrelid = 'public.task'::regclass and not tgisinternal and tgfoid = 'public.task_close_cash_envelope_siblings'::regproc) <> 1 then
    raise exception '(i) FAILED: function attached more than once';
  end if;
  if not (select prosecdef from pg_proc where oid = 'public.task_close_cash_envelope_siblings'::regproc) then raise exception '(i) FAILED: not security definer'; end if;
  raise notice '(i) OK: one trigger after re-run, definition: %', v_def;
end $$;

insert into public.task (title, acceptance_criteria, task_type, source_entity_type, source_entity_id, assigned_to, assigned_by, reviewer_id, source, due_date)
select 'Pick up cash from envelope', 'x', 'cash_envelope_pickup', 'accounting_payment', 'eeeeeeee-0000-0000-0000-0000000000a9', a,
       'aaaaaaaa-0000-0000-0000-00000000000c', a, 'auto', current_date + 1
  from unnest(array['aaaaaaaa-0000-0000-0000-00000000000a','aaaaaaaa-0000-0000-0000-00000000000b']::uuid[]) a;
update public.task set status = 'cancelled'
 where source_entity_id = 'eeeeeeee-0000-0000-0000-0000000000a9' and assigned_to = 'aaaaaaaa-0000-0000-0000-00000000000b';
do $$ begin
  if (select status from public.task where source_entity_id = 'eeeeeeee-0000-0000-0000-0000000000a9' and assigned_to = 'aaaaaaaa-0000-0000-0000-00000000000a') <> 'cancelled' then
    raise exception '(i) FAILED: cancel sibling not working after re-run';
  end if;
  if (select count(*) from public.task_event e join public.task t on t.id = e.task_id where t.source_entity_id = 'eeeeeeee-0000-0000-0000-0000000000a9') <> 1 then
    raise exception '(i) FAILED: re-run produced duplicate firing';
  end if;
  raise notice '(i) OK: after re-run a cancel closes the sibling once (1 event, no double firing)';
end $$;

\echo '== final pickup task rows (03/04 keys) =='
select source_entity_id, (select first_name from public.user_profile where id = assigned_to) as assignee, status, review_note
  from public.task where task_type = 'cash_envelope_pickup' and source_entity_id::text like 'eeeeeeee-0000-0000-0000-0000000000%'
   and source_entity_id::text not in ('eeeeeeee-0000-0000-0000-000000000001','eeeeeeee-0000-0000-0000-000000000002','eeeeeeee-0000-0000-0000-000000000003','eeeeeeee-0000-0000-0000-000000000004')
 order by source_entity_id, assignee;
