# Recurring tasks: reminder sweep change

**Depends on the recurring-tasks migration PR (#1049).** The new code reads `public.holidays`, `public.recurring_task_occurrence` and `public.recurring_task_template`. Deploy it only after that migration is live; before then the recurring lookups fail and recurring copies are skipped with `recurring_error` (no other task is affected).

Files:
- `supabase/functions/task-reminder-sweep/index.ts`: live version 35 plus the recurring-tasks-only branch.
- `docs/archive/task-reminder-sweep.v35.ts.txt`: live version 35 byte for byte, the rollback copy.

Full feature description: `docs/RECURRING_TASKS.md` (in #1049).

## Rules (deployed by hand)

`task-reminder-sweep` is **not** declared in `supabase/config.toml`, so merging does **not** deploy it (CLAUDE.md §11).
- `index.ts` starts from live **version 35**.
- `docs/archive/task-reminder-sweep.v35.ts.txt` is that source byte for byte, including its three `—` escapes and no trailing newline.
- The diff between that file and `index.ts` is the only behaviour change.

**New rules, for `task_type = 'recurring_task'` only:**
- No reminder and no escalation on a weekend or on a day in `public.holidays`.
- Copies of a **daily** template get no sweep reminder or escalation at all. The morning digest is their only email.
- Only these cadences are reminded: `weekly`, `every_other_week` (added for the payout templates, migration `20261118044356`), `monthly_first_work_day`, `monthly_day` (`REMINDED_CADENCES`). A copy with any other or a missing cadence is skipped and counted in `recurring_skipped`.
- Weekly and monthly copies keep the normal rules, on work days only.
  - Overdue is still counted in calendar days.
  - A **reminder** that would land on a weekend or holiday is **skipped, not moved**. For example, a normal-priority copy due Friday is reminded Friday (day 0); day 2 falls on Sunday and is skipped; the next reminder is Tuesday (day 4).
  - An **escalation** fires on the first work day on or after its threshold, because the check is "at least N days overdue".
- If the recurring lookups fail, recurring copies are skipped for that run and `recurring_error` is returned. Other tasks are unaffected.

**Unchanged for every other task type:**
- The extra columns in the select (`task_type`, `source_entity_id`) are read only by the new branch.
- The new branch is entered only when `t.task_type === "recurring_task"`.
- The response gains two fields, `recurring_skipped` and `recurring_error`.

## Test plan (nothing is deployed until the owner approves each step)

Every call goes through `net.http_post` with the same URL and headers as the `task-reminder-sweep-daily` cron job, and a body of `{"cron_token": <CRON_TOKEN>, "dry_run": true}`. `net.http_post` returns only a request id: **read the result from `net._http_response`** (`select status_code, content from net._http_response where id = <request id>`).

1. **(a) Temporary function.** Deploy the changed code under a temporary slug, `task-reminder-sweep-next`, with `verify_jwt = false`. The real `task-reminder-sweep` is not touched.
2. **(b) Same results for every other task.** Dry-run the live sweep and the temporary one back to back, then compare `results` as **sets** of `(task_id, kind, stage)`, not as ordered lists.
   - **Pass:** the sets are equal, and `considered`, `reminders`, `escalations` and `skipped` are equal.
   - The only extra fields are `recurring_skipped` and `recurring_error` (null).
3. **(c) Recurring rules.** After the migration is live, create one **test** daily template and one **test** weekly template, assigned to Troy only. Let the generator create one copy of each, or create them with the generator for a chosen date. Then dry-run both versions:
   - **On a work day.** Pass when the daily copy gets nothing and appears in `recurring_skipped`, and the weekly copy is reminded exactly as the live version reminds it.
   - **On a Saturday or a holiday.** Pass when both copies are skipped (`recurring_skipped` = 2) and get no reminder or escalation.
   - **Afterwards:** cancel the test copies and pause the test templates.
4. **(d) Real deploy, only after (b) and (c) pass and the owner approves.**
   - Deploy the same code to `task-reminder-sweep`, keeping `verify_jwt = false`.
   - Read it back with `get_edge_function`, and check that its source equals `supabase/functions/task-reminder-sweep/index.ts` byte for byte.
   - Delete the temporary function.
5. **Rollback:** redeploy `docs/archive/task-reminder-sweep.v35.ts.txt` as `index.ts`.

The recurring-tasks proof script runs in the database. It does **not** run the edge function and does **not** test this sweep change.

