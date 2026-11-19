# Recurring Tasks

Migration: `supabase/migrations/20261117180100_recurring_tasks.sql`
Proof (run on live inside `BEGIN … ROLLBACK`): `supabase/tests/recurring_tasks/01_dry_run_rollback_test.sql`
Reminder sweep change: **not in this PR.** Planned for its own PR and deployed by hand (see below).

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
- **When the cadence date isn't a work day** (`non_work_day_rule`, weekly and day-N monthly only):
  - `next` (default): create it on the next work day.
  - `previous`: create it on the business day **before**. For example, the 14th on a Saturday → Fri 13th; Jan 1 2027 (holiday) → Thu Dec 31.
- **Due-by**: same day, N work days later, or **the last work day of that week**. For example, Thanksgiving week → Wed Nov 25; Christmas week → Thu Dec 24; New Year week → Thu Dec 31.
  - "Last work day of the week" is not allowed on daily templates (CHECK `recurring_task_template_cadence_due_rule_check`).
- **Generator**: `generate_recurring_tasks(p_dry_run default true, p_date, p_include_paused)`.
  - Cron `recurring-tasks-daily` runs at 14:07 UTC Mon–Fri (07:07 PDT / 06:07 PST). It is **registered inactive**.
  - Tasks get `task_type 'recurring_task'`, `source 'auto'`, `acceptance_criteria` = the instructions, and one `task_assigned` alert, which the morning digest emails.
- **No duplicates**: one occurrence per template per creation day and per due date; one copy per occurrence per assignee.

## Guard on recurring copies (`task_recurring_task_guard`)

Fires only on `task` rows whose old or new `task_type` is `recurring_task`.

The schedule's own functions set the transaction flag `app.recurring_task_rpc = 'on'` around their task writes, so their writes pass. They then **restore the previous value**, not plain "off", so a nested first-to-finish close can't switch it off under an outer one.

A function-level `SET` clause would have been simpler, but the deploy role isn't a superuser and gets 42501 (fifth review, verified on live).

Everyone else:
- **cannot** insert or delete a recurring copy. Cancel it instead of deleting it.
- **cannot** re-type a copy, re-type another task into a recurring one, or re-link a copy to a different occurrence.

Unless they're an executive director or app manager, they also:
- **cannot** change a copy's due date;
- **cannot** change its assignee. The exception is the **active** Operations token holder (CLAUDE.md's rule for `task.assigned_to`).
- **cannot** change its reviewer;
- **cannot** cancel it, because a cancelled copy is never superseded and its miss would disappear;
- **can submit it** only when it already has a reviewer that isn't being changed;
- **can approve it** only:
  - as its assignee (before the change), when it has no reviewer or the reviewer is the assignee ("Mark done"), or
  - as its reviewer, once it has been submitted.
  - A `submitted` that would self-approve (reviewer = assignee, Rule 1 of `task_sync_completed_flag`) counts as approving.
- **cannot** reopen a cancelled or approved copy. A superseded (missed) copy can't be turned into "done".

Everything else follows the normal task rules: send back, question, snooze, acknowledge, title and priority edits, and the reminder sweep's own reminder and escalation fields. The role checks run only when one of the fields above changes.

## resolve_alert_tasks() skips recurring copies

Live `resolve_alert_tasks()` runs from the 15:45 UTC `promote-alerts-to-tasks` job and from an ACH-enrollment trigger. It cancels any open task whose `task_id`-linked alert has been resolved.

The generator's `task_assigned` alert carries `task_id`, because the morning digest needs it. The Tasks page resolves that alert when a copy is reassigned, submitted for review, or (refused) deleted. So the job would silently cancel the copy, with no event and no miss.

The migration replaces the function with its live text plus **one** condition:

```diff
    where a.task_id = t.id
      and a.resolved_at is not null
-     and t.status not in ('approved', 'cancelled');
+     and t.status not in ('approved', 'cancelled')
+     and t.task_type is distinct from 'recurring_task';
```

Every other task type is handled exactly as before, including tasks with no `task_type`. Owner, grants and signature are unchanged. Proof lines R0–R5 cover it, with an ordinary control task that must still be cancelled.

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

## Reminder sweep — recurring tasks only (planned; separate PR, deployed by hand)

**Not in the migration PR.** `main`'s copy of `supabase/functions/task-reminder-sweep/index.ts` is unchanged by it. The code change is kept in the work branch's history (commits `c7c351f`, `96f4045`, `f8f0695`; last state at `c31533b`) for its own PR. Until that change is deployed, the live sweep treats recurring copies like any other task.

`task-reminder-sweep` is **not** declared in `supabase/config.toml`, so merging does **not** deploy it (CLAUDE.md §11).
- That PR first syncs the repo copy to live **version 35**.
- It keeps that source byte for byte as `docs/archive/task-reminder-sweep.v35.ts.txt`, including its three `—` escapes and no trailing newline, as the rollback copy.
- Its next commit is the only behaviour change.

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

## Notes (not built — listed for later decisions)

- **Same hand-move cancel on two existing task types (NOTE ONLY, not built).** `discharge_billing_review` tasks and the weekly insurance check's PCP tasks (`pcp_crm_correction` / `pcp_followup`, raised by `weekly_insurance_raise_task`) also put `task_id` on their alert. [INFERRED from the function source and the fourth review's count of alerts with `task_id`] If someone reassigns or submits one on the Tasks page, `resolve_alert_tasks()` appears to cancel it the same way. This feature only excludes `recurring_task`. Narrowing the job further (for example to tasks the alert raised, `source_entity_type = 'system_alert'`) needs its own decision and review.
- **Part 1 (Tasks page): built.**
  - The reviewer is optional on an ordinary task (New and Edit forms: "Reviewer (optional)", first choice "No reviewer: Mark done closes it"). With no reviewer, Mark done closes the task as approved. Approval requests and Error Found reports are unchanged.
  - The card hint says how each task closes (`src/lib/taskCloseHint.js`): "no reviewer — Mark done closes it", "you are the reviewer — Mark done closes it" or "needs review to close".
  - Delete is never offered on a recurring copy, as for lawsuit tasks, and the delete action refuses one before resolving its alerts.
  - Reassign on a recurring copy moves the task first, then marks the request "reassigned" (`reassignRecurringCopy`). A refused move leaves the request pending; a lost race puts the task back. Every other task type keeps the old order.
  - Tests: `src/lib/__tests__/recurringTasksPart1.test.js`.
- **Coverage:** a colleague covering for an absent assignee (`user_coverage`) cannot Mark done or cancel a recurring copy under the guard's approve rule. Only the assignee, the reviewer after submit, or an executive director / app manager can. Decide whether coverage should count as the assignee.
- **Operations exception:** it can't be exercised on live data, because the only token holder is also an executive director.
- **`resolve_alert_tasks()` grants:** it is executable by `anon` and `authenticated` today. The repo migrations say service_role only, so live has drifted. This is existing and unchanged here.
- **Operations check:** `_has_functional_role` matches email case-sensitively, while `can_manage_recurring_tasks()` lowercases. Nothing differs on today's data.
- **Proof script:** E16 and G8 run as top-level statements. If the guard ever refused them, the whole run would stop with that error instead of printing FAIL.
- **Live run dates:** the proof's pinned counts use the window starting Mon Nov 2 2026. Its `A_next_rows` lists the next 10 work days from the day it runs. Re-run that listing the morning the job is turned on, and compare the first live run with it.
- **Seed templates (all paused until the owner approves):**

| # | Who | Template | When | Non-work day | Due | Priority |
|---|---|---|---|---|---|---|
| 1 | Esther | Run and send time reports to the homes | every work day | — | same day | normal |
| 2 | Esther | Update holds and returns from home messages | every work day | — | same day | normal |
| 3 | Esther | Daily office cleaning (doors, kitchen, conference room, lobby, restroom pads; **no trash** since 2026-11-07) | every work day | — | same day | low |
| 4 | Esther | Order office and kitchen replenishments | Tuesdays | next work day | same day | low |
| 5 | Esther | Monthly deep clean | first work day of the month | — | +5 work days | low |
| 6 | RSC role, backups on | Send SBAs to the homes and follow up on unsigned ones | every work day | — | same day | normal |
| 7 | RSC role, backups on | Weekly insurance check | Mondays | next work day | last work day of the week | normal |
| 8 | Accounting role, backups on | Check the payment box | every work day | — | same day | normal |
| 9 | Esther | Shred everything in the shred basket | Fridays | next work day | same day | normal |
| 10 | Nina | Check the placement bank account | the 14th | business day before | same day | normal |
| 11 | Nina | Pay out placement agents | the 1st | business day before | +2 work days | normal |
| 12 | Nina | Process all placement fees from the LLCs to Sac Senior Placement for any move-ins last week (one combined task) | Tuesdays | next work day | same day | normal |
| 13 | Esther (dept office) | Empty all trash cans and take the trash to the dumpster | every work day | — | same day | normal |

- **Esther's load** [INFERRED from the seeds and today's roles]:
  - **Daily copies: 6 every work day.** Templates 1, 2, 3 and 13 by name, plus 6 and 8 as a backup. The proof's A11 counts it.
  - **Weekly:** 4 (Tue), 9 (Fri), and 7 (Mon, as a backup).
  - **Monthly:** 5.
- **Emails** [INFERRED from the live digest and sweep code], once the sweep change is deployed:
  - The morning digest is **one email per person per day**, listing all of that day's new copies.
  - Daily copies get no "Due today" email.
  - Weekly and monthly copies keep the normal reminder emails, on work days only.
  - **Without the sweep change,** each copy also gets its own "Due today" email: about 6 a day for Esther from the daily copies alone.

  The transportation payout task is **not** a template. The existing `transportation-payment-tasks-daily` job is unchanged.
- **Every other week from a start date:** not supported. See the PR notes for what adding it would involve. Not built.

## Payout templates (migration 20261118044356, owner decisions 2026-11-18)

- **New cadence `every_other_week`:** `weekday` + `anchor_date` (the first scheduled date, which must fall on that weekday). Scheduled dates are the anchor and every 14 days after it, never before it; a non-work day moves by `non_work_day_rule`.
- **New column `create_work_days_before`** (0–10, default 0): the copy is created that many work days **before** the scheduled date. `due_work_days` still counts from the creation day. Every existing template has 0 and behaves exactly as before (proof P9: new rule = old rule on every day Nov 2026 – Dec 2027).
- **Holiday added:** 2027-07-05, Independence Day (observed).
- **Templates** (all paused; role `executive_director`, backups on, shared mode, no reviewer, normal priority; today Javier Castro, Mark Labella and Nina Johnson):

| Template | Schedule | Created | Due |
|---|---|---|---|
| Caregiver payout prep | every other Friday from Fri 2026-12-04, business day before (Jan 1 2027 → Thu Dec 31 2026) | 4 work days before payout | 2 work days before payout |
| Admin payout prep (5th) | the 5th, business day before | 3 work days before payout | the work day before payout |
| Admin payout prep (20th) | the 20th, business day before | 3 work days before payout | the work day before payout |

- **First dates:** Caregiver: Mon Nov 30 → due Wed Dec 2 (payout Dec 4); Mon Dec 14 → Wed Dec 16; Thu Dec 24 → Tue Dec 29 (payout Thu Dec 31); Mon Jan 11 → Wed Jan 13. Admin 5th: Tue Dec 1 → Thu Dec 3 (payout Fri Dec 4); Wed Dec 30 → Mon Jan 4 (payout Tue Jan 5). Admin 20th: Tue Dec 15 → Thu Dec 17 (payout Fri Dec 18); Fri Jan 15 → Tue Jan 19 (payout Wed Jan 20).
- **Instructions (owner's words):** Caregiver: "Complete payout preview, set up all ACH transfers in banks, and send live check preparations to accountant by 7AM the day before payout." Admin: "Complete any manual adjustments for deductions or bonuses before payout day."
- **Team Hub:** the dates follow the holidays table. "Caregiver Payout Dates 2026-2027" lists Fri Jan 1 2027 (owner decision: Thu Dec 31 2026) and needs updating; "Administrator Payout Dates 2026-2027" already lists Fri Jul 2 2027, which now matches.
- **Proof:** `supabase/tests/recurring_tasks/03_payout_templates_rollback_test.sql`, plus a re-run of the two existing proof files with this migration added (the three new templates removed inside that rolled-back run so the original counts apply).

## Management screen (`/recurring-tasks`)

Front end plus ONE read-only migration: `20261119020205_recurring_tasks_management_screen.sql`.
Proofs: `supabase/tests/recurring_tasks/04_management_screen_rollback_test.sql`
(live, ends in RAISE EXCEPTION) and `bash scripts/verify-recurring-tasks-management-sql.sh`
(throwaway Postgres; fixture `00_local_fixture.sql`, checks `05_local_checks.sql`,
registered in `verify-migrations`).

**Where it lives.** Sidebar **Executive → Recurring Tasks**, route `/recurring-tasks`,
`src/pages/RecurringTasks.jsx`. Also in the global page search.

**Who sees it.** Primary functional role `executive_director` or `app_manager` and nobody
else — `canViewRecurringTasks()` in `permissions.js`, which calls
`canManageRecurringTasks()` / `RECURRING_TASK_MANAGER_ROLES` in `src/lib/recurringTasks.js`
(the file the original migration names as its client twin, so there is exactly ONE list;
`permissions.js` imports it). additional_roles, a `tab_access` token and platform role
`admin` do **not** widen it, and the nav item is filtered in both directions like Lawsuits.
That is only what is SHOWN: the template table's RLS policies and all three new functions
enforce `public.can_manage_recurring_tasks()` in the database.
`src/lib/__tests__/recurringTasksManagement.test.js` checks the client list against the
predicate's role array.

**What each template shows.** Title, instructions, recipients resolved live (labelled named
person / main role / backup / fallback), the schedule as one sentence, Paused or On, the next
5 dates as "created → due", the last copy created (`last_created_date`, "never" today), and
misses — `not_completed` only, with the 90-day count and the information-only kinds
(`skipped_day`, `merged_holiday`) shown separately so they can never inflate it.

**Actions.** Pause / unpause one template; edit title, instructions, recipient, backups,
mode, cadence and all its fields, non-work-day rule, due rule, created-early, start/end date,
priority, reviewer and department label; create a template (always created paused). **No
delete** — the table grants none; give it an end date. Renaming is allowed (owner decision
2026-11-19); tasks and misses already recorded keep the old name because the title is copied
onto each one at creation, and the form says so. Changing an `every_other_week` **anchor date
warns and does not block** (owner decision 2026-11-19) — every date is counted in 14-day
steps from it. **No holidays editor and no "Reassign open copies" button** (owner decisions
2026-11-19); Reassign in particular moves and cancels real task rows.

`task_department` is offered with a note saying what it really does: on a recurring copy it
only puts a department chip on the task card and makes Reassign read "Redirect to someone
else". It does **not** affect who gets the task — the recipient always comes from the
template — so unlike an ordinary department task (`src/lib/taskDepartments.js`) it routes
nothing. 14 of the 16 templates have none; 2 are `office`.

**The screen cannot start the schedule.** `generate_recurring_tasks` is not executable by
`authenticated` at all, no function in the database calls `cron.alter_job`, and
`authenticated` has no privilege of any kind on `cron.job` (all three read from live
2026-11-19). So unpausing a template is inert while the job is off. The banner reads the job's
REAL state through `recurring_task_job_state()` and has three distinct wordings — not
registered / OFF / ON — so the day the job is turned on the page says so by itself. The
enabling statement is shown as copyable text and is never handed to the database. Turning the
job on stays a statement the owner runs by hand.

**The migration** adds three READ-ONLY functions and nothing else — no table, no column, no
policy, no grant on an existing object, no trigger, no cron change, no template row, and no
DROP (every name is new). All three are `stable security definer`, pin `search_path`, raise
42501 through `can_manage_recurring_tasks()`, and are granted to `authenticated` only
(revoked from public, anon and service_role).

| Function | Why it is needed |
|---|---|
| `recurring_task_next_dates(template, count, from)` | The only date function a browser may call, `preview_recurring_tasks()`, walks forward at most **60 work days**, where **5 of the 16 templates return only 2-3 of their next 5 dates** (the monthly ones — five monthly occurrences is about five months) and the call costs ~1.3 s / ~730 rows. Measured on live 2026-11-18. It asks the generator's own `recurring_task_creates_on` / `recurring_task_due_date`, which are not executable by `authenticated`. Clamped to 1..20, scan hard-capped at 800 calendar days. |
| `recurring_task_job_state()` | `authenticated` has no privilege on `cron.job`, so the banner cannot be truthful without it. Job name **hard-coded** (no parameter, so it cannot be aimed elsewhere); never returns `cron.job.command`, which has carried secrets (§11); `return_message` capped at 200 chars. |
| `recurring_task_overview(count)` | One round trip instead of ~33: per-template recipients, next dates and miss counts, all from the existing functions. |

**Gotcha worth knowing.** All three refuse a caller with **no `auth.uid()`**, the admin
included — unlike `preview_recurring_tasks`, which lets a null-auth caller through. So any
proof or console session must set `request.jwt.claims` to a manager before calling them.

**A forecast, not a promise.** `recurring_task_next_dates` does not model the generator's
same-day skip (`skipped_day` / `merged_holiday`), which needs run state, and recipients and
the holidays table can change before a date arrives. Both only ever remove a date.
