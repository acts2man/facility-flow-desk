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
- **Due date is today.** A Friday task therefore shows overdue over the weekend; holidays are not skipped. (Owner decision pending.)

## The 15:00 UTC reminder sweep (answer: yes, it WOULD email)

`supabase/functions/task-reminder-sweep` reads every open task with **no task-type filter** and emails the assignee "Due today: <title>" on the due date and "Overdue"
every second day after. A new task type would be emailed (a test runs the real sweep code against a fake database and shows it). The repo copy now skips
`past_due_timesheets`. **The function is deployed by hand, not by a merge**, and the live copy may differ from the repo copy, so:

1. Read the live function (`get_edge_function`) and diff it against `main`. Do not overwrite live changes this repo does not have.
2. Deploy the sweep with the one skip.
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
