# Walkthrough task rules (cancel, escalation, review link, review scope)

Migration `20261212167000_walkthrough_task_rules.sql`, rollback `supabase/rollbacks/20261212167000_rollback_walkthrough_task_rules.sql`.
Draft; not live until merged. The escalation switch ships OFF and its cron job ships INACTIVE.

## 1. Cancel: leadership only
- A task with `task_type = 'walkthrough_item'` can be cancelled only by `public.walkthrough_task_cancel(task, reason)`.
- Who: primary functional role `executive_director`, `app_manager`, `home_director` or `compliance_manager` (Team Lead), i.e. `public.overseer__is_leadership()`.
  `office_manager` is NOT included. The JS list is `WALKTHROUGH_CANCEL_ROLES` in `src/lib/walkthroughTaskCancel.js`; a test fails if it drifts from the SQL.
- `task_walkthrough_item_guard` now refuses (42501) any signed-in write of `status = 'cancelled'` on such a task, for everybody, including the assignee. Definer functions and cron are not signed-in writers and pass.
- A reason of at least 3 characters is required. One `task_event` is written ("Cancelled by leadership: ..."), `closed_at` is stamped, open alerts about the task are resolved.
- `public.resolve_alert_tasks()` (the cron job that cancels a task whose alert was resolved) now skips `walkthrough_item`, as it already skips `recurring_task`. Found by the independent review: any signed-in login can write a resolved `system_alert` row, so without this an assignee could get her own task cancelled by that route. Live had 0 alerts linked to a walkthrough task, so nothing existing changes.
- Changes: the Tasks page "Cancel task" button is hidden for the overseer; leadership's cancel now calls the function. Delete, other task types and make-up tasks are unchanged.

## 2. Escalation (in-app only, no e-mail)
- `public.walkthrough_task_escalation_sweep(p_dry_run default true, p_today)`. Reads the live `late_alert` rule (day 1 = Team Lead, day 2 = Home Director), `rhythm.walkthrough` late days and the walkthrough start week. Nothing is typed into the function.
- Overdue: one alert per home per due date (a count, no names) once the due date plus the late days has passed and tasks are still pending or in rework.
- Waiting repair: one alert per submitted maintenance repair per submission, auto-resolved when it is approved or sent back.
- Writes `system_alert` rows only (no `task_id`, `promotable = false`). No task, task_event, task_comment or outbox row. `task-reminder-sweep` and `send-alert-task-emails` are untouched.
- Home 5, practice homes and non-main or inactive homes are skipped. Safe to run twice (context keys).
- Switch `overseer_rule.walkthrough_escalation_enabled` = false. The function is executable by nobody signed in; a run is by the cron job, `walkthrough-task-escalation-daily`, registered INACTIVE. The duty engine stays off and untouched.
- To turn on (owner decision only): dry run first (`select * from walkthrough_task_escalation_sweep(true)`), then set the switch to `true` and `select cron.alter_job((select jobid from cron.job where jobname = 'walkthrough-task-escalation-daily'), active := true);`.

## 3. The Team Lead alert link
- `maintenance_proof_submit` used to link to `/tasks?task=<id>`. Task visibility is parties only, so a Team Lead who was not a party saw nothing.
- It now links to `public.repair_review_url(facility, task)` = `/care-home?facility_id=<home>&tab=today&repair=<task>`. `CareHomeDetail` opens the Today tab and `RepairQueue` scrolls to and highlights the repair (a notice shows if it is not on either list).
- Recipients: role-addressed to `compliance_manager` (Team Leads). Same as before.

## 4. Review scope
- `public.maintenance_review_scope_ok(facility)`: leadership, or a Maintenance member (Primary or backup), sees every home; an overseer only her own homes (`overseer__home_ok`).
- Applied inside `maintenance_repair_list` and `maintenance_proof_review_queue`. Nobody gains access: those lists already refuse an overseer-only login. Open question for the owner: should an overseer get a read-only list of repairs at her own homes (not built).

## Proof
`bash scripts/verify-walkthrough-task-rules-sql.sh` (throwaway Postgres), `bash scripts/mutate-maintenance-proof-sql.sh` (each of 33 deliberate breaks must fail the proof; 2 declared controls), `supabase/tests/walkthrough_task_rules/PROOF_RESULT.txt` (live, rolled back). All three run in CI (`verify-migrations.yml`), together with #1450's own `scripts/verify-maintenance-proof-sql.sh`, which had not been in CI.
Unit tests: `walkthroughTaskRules.test.js`, `repairReviewFocus.dom.test.jsx`.
