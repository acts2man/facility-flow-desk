# Recurring Tasks

Migration: `supabase/migrations/20261104002226_recurring_tasks.sql`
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
- **Due-by**: same day, N work days later, or **the last work day of that week**. For example, Thanksgiving week → Wed Nov 25; Christmas week → Thu Dec 24; New Year week → Thu Dec 31.
  - "Last work day of the week" is not allowed on daily templates (CHECK `recurring_task_template_cadence_due_rule_check`).
- **Generator**: `generate_recurring_tasks(p_dry_run default true, p_date, p_include_paused)`.
  - Cron `recurring-tasks-daily` runs at 14:07 UTC Mon–Fri (07:07 PDT / 06:07 PST). It is **registered inactive**.
  - Tasks get `task_type 'recurring_task'`, `source 'auto'`, `acceptance_criteria` = the instructions, and one `task_assigned` alert, which the morning digest emails.
- **No duplicates**: one occurrence per template per creation day and per due date; one copy per occurrence per assignee.

## Guard on recurring copies (`task_recurring_task_guard`)

Fires only on `task` rows whose old or new `task_type` is `recurring_task`. Without the schedule's transaction flag, it refuses:
- inserting or deleting a recurring copy. Cancel a copy instead of deleting it.
  - **Part 1 must hide Delete for recurring copies on the Tasks page**, as is already done for lawsuit tasks. Today's Delete resolves the task's alerts *before* deleting, so a refused delete would leave an open copy with no alert.
- re-typing a copy, or re-linking it to a different occurrence;
- changing a copy's **due date**, unless the person is an executive director or app manager;
- changing a copy's **assignee**, unless the person is an executive director, an app manager, or the **Operations** token holder (CLAUDE.md's rule for `task.assigned_to`);
- moving a copy that has **no reviewer** to `submitted`, unless the person is an executive director or app manager. With no reviewer, Mark done closes it straight to `approved`.

Everything else follows the normal task rules: Mark done, review, cancel, the edit dialog's other fields, and the reminder sweep's own updates (`reminder_stage`, `last_reminder_at`, `escalated_*`). The role checks run only when a protected field changes.

## Daily copies and misses

When a daily template runs, each still-open copy of it whose **due date has passed** is cancelled:

| Holder | Note | Event | Counted |
|---|---|---|---|
| current recipient | Not completed — replaced by today's task | `superseded` | yes, for the holder |
| hand-moved by a manager away from the person the schedule gave it to, who is still a recipient | Not completed — replaced by today's task | `superseded` | yes, for the **original** person |
| anyone else (the template's recipient changed) | Not completed — recipient changed | `cancelled` | no |

- A **paused** or **ended** daily template's overdue copies are cancelled on the next work day, with the note "Template paused" or "Template ended". They are not counted.
- **Counting**: one `recurring_task_miss` row per template per day, `kind 'not_completed'`, listing who it was assigned to. A copy cancelled in a later run than its siblings is merged into the same row.
- **Logged, not counted:**
  - `skipped_day`: a daily template's due-by was shortened, so another day's task is already due today.
  - `merged_holiday`: a holiday pushed a weekly or monthly task into the slot of the next one ("Merged with the holiday-moved task created …").
- `recurring_task_copy` records who the schedule (the generator or Reassign) gave each copy to. That's how a hand-move is told apart from a Reassign.
- `recurring_task_miss` and `recurring_task_copy` have **no write grant to `anon`, `authenticated` or `service_role`**. Only the migration's SECURITY DEFINER functions (owner `postgres`) write them.
- Read misses through the view `recurring_task_missed`; only executives see rows. Count `kind = 'not_completed'` only.
- Weekly and monthly copies are never superseded.

## Reassign

`recurring_task_reassign_open(template_id)` brings each occurrence that still has an open copy in line with the template's current recipients.

- For a daily template, it touches today's occurrence only.
- **Move**: the open copy goes to the new recipient, and the schedule assignee is updated, so a later miss counts for the new person. Its alert row is re-pointed, and the acknowledge, reminder, escalation, snooze and question fields are reset.
- **Cancel**: a leftover copy held by someone no longer a recipient is cancelled.
- **Add**: a recipient with no copy gets one.
- It takes the generator's lock. A Reassign move never counts as a miss.

## Reminder sweep — recurring tasks only (deployed by hand)

`task-reminder-sweep` is **not** declared in `supabase/config.toml`, so merging does **not** deploy it (CLAUDE.md §11).
- The repo copy was first synced to live **version 35**.
- `docs/archive/task-reminder-sweep.v35.ts.txt` is that source byte for byte, including its three `—` escapes and no trailing newline.
- The next commit is the only behaviour change.

**New rules, for `task_type = 'recurring_task'` only:**
- No reminder and no escalation on a weekend or on a day in `public.holidays`.
- Copies of a **daily** template get no sweep reminder or escalation at all. The morning digest is their only email.
- Weekly and monthly copies keep the normal rules, on work days only.
  - Overdue is still counted in calendar days.
  - A **reminder** that would land on a weekend or holiday is **skipped, not moved**. For example, a normal-priority copy due Friday is reminded Friday (day 0); day 2 falls on Sunday and is skipped; the next reminder is Tuesday (day 4).
  - An **escalation** fires on the first work day on or after its threshold, because the check is "at least N days overdue".
- If the recurring lookups fail, recurring copies are skipped for that run and `recurring_error` is returned. Other tasks are unaffected.

**Unchanged for every other task type:**
- The extra columns in the select (`task_type`, `source_entity_id`) are read only by the new branch.
- The new branch is entered only when `t.task_type === "recurring_task"`.
- The response gains two fields, `recurring_skipped` and `recurring_error`.

### Test plan (nothing is deployed until the owner approves each step)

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

## Turning it on

1. Merge the migration (see CLAUDE.md §0A), then confirm the objects exist in live.
2. Run the sweep test plan above. Deploy the sweep only with the owner's OK.
3. Unpause the approved templates on the management screen.
4. `select cron.alter_job((select jobid from cron.job where jobname = 'recurring-tasks-daily'), active := true);`
5. After the first run, compare the live rows with the dry run from a separate query.
