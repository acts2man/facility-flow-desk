-- Recurring task: Esther checks every LLC's email inbox each business day, for 6 weeks.
-- Owner request 2026-12-16. Data only: one row in recurring_task_template, no function,
-- table, policy or grant touched. Tasks only; no money moves.
--
-- Starts 2026-12-17 (today's run of the daily job has already happened) and ends
-- 2027-01-27 (end_date is inclusive: generate_recurring_tasks skips a template once
-- end_date < today). Work days only; company holidays (Dec 25, Jan 1) are skipped by
-- the generator like every other template. An unfinished copy is replaced by the next
-- day's, with the usual "not completed" miss record.
--
-- Rollback: delete from public.recurring_task_template where title = 'Check every LLC email inbox'
-- (only while last_created_date is null), or set is_paused = true.
insert into public.recurring_task_template
  (title, instructions, recipient_kind, recipient_user_id, mode, cadence, due_work_days,
   priority, is_paused, start_date, end_date, created_by)
select 'Check every LLC email inbox',
       'Check the email inbox of every LLC and handle or route anything waiting.',
       'person', '4e2c7f9b-da59-41a4-80e8-711fcaf3c0de'::uuid, 'shared', 'work_day', 0,
       'normal', false, date '2026-12-17', date '2027-01-27',
       public.recurring_task_platform_owner()
 where not exists (select 1 from public.recurring_task_template where title = 'Check every LLC email inbox');
