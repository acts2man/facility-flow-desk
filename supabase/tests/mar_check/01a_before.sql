-- MAR check proof, part A. Runs BEFORE the migration text, in the same batch. It records what the Slice 1 task guard looks like
-- now, so part B can show it is identical after the migration. Read-only.
create temp table mc_before (k text primary key, v text);
insert into mc_before
select 'guard_fn', md5(pg_get_functiondef('public.task_walkthrough_item_guard()'::regprocedure));
insert into mc_before
select 'guard_trigger', string_agg(pg_get_triggerdef(t.oid), ' | ' order by t.tgname)
  from pg_trigger t where t.tgrelid = 'public.task'::regclass and t.tgname = 'trg_task_walkthrough_item_guard' and not t.tgisinternal;
insert into mc_before
select 'task_triggers', string_agg(t.tgname, ',' order by t.tgname)
  from pg_trigger t where t.tgrelid = 'public.task'::regclass and not t.tgisinternal;
