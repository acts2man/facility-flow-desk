-- Recurring task: Sophia sorts the office mail every work day and sends it to the right people.
-- Owner request 2026-12-30. Data only: one row in recurring_task_template, no function,
-- table, policy or grant touched. Tasks only; no money moves.
--
-- Shared mode, no reviewer, normal priority, same as the other person-named office templates.
-- Work days only; company holidays are skipped by the generator. An unfinished copy is
-- replaced by the next day's, with the usual "not completed" miss record. No end date:
-- pause or edit it on Executive > Recurring Tasks.
--
-- Rollback: delete from public.recurring_task_template where title = 'Sort the mail and send it to the right people'
-- (only while last_created_date is null), or set is_paused = true.
insert into public.recurring_task_template
  (title, instructions, recipient_kind, recipient_user_id, mode, cadence, due_work_days,
   priority, is_paused, start_date, created_by)
select 'Sort the mail and send it to the right people',
       'Sort the mail and send each piece to the right person or department.',
       'person', '2d118e7e-a3c5-43d1-930e-699a13c570e0'::uuid, 'shared', 'work_day', 0,
       'normal', false, date '2026-12-31',
       public.recurring_task_platform_owner()
 where not exists (select 1 from public.recurring_task_template where title = 'Sort the mail and send it to the right people');
