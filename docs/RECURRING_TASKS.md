# Recurring Tasks

Migration: `supabase/migrations/20261031194112_recurring_tasks.sql`
Proof (run on live inside `BEGIN … ROLLBACK`): `supabase/tests/recurring_tasks/01_dry_run_rollback_test.sql`
Reminder sweep change: `supabase/functions/task-reminder-sweep/index.ts` (deployed **by hand**, see below)

## What it does

- **Templates** (`recurring_task_template`):
  - Fields: title, instructions, recipient, mode, cadence, due-by, start/end date, optional reviewer, priority, pause switch, last-created date.
  - Only an executive director or app manager (primary functional role) can read or write them: `can_manage_recurring_tasks()`.
- **Recipient**: one person, or a role.
  - A role includes people who hold it in `additional_roles` ("backup") when **include backups** is on, which is the default.
  - It uses the same rule as `_has_functional_role`. `user_profile.department` is not used.
  - Nobody → the platform owner, with a `routing_warning` event.
- **Mode**:
  - `shared`: each recipient gets a copy, and the first to finish closes the others (`trg_task_close_recurring_task_siblings`).
  - `each`: everyone finishes their own copy.
- **Cadence**: every work day; weekly on a weekday; the first work day of the month; or on day N of the month.
  - A holiday moves weekly and monthly dates to the next work day.
  - Day 31 is capped at the month's last day.
- **Work days**: Monday–Friday, excluding `public.holidays`. Managers edit the holidays list on the management screen. A holiday on a weekend changes nothing.
- **Due-by**: same day, N work days later, or **the last work day of that week**. For example, Thanksgiving week → Wed Nov 25; Christmas week → Thu Dec 24.
- **Generator**: `generate_recurring_tasks(p_dry_run default true, p_date, p_include_paused)`.
  - Cron `recurring-tasks-daily` runs at 14:07 UTC Mon–Fri (07:07 PDT / 06:07 PST). It is **registered inactive**.
  - Tasks get `task_type 'recurring_task'`, `source 'auto'`, `acceptance_criteria` = the instructions, and one `task_assigned` alert, which the morning digest emails.
- **No duplicates**: one occurrence per template per creation day and per due date; one copy per occurrence per assignee.
- **Guard**: `recurring_task` rows can't be inserted, re-linked or deleted from the app. Cancel a copy instead of deleting it.

## Daily copies and misses

When a daily template runs, each still-open copy of it whose **due date has passed** is cancelled:

| Holder | Note | Event | Counted |
|---|---|---|---|
| current recipient | Not completed — replaced by today's task | `superseded` | one `recurring_task_miss` row per template per day (`kind 'not_completed'`), listing who it was assigned to |
| former recipient | Not completed — recipient changed | `cancelled` | not counted |

- A day the generator skips because the template already has a task due that day is recorded as `kind 'skipped_day'`. This happens when due-by was shortened.
- `recurring_task_miss` has no write grants, so app users can't edit, delete or forge it. Read it through the view `recurring_task_missed`; only executives see rows.
- Weekly and monthly copies are never superseded.

## Reassign

`recurring_task_reassign_open(template_id)` brings each occurrence that still has an open copy in line with the template's current recipients.

- For a daily template, it touches today's occurrence only.
- **Move**: the open copy goes to the new recipient. Its alert row is re-pointed, and the acknowledge, reminder, escalation, snooze and question fields are reset.
- **Cancel**: a leftover copy held by someone no longer a recipient is cancelled.
- **Add**: a recipient with no copy gets one.
- It takes the generator's lock, so it never races a run.

## Reminder sweep — recurring tasks only (deployed by hand)

`task-reminder-sweep` is **not** declared in `supabase/config.toml`, so merging does **not** deploy it (CLAUDE.md §11). The repo copy was first synced to live **version 35** in its own commit. The archived copy is `docs/archive/task-reminder-sweep.v35.ts.txt`. The next commit is the only behaviour change.

**New rules, for `task_type = 'recurring_task'` only:**
- No reminder and no escalation on a weekend or on a day in `public.holidays`.
- Copies of a **daily** template get no sweep reminder or escalation at all. The morning digest is their only email.
- Weekly and monthly copies keep the normal rules, on work days only.
  - Overdue is still counted in calendar days, so an escalation due on a weekend fires on the next work day.
- If the recurring lookups fail, recurring copies are skipped for that run and `recurring_error` is returned. Other tasks are unaffected.

**Unchanged for every other task type:**
- The extra columns in the select (`task_type`, `source_entity_id`) are read only by the new branch.
- The new branch is entered only when `t.task_type === "recurring_task"`.
- The response gains two fields, `recurring_skipped` and `recurring_error`.

### Test plan (before and after deploy)

1. **Before deploying**, record a dry-run baseline of live v35:
   - Call the function with `{"cron_token": <CRON_TOKEN>, "dry_run": true}`, from the SQL editor with the same `net.http_post` the cron job uses (body plus `"dry_run": true`), or from the dashboard's function tester.
   - Save `considered`, `reminders`, `escalations`, `skipped` and the full `results` list.
2. **Deploy** the new code by hand (`supabase functions deploy task-reminder-sweep`, or the MCP / dashboard). Keep `verify_jwt = false`, the same as v35.
3. **Right after**, repeat the same dry run. Do it on the same Pacific day and before 15:00 UTC, so no real reminder has run in between.
4. **Pass when:**
   - `results` with all `recurring_task` rows removed equals the baseline exactly (same task ids, kinds, stages, recipients and subjects).
   - `considered`, `reminders`, `escalations` and `skipped` are equal, ignoring recurring copies.
   - `recurring_error` is null.
   - Before any template is unpaused there are no recurring copies, so the whole response must equal the baseline plus `recurring_skipped: 0, recurring_error: null`.
5. **After the first templates go live**, run a dry run on a work day. Check:
   - every daily copy is counted in `recurring_skipped`
   - weekly and monthly copies appear in `results` only when their normal rules say so

   Then run one on a Saturday. Check that every recurring copy is in `recurring_skipped`.
6. **Rollback:** redeploy `docs/archive/task-reminder-sweep.v35.ts.txt` as `index.ts`.

The recurring-tasks dry run (the proof script) runs in the database. It does **not** run the edge function and does **not** test this sweep change.

## Turning it on

1. Merge the migration (see CLAUDE.md §0A), then confirm the objects exist in live.
2. Deploy the sweep change (test plan above).
3. Unpause the approved templates on the management screen.
4. `select cron.alter_job((select jobid from cron.job where jobname = 'recurring-tasks-daily'), active := true);`
5. After the first run, compare the live rows with the dry run from a separate query.
