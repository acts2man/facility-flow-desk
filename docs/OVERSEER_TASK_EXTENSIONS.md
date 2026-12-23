# Extension requests for Administrator Overseer tasks

> Migration `20261207002800_overseer_task_extension_requests.sql` (draft PR #1422, **not live until merged**; version re-checked against the live ledger max `20261204018000` on 2026-12-07).
> Rollback: `supabase/rollbacks/20261207002800_rollback_overseer_task_extension_requests.sql` (not in `supabase/migrations`, run by hand).
> Proof: `bash scripts/verify-overseer-extension-requests-sql.sh` (throwaway Postgres; runs the assembled batch below, then applies the migration twice for real),
> `supabase/tests/overseer_extension_requests/assemble_proof.sh` (writes the ONE rolled-back batch a second agent runs on live after the owner types "watching"),
> `bash scripts/verify-overseer-extension-mutations.sh` (takes ONE guard out of a copy of the migration at a time, 15 mutations, and requires the proof to fail each time),
> `src/lib/__tests__/taskExtensions.test.js`, `src/lib/__tests__/taskExtensionsPanel.dom.test.jsx`.

## The rule, in plain words (owner decision 2026-12-07)

An Administrator Overseer **cannot change the due date of a task assigned to her**, by any route, including a direct API call.

* **Her one FREE extension on a task: she does it herself, no approval.** It is for a new date at most **7 days** after the current due date (`new date <= due date + 7`), with a typed reason of 20 to 500 characters. It applies **at once**: the database moves the date, stamps `task.original_due_date` with the old date, clears `reminder_stage` / `last_reminder_at` and writes the `task_event` (`extension_applied`). It also writes one **heads-up** alert per approver (Team Leads, Home Director, the `operations` token holder; never the requester). The alert carries **no reason text** (`system_alert` is readable by every signed-in login); the reason lives in the request, the approval task and `task_event`.
* **EVERY OTHER request on the task goes to an approver** (rule widened 2026-12-07, second ruling): a new date **more than 7 days** after the current due date, a task that is already **more than 7 days overdue** (a new date cannot be in the past, so no allowed date is within 7 days of its due date and every date she can pick is an approval request: no dead end), and any request once the free extension has been used. Filing creates an `approval_request` task (category `task_extension`) and a pending request; **the date does not move** until an approver approves it through `task_extension_decide`. No cap on these dates. One request waits at a time. **A decline closes the approval task as `cancelled` with the reason in `review_note`, and she may ask again.**
* **Her free extension is used up ONLY by a request that actually took the free route** (a `self_service` row). A request that went to an approver because its date was too far out does **not** use it up, whether it is pending, approved or declined: a later request for a date within 7 days still takes the free route (proved, `O2` / `O7c`).
* **"First" is counted from the REQUEST RECORDS, not from the due date** (owner rule 2026-12-07, see "How extensions are counted" below). Only an extension SHE makes herself, through `task_extension_submit()`, uses up her free one. A date change by anyone else (an executive, the owner login, the Operations holder, `service_role`, the table owner) neither uses it up nor makes the task look "already extended".
* `task.original_due_date` stays, as the **first original date** (a record for `v_task_metrics.days_late`). It is stamped by `task_due_date_guard()` on the first date change by any route, and only that function writes it (the proof lists every function that assigns it). It is **not** the counter. On live, 2026-12-07: the column does not exist yet, no function / trigger / view mentions it, no repo file other than this PR touches it. Hand-deployed edge functions were not read.
* **Update 2026-12-16 (owner decision, migration `20261216163000_extension_walkthrough_mar_tasks.sql`): tasks made from a walkthrough (`walkthrough_item`) or a MAR check (`mar_check_item`) now follow the same rule as any task**: one free extension (a date up to 7 days later, applied at once), then approval. Only the type test inside `task_extension_submit()` / `task_extension_decide()` and the screen's allow-list (`EXTENSION_ALLOWED_TASK_TYPES`) changed. Their own guards still refuse a direct due-date edit by anyone signed in; the extension functions run as the owner, so they pass. `original_due_date` is stamped, so `v_task_metrics.days_late` still counts from the first due date. The duty engine's late alerts read no task date. The walkthrough task escalation sweep reads `task.due_date`, so an extended task escalates from its new date. Recurring, past-due-report, make-up and approval tasks stay fixed. Proof: `supabase/tests/extension_walkthrough_mar/PROOF_RESULT.txt`. Earlier text (superseded for those two types): walkthrough, MAR-check and recurring task due dates stay locked exactly as today (their own guards are untouched; the same error text, proved against a baseline taken before the migration). `past_due_timesheets` due dates can no longer be changed by a signed-in login.

## Where each piece is enforced

| Rule | Where |
|---|---|
| She cannot move her own due date | `task_due_date_guard()` BEFORE UPDATE (`due_date`, `original_due_date`, `assigned_to`). The only way past it is the flag `app.task_extension_rpc`, set transaction-locally by the extension functions **and honoured only when `current_user` is not a signed-in role**, so a client that sets the flag still goes through the checks (proved). |
| **Reassign-then-edit loophole closed** | The same trigger refuses a signed-in overseer moving `assigned_to` AWAY from herself on a task assigned to her (even when she is also its assigner): "You cannot hand your own task to someone else here. Ask Operations to reassign it." Proved in both orders (hand off then edit; edit then hand off), plus `assigned_to = NULL`, hand-off + date in one UPDATE and a bulk hand-off. Operations (an executive, the `operations` holder) and `service_role` can still reassign. |
| Free route vs approval | `task_extension_submit(task, date, reason)` takes the free route only when `new date <= due date + 7` **and** `task_extension_free_available(task)` (the one definition, also what the screen reads); any other request is an approval request; CHECK `requested_due_date <= previous_due_date + 7` for `kind = 'self_service'`; unique index: one self-service row per task; unique index: one `pending` row per task |
| Approver roles, no names | `task_extension_approvers(task)` (Team Lead of the home else all Team Leads, Home Director, `operations` token) and `task_extension_deciders(task)` (approvers + `executive_director` / `app_manager`, the `can_manage_recurring_tasks()` predicate). **Excluded (`exclude_from_task_assignment`) and inactive logins are skipped on every path, the requester never decides her own request, and there is no platform-owner fallback** (the owner is an `app_manager`, so he is already a decider; proved with every approver-role holder removed). |
| Decide | `task_extension_decide(request, 'approved'/'declined', note)`: approver check first, compare-and-set on `status = 'pending'` (first decision wins, a later caller gets `claimed:false`), approve is refused (request stays pending, so it can still be declined) if the task was closed, moved to someone else, or is already due on/after the requested date |
| **Nobody can approve her own task by a direct write** | `task_extension_approval_guard()` BEFORE INSERT OR UPDATE: no insert of an extension approval task, and no change to its status, approver, category, type, assignee, reviewer, dates, source or review fields, for ANYONE (executives, `service_role` and the table owner included) unless the extension functions' flag is on. Reminder / activity / description columns stay editable so the sweep and the snooze menu keep working. |
| Approvals tab | The generic Approve / Decline in `src/pages/Tasks.jsx` are **rerouted** for this category to `task_extension_decide` (`isExtensionApproval`, `request id = task.source_entity_id`), so an executive cannot approve without moving the date. `taskExtensions.test.js` pins that both mutations reroute before `claimApprovalDecision` and that those two are the only generic status writes. The trigger above makes a missed reroute fail closed. Team Leads / the `operations` holder cannot see an approval task (`can_see_task`); they decide from the **Requests for more time** card (`task_extension_inbox()`). |

## How extensions are counted

**The count is the `task_extension_request` rows of kind `self_service`.** Only `task_extension_submit()` can write one (the table has no client write grant). Her free extension on a task is available exactly while no such row exists for the task (`task_extension_free_available(task)`: true only for the task's signed-in assignee, so it tells nobody anything about a task that is not theirs). The read happens under the task's row lock in the submit function, and a unique index (one `self_service` row per task) is the backstop for two requests at the same instant.

| What happened to the task | Her next request |
|---|---|
| Nothing | a date at most 7 days after the current date: free, applied now. A date further out: approval request, free extension left unused |
| The task is 7 days overdue (the earliest allowed date, today, is exactly due + 7) | free, applied now |
| The task is 8 or more days overdue (every allowed date is more than 7 days out) | approval request, free extension left unused |
| An executive / the owner login / the Operations holder / `service_role` / the table owner moved the date (and `original_due_date` is now stamped) | **still free**, at most 7 days after the date as it is now; `original_due_date` stays the very first date |
| She extended once herself (free route) | needs approval for any date (an approval task, the date stays), whatever anyone did to the date before or after |
| She extended once herself, then an executive (or anyone) moved the date | needs approval; the date stays where the mover put it |
| An approval request was declined, or approved, and she never used the free route | she may ask again; a date within 7 days **still takes the free route**, a date further out is another approval request |
| An approval request was declined after she used the free route | she may ask again; it is another approval request |
| The task was handed to another overseer after the first used her free extension | needs approval: **one free extension per task**, not per person (inferred from "first extension on a task"; the new assignee cannot see the earlier row, which is why the screen asks the function and does not read the table) |

* **Why `original_due_date` is not the counter.** It is stamped by any route, so an executive's edit would have used up her free extension and made the task look extended. Proved both ways (the proof's CNT checks: five movers x two orders), and the mutation script puts the old rule back and requires the proof to fail.
* **`days_late` still counts from the first original date**, so an executive's move shifts the baseline (the task is "late" relative to the date it first had). That is the record's purpose, unchanged by this rule.
* **The screen** (`ExtensionRequestPanel`) asks `task_extension_free_available` (`getFreeExtensionAvailable`) and words the form from the date she picks, with the same rule as the function (`extensionRoute` in `src/lib/taskExtensions.js`): free and a date within 7 days = "Move the date" (uses her one extension, applies now); free and a date further out = "Send request" with the note that it goes to an approver and does **not** use up her one extension; free already used = "Send request"; unknown (migration not applied yet, call failed) or no date picked yet = a neutral "Send" and a note explaining both routes. The picker has no maximum; its minimum is the later of the due date and today. The database decides in every case.

## Also in this migration

* `v_task_metrics.days_late` counts from `coalesce(original_due_date, due_date)`; `is_overdue` follows the new date. (A record only: it does not count extensions.) Same 22 columns, order and types as live; `security_invoker` kept.
* `task_approval_category_check` gains `'task_extension'` (20 values). The "new approval request" form does not offer it (`APPROVAL_CATEGORIES` is unchanged; `approvalCategoryLabel` knows the label). **Widening a CHECK on `task` takes a table lock for the validation scan: apply off-hours.**
* **`task_event` is append-only for signed-in users** (policies and privileges removed, plus a backstop trigger). Deleting a task still cascades its history.
* Alerts are `system_alert` rows (`alert_domain 'task'`, `promotable false`), one per recipient with `context_key = <type>_<request id>_<user id>`: a replay writes none. Types: `task_extension_notice` (heads-up), `task_approval_requested` (to deciders), `task_approval_granted` / `task_approval_declined` (to her, once). The client's `TASK_ALERT_TYPES` was not changed: these are written by the database only.

## Reminder sweep (D)

`task-reminder-sweep` has no `approval_request` handling and is **hand-deployed** (not in `config.toml`). **No separate sweep change ships here.** The sweep skip for the extension approval task type goes into the **v54 hand-deploy** (the same PR family that skips `birthday_heads_up` tasks). Until then the sweep may remind on an open extension approval task from its title / done-when line only. Deploy v54 BEFORE turning the daily approval flow on for overseers.

## Proof and mutation check

* `bash scripts/verify-overseer-extension-requests-sql.sh`: one rolled-back batch, **153 checks** (136 before the 2026-12-07 second ruling, which changed `F0`/`F1`/`F2` and added `F1b`, `F1c` and section `O`: a task 10 days overdue, exactly 8 and exactly 7 and 6 days overdue, approval requests that leave the free extension unused when pending / approved / declined; 121 before the counting change: +10 mover x order checks `CNTa1-5` / `CNTb1-5`, +3 on `task_extension_free_available` `CNTc-e`, +2 requester-with-an-approver-seat checks `REQa` / `REQb`, F14 flipped from "an executive's edit uses up the first" to "it does not").
* `bash scripts/verify-overseer-extension-mutations.sh`: **19 mutations** (counter read from `original_due_date`, counter always / never free, free-available ignoring the request rows, an approval request using up the free extension, and removal of: the own-due-date guard, the hand-off guard, the past-due-timesheets guard, the `original_due_date` write guard, the approval-task guard trigger, the `task_event` append-only trigger, the 7-day route condition, first-decision-wins, the excluded-login skip, requester-never-approver in the approvers and in the executive tier; plus the dead end put back, `<=` turned into `<` at the 7-day line, and the line moved to 8 days). Each must make at least one check other than "the migration applies" fail. **Limit:** the compare-and-set in `task_extension_decide` is a second layer behind the early "already decided" answer; a one-session proof cannot race it, so the mutation removes both layers together.

## Order against #1424 (overseer task delete)

#1424 (`20261207011500`) is stamped after this file and says it depends on #1422's `task_event` append-only. Both add BEFORE UPDATE triggers on `task`; they fire in name order (`trg_task_due_date_guard`, `trg_task_extension_approval_guard`, `trg_task_overseer_delete_state_guard`) and share no state. Overlap, and who owns what:

| Column / object | #1422 (this) | #1424 | Owner |
|---|---|---|---|
| `task.assigned_to` | refuses an overseer moving it AWAY from herself on her own task | refuses her moving it TO herself on a row she created | each its own direction; keep both |
| `task_type`, `source`, `source_entity_type/id` | refused only on extension approval tasks (for everyone) | refused on any row she created | #1424 owns general rows, #1422 only extension approvals (those are created by a definer function, so #1424's stamp is NULL and its guard never fires on them: no double cover) |
| `submitted_at`, `first_submitted_at`, `reviewed_at`, `closed_at`, `rework_count` | any change refused on extension approval tasks | nulling / lowering refused on rows she created | same split |
| `task_event` append-only | **owns it** (section 11) | explicitly not touched | #1422 |
| `task_comment` (delete lock, author guard) | not touched | **owns it** | #1424 |
| delete of her extension approval task | not guarded (INSERT/UPDATE only) | `overseer_can_delete_task` requires the creation stamp, which this task never has, so delete is refused once #1424 is live | #1424 closes it |
| `task_update` / `task_insert` policies | untouched | untouched | neither |

## Not covered, on purpose, said plainly

* **Insert route:** an overseer can still INSERT a new task for herself with any due date and any `original_due_date` (the guards are BEFORE UPDATE). Not an extension of an existing task, but a way to get a differently dated twin. Proved as INFO.
* **After Operations moves a task she created to a colleague, she (its assigner) can still edit its date.** Not new; needs a decision.
* **She can still delete her own approval task** until #1424 is live; the request survives and an approver can still decide it from the inbox (proved).
* **Coverage backups** cannot file the request for the overseer: only the assignee.
* **`task_event` INSERT is still `with check (true)`.**
* **Other migration tests pin "newest migration":** `pastDueTimesheetTasks.test.js` and `overseerMoneyLock.test.js` fail at the PR head because this file's later version exists (they fail without my client changes too). They need their version assertions loosened by whoever owns them.
* The local proof models live from a read-only look on 2026-12-07; the rolled-back batch on live itself has **not** been run (a second agent runs it after "watching").
