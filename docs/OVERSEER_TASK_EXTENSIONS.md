# Extension requests for Administrator Overseer tasks

> Migration `20261207002800_overseer_task_extension_requests.sql` (draft PR, **not live until merged**; version re-checked against the live ledger max `20261204018000` on 2026-12-07).
> Rollback: `supabase/rollbacks/20261207002800_rollback_overseer_task_extension_requests.sql` (not in `supabase/migrations`, run by hand).
> Proof: `bash scripts/verify-overseer-extension-requests-sql.sh` (throwaway Postgres, 95 checks, every check inside a transaction that rolls back),
> `src/lib/__tests__/taskExtensions.test.js`, `src/lib/__tests__/taskExtensionsPanel.dom.test.jsx`.

## What it does, in plain words

An Administrator Overseer **cannot change the due date of a task assigned to her**, by any route, including a direct API call. If she needs more time she
files **one request per task** with a new date and a typed reason (20 to 500 characters). An approver approves or declines it. Approving moves the date,
remembers the first date in `task.original_due_date`, restarts the reminder sweep from the new date, and writes the history line, all in the database.

## The rules (the owner's six, and where each is enforced)

| # | Rule | Where |
|---|---|---|
| 1 | Overseer cannot change her own task's `due_date` by any route | `task_due_date_guard()` BEFORE UPDATE trigger on `task` (refuses 42501 when `auth.uid()` is the assignee and `overseer_lock_applies()`). The only way past it is the flag `app.task_extension_rpc`, set transaction-locally inside `task_extension_decide` and switched off again. |
| 2 | She files one request: new date + reason 20-500 | `task_extension_submit(task, date, reason)` + table CHECK on the trimmed reason, `unique (task_id)` |
| 3 | An approver, resolved BY ROLE, decides | `task_extension_approvers(task)` (pcp_chase_recipients tiers), `can_decide_task_extension(task)`, `task_extension_decide(request, decision, note)`, `task_extension_inbox()` |
| 4 | Approval applies the date, stamps `original_due_date`, clears `reminder_stage` and `last_reminder_at`, writes the `task_event` | inside `task_extension_decide`, one transaction |
| 5 | A second request on the same task is refused | `unique (task_id)` (23505), also after a decline or an approval |
| 6 | `walkthrough_item` and `mar_check_item` due dates stay locked exactly as today | their own guards are untouched, and the new trigger returns early for those types (and `recurring_task`), so the answer, error text and stamp behaviour are byte for byte the same (proved against a baseline taken BEFORE the migration) |

## Who approves (by role, no names stored)

`task_extension_approvers(task)`:
1. **Team Lead** = primary or additional role `compliance_manager`. If any holds the task's home (`functional_assignment.care_home_id`), only those; otherwise every active one.
2. **Home Director** = `home_director`, plus
3. the holder of the **`operations` token** (Nina today), plus
4. the executive tier (`executive_director` / `app_manager`, `can_manage_recurring_tasks()`) may also decide.
5. Nobody holds any of those: the platform owner (`weekly_insurance_platform_owner()`), so a request is never unrouted.
Never the requester, never an inactive login, never one with `exclude_from_task_assignment`.

## Also in this migration (owner's list)

* `task.original_due_date date null`, stamped by the database on the **first** change: either an approved extension, or an executive / creator / reviewer editing an overseer's task (their editing stays allowed as today, the stamp keeps the first date honest). A signed-in login can never write the column.
* `v_task_metrics.days_late` counts from `coalesce(original_due_date, due_date)`. `is_overdue` still follows the new date. Same columns, order and types as live; `security_invoker` kept.
* **`past_due_timesheets` hole closed:** no trigger guarded its `due_date`. A signed-in login can no longer change it (the generator runs as the owner role and is unaffected).
* **`task_event` is append-only for signed-in users:** UPDATE / DELETE policies and privileges removed, and a trigger as a backstop (it holds even if someone later adds a permissive policy back; proven). Deleting a task still cascades its history (the cascade runs as the table owner). Nothing in `src`, `supabase/functions`, `scripts`, any committed migration, any live SQL function or any live cron job updates or deletes a `task_event` row (searched 2026-12-07).

## The request table (`task_extension_request`)

Shape of `task_reassignment_request` (same `status` words, same compare-and-set "first decision wins", same `updated_at` trigger, reused). RLS on; anon and PUBLIC have nothing; `authenticated` has SELECT only; one policy per command: SELECT = the requester or an approver, INSERT / UPDATE / DELETE = deny (`false`). Every write is a SECURITY DEFINER function with a pinned `search_path` and PUBLIC/anon revoked. A decline needs a reason. A decision cannot be changed. The function refuses to approve when the task is closed, has changed hands, is already due on or after the asked date, or is not an ordinary task.

## Screen

* The task detail's **Request change** slot gets **Ask for more time** (overseer assignee, open ordinary task, no request yet). After a request, the same place shows its status (waiting / approved / declined with the reason).
* **Requests for more time** card at the top of the Tasks page for a login that has something to decide (renders nothing for everyone else). Approve, or Decline with a reason. A lost race says "Already decided".
* No alert, e-mail or `system_alert` is written: approvers see the card. (See open items.)

## Not covered, on purpose, said plainly

* **A decline uses up the one request.** The owner's rule is one request per task. Say so if a declined overseer should get a second try.
* **Overseers can still delete tasks they can see** (`task_delete` policy). Out of scope.
* **`task_event` INSERT is still `with check (true)`**: a signed-in login can still add a history line to a task it can see. Out of scope; append-only was the ask.
* **Coverage backups** (`user_coverage`) cannot file the request for the overseer: only the assignee. The database lock applies only to the assignee herself.
* **`task-reminder-sweep` is hand-deployed;** the migration clears the reminder fields so the sweep counts from the new date, but the interaction with the deployed sweep was not run.
* **Approvals use the Pacific calendar** (`(now() at time zone 'America/Los_Angeles')::date`), never `current_date`.
* The proof ran on a throwaway cluster that models live's tables, grants and policies from a read-only look at production on 2026-12-07; a rolled-back batch on live itself was **not** built or run (no live writes were allowed, and CLAUDE.md §0A forbids DDL over MCP).
