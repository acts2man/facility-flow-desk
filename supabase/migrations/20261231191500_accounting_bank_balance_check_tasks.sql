-- Two recurring tasks for accounting (owner request 2026-12-30). Data only:
-- two rows in recurring_task_template, no schema change. Generator, cron
-- (recurring-tasks-daily) and guard are unchanged.
--   1. Every other Tuesday: check each care-home LLC bank balance, move what is
--      over its limit to SSC Main, large checks to the owners to deposit.
--   2. Every Monday: check the Sac Senior Placement account can cover staff pay.
-- Recipient = role accounting_manager, backups included, shared (first to finish
-- clears it for all), no reviewer, normal priority, first copy Jan 2027.
-- The per-LLC limits and the staff pay amounts are NOT in this file (the repo is
-- public). Both templates ship PAUSED; an executive types the limits / amounts into
-- the instructions on the Recurring Tasks screen, then unpauses them.
insert into public.recurring_task_template
  (title, instructions, recipient_kind, recipient_role, include_backups, mode, cadence, weekday,
   anchor_date, non_work_day_rule, create_work_days_before, due_work_days, due_rule,
   priority, is_paused, start_date, created_by)
select v.title, v.instructions, 'role', 'accounting_manager', true, 'shared', v.cadence, v.weekday,
       v.anchor, 'next', 0, v.due_days, 'work_days', 'normal', true, date '2027-01-04',
       public.recurring_task_platform_owner()
  from (values
    ('Check LLC bank balances and move extra funds to SSC Main',
     E'Check each LLC bank balance. If the balance is over that LLC\'s limit, write a check to move the difference to the SSC Main account. Give any large check to Mark or Javier to deposit.\n\nLimits (move anything over): TO BE ENTERED BY AN EXECUTIVE.\n\nWrite down each balance you checked and each check you wrote.',
     'every_other_week', 2, date '2027-01-05', 2),
    ('Check Sac Senior Placement bank account can cover staff pay',
     E'Check the Sac Senior Placement bank account and make sure enough money is in it to pay staff, plus placement commissions owed.\n\nMonthly pay amounts: TO BE ENTERED BY AN EXECUTIVE.\n\nIf the balance is short, move funds in before the next pay date.',
     'weekly', 1, null::date, 1)
  ) as v(title, instructions, cadence, weekday, anchor, due_days)
 where not exists (select 1 from public.recurring_task_template x where x.title = v.title);
