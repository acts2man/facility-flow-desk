-- Recurring Tasks: switch the office templates and the daily job ON.
--
-- Owner decision (Troy, 2026-12-16): "I want all those things to be going live."
-- Nothing else changes: no function, table, policy or grant is touched.
--
-- What it does
--   1. Unpauses the 16 seed templates listed below (by id, so a template added
--      later stays as its creator left it). Schedules, recipients, due rules and
--      start dates are unchanged; they were checked against the owner's rules on
--      2026-12-16 (docs/RECURRING_TASKS.md, "Turned on 2026-12-16").
--   2. Turns the existing cron job 'recurring-tasks-daily' (14:07 UTC Mon-Fri)
--      active through cron.alter_job.
--
-- Why nothing back-dated is created: generate_recurring_tasks() only ever looks
-- at TODAY (Pacific). It has no catch-up loop, so a template whose date passed
-- while it was paused (e.g. this week's payout prep) simply waits for its next
-- date. Verified by a rolled-back run of every work day 2026-12-16 .. 2027-01-22.
--
-- Tasks only: these rows create task, task_event and system_alert rows. No money
-- moves and no billing object is read or written.
--
-- Rollback (if ever needed): set is_paused = true on the same ids, and
--   select cron.alter_job((select jobid from cron.job where jobname = 'recurring-tasks-daily'), active := false);

update public.recurring_task_template
   set is_paused = false
 where is_paused
   and id in (
     '0fef8dd1-703a-444e-accb-7c3a94d21518', -- Check the payment box (accounting_manager role)
     'db066fd2-efa7-4c1d-972d-d49fbc0ae16a', -- Check the placement bank account (14th)
     '9e9899a2-502a-4c44-a4da-904aeb959210', -- Daily office cleaning
     '0da85f1c-5f44-42d9-8b08-b5f02446533c', -- Empty all trash cans and take the trash to the dumpster
     '04048910-37a8-459c-ad1e-d8cf030750d7', -- Monthly deep clean
     '11d02079-8745-455f-a314-896c115b6261', -- Order office and kitchen replenishments (Tuesdays)
     'f38cef0b-f56f-4c97-9061-56bbeff3b4bf', -- Pay out placement agents (1st)
     '9bc3f61b-c905-4ae6-9215-d4690aa8704e', -- Placement fees from the LLCs (Tuesdays)
     'feae891d-20f4-4e73-93fd-8e2d3bd7d57e', -- Run and send time reports to the homes
     '3ba6a357-1363-4255-9165-0948bf6b7759', -- Send SBAs to the homes (RSC role)
     '232f17b8-f9b1-4c1f-8f99-5e67928cfc31', -- Shred everything in the shred basket (Fridays)
     '9ecc092e-84f2-413c-943c-302a05f9e65a', -- Update holds and returns from home messages
     'ab63b57b-2055-4f20-8ca6-d34665e30df2', -- Weekly insurance check (RSC role, Mondays)
     '6a1139fd-c103-4375-bf12-5366598fb1a8', -- Admin payout prep (20th)
     '8cee5b89-b3d5-4cb2-bc8c-9cfea26ecb8e', -- Admin payout prep (5th)
     '6f9061f3-1302-49e3-b956-db090cf720f3'  -- Caregiver payout prep (every other Friday)
   );

select cron.alter_job(j.jobid, active := true)
  from cron.job j
 where j.jobname = 'recurring-tasks-daily';
