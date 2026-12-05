# Past-due time-report tasks for Administrator Overseers

> Migration `20261204017000_past_due_timesheet_tasks.sql` (draft, not live until merged). Rollback `supabase/rollbacks/20261204017000_rollback_past_due_timesheet_tasks.sql`.
> Proofs: `bash scripts/verify-past-due-timesheet-tasks-sql.sh` (throwaway Postgres, 54 checks), `src/lib/__tests__/pastDueTimesheetTasks.test.js`,
> `src/lib/__tests__/pastDueScreenRule.test.js` (the screen's rule vs the database's), and the live rolled-back batch
> `supabase/tests/past_due_timesheet_tasks/04_live_rollback_test.sql` (build it with `assemble_live_proof.sh`; **not run until the owner says "watching"**).

## What it does, in plain words

Every weekday at 7:00 AM Pacific each overseer who has someone past due at her homes gets **one task** listing them (caregiver name, home,
shift date, shift end). Nobody past due: no task, and her earlier open task of this type is closed. It replaces the office taking a screenshot of the
**Past due** tab on `/timesheets` and sending it on Teams.

## What it reuses (nothing is copied)

| Need | Reused |
|---|---|
| "Past due" | `public.pay_period_outstanding_shifts(period, at)` (the database's one definition) |
| "Her homes" | `public.overseer__my_homes()` (reads `auth.uid()`; cron has none, so the generator borrows each overseer's id as the signed-in claim for her turn and puts the old claim back) |
| "Created by" | `public.recurring_task_platform_owner()` (by role, no name stored) |
| Shape | `generate_birthday_report_tasks`: SECURITY DEFINER, dry run by default, md5 key, partial unique index |

## Rules

- **Who:** active logins holding a `home_overseer` functional_assignment row, except `user_profile.exclude_from_task_assignment = true`. No person is named anywhere.
- **Periods:** the period that covers today plus any earlier period still `open`.
- **One per overseer per day:** `source_entity_id = md5('past_due_timesheets:' || overseer_id || ':' || Pacific date)::uuid`, partial unique index on `(source_entity_id, assigned_to)`. A second run is a no-op (`skipped: already created`).
- **A new day replaces the old one:** an earlier open task of this type is closed as replaced, so yesterday's list never stacks under today's.
- **Privacy:** names appear only in `task.description`. The title ("Past-due time reports at your homes (N)"), the acceptance text and the `task_event` text are generic. **No `system_alert` is written** (every signed-in login can read that table, and the 15:50 UTC digest emails any alert with a `task_id`). No hours, pay, phone or email address.
- **Due the next work day (owner decision 2026-12-05):** Monday-Thursday the next day, **Friday's task is due Monday**. One small function holds it: `public.past_due_task_due_date(date)` (not callable by anyone signed in). **Weekday holidays are not skipped** (the job only runs Monday-Friday).
- **Each morning's task replaces yesterday's (owner decision 2026-12-05):** yesterday's open task closes as "replaced" (status cancelled, a `superseded` event), and if nobody is past due no task is made and her open one is closed.
- **The rule is the database's** (`pay_period_outstanding_shifts`); it is not changed to match the screen's differences.

## The 15:00 UTC reminder sweep (answer: yes, it WOULD email)

`supabase/functions/task-reminder-sweep` reads every open task with **no task-type filter** and emails the assignee "Due today: <title>" on the due date and "Overdue"
every second day after. A new task type would be emailed (a test runs the real sweep code against a fake database and shows it). The repo copy now skips
`past_due_timesheets`. **The function is deployed by hand, not by a merge.**

**Live drift found 2026-12-04 (VERIFIED, live function version 53):** the deployed sweep already carries the recurring-task rules (work days only, cadence list,
`recurring_task_occurrence` lookup) that `main`'s copy did not have. Deploying `main`'s old copy would have silently removed them. This PR therefore makes the repo copy
**the live source plus the one skip**, so it is safe to deploy:

1. Read the live function again right before deploying (`get_edge_function`) and diff it against `supabase/functions/task-reminder-sweep/index.ts`. The only difference must be the
   `SKIP_SWEEP_TASK_TYPES` set, its comment block and the one check at the top of the loop.
2. Deploy it with JWT verification OFF (it authenticates on `CRON_TOKEN`).
3. Only then turn the cron on.

## Turning it on (owner's OK only; the cron is registered INACTIVE)

```sql
select cron.alter_job((select jobid from cron.job where jobname = 'past-due-timesheet-tasks-daily'), active := true);
```

The job fires at 14:00 and 15:00 UTC on weekdays and the command runs the generator only in the hour that is 7 AM Pacific (daylight saving handled in the command).
Dry run any time: `select * from public.generate_past_due_timesheet_tasks();`

## Keeping the test login out

Set the flag on the login's `user_profile` row. Only an account administrator can (trigger `guard_user_profile_account_fields`).
Form: `update public.user_profile set exclude_from_task_assignment = true where lower(email) = lower('<the login email>');`

## Known differences from the screen's Past due tab (the database rule is the reference)

Found by running the screen's real `isChaseable` over the same rows (`pastDueScreenRule.test.js`):

- **Database only:** a status spelled "canceled"; a time report linked to the shift by id but for another caregiver or day.
- **Screen only:** a time report for the same caregiver and day at **another home** (the database counts the shift as covered); a shift with no caregiver (the screen lists "(unassigned)", the database skips it).
- Period selection (locked periods) and `<` vs `<=` at the shift-end boundary also differ; the live comparison reports every difference on real data.

## Live proof, 2026-12-04 (rolled back; nothing persisted) - covers the FIRST version of the migration

> The due date changed afterwards (owner decision 2026-12-05: next work day, `past_due_task_due_date()`). The batch for the **current** migration is a different batch with sha256
> `a2b361d447fb551caa42e842646d4bd44bb75721c2148a37dc4f672aaeea458b` (`assemble_live_proof.sh`); it has been rehearsed on the throwaway cluster but **not yet run on live**. The record below is for the earlier version.


Batch sha256 `7aedbd6f613b80e709db401e9f32c5b6690a7c37616bfb5acd1b824f35281873` (`assemble_live_proof.sh`). **42 pass, 0 fail.** Ledger max read `20261203182100` (stamp is later).
Per overseer the dry run equalled the direct `pay_period_outstanding_shifts` rows at her homes: 2 / 1 / 1 / 0, plus 1 for the test login (flag not set yet; it shares a home with the first overseer).
A real run created 4 tasks (one per overseer with someone past due), no `system_alert`, thread or message; a second run created none; 11 neighbouring tables unchanged (count + row hash); the cron job registered inactive.
A read-only export of the shifts the screen rule and the database rule could disagree on (4 ended shifts with no same-home timecard, no covering timecards) gave **no difference** for any of the 5 logins.
After the batch: generator, index, cron job, tasks of the type, and stray events all absent (read-only leftover query).
