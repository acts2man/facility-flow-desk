# Task module — acknowledge, reassignment, departments, resident links, insurance verification

Five additions on top of the Error Found / self-close work
([`TASK_ERROR_FOUND_ROUTING.md`](TASK_ERROR_FOUND_ROUTING.md)). Column names, as
before: the creator is `assigned_by`; the approver is `reviewer_id`.

Migrations (apply BEFORE publishing the frontend):
`supabase/migrations/20260909120000_task_ack_reassign_department.sql`,
`supabase/migrations/20260909120100_insurance_verification_tasks.sql`.
Proof: `scripts/verify-task-sql.sh` (local PostgreSQL, throwaway cluster).

## 1. Acknowledge

- `task.acknowledged_at` / `task.acknowledged_by`, written once by the assignee
  (or their coverage backup). One click, no dialog. `src/lib/taskAcknowledge.js`.
- Shown only where `assigned_by <> assigned_to`. A task someone created for
  themselves has nobody to receipt, so the control and the mark are hidden.
- **It gates nothing.** Submit, approve, send back, close, cancel all work
  whether or not it was acknowledged. Nothing may ever consult it as a gate.
- All Tasks → "Acknowledgment" filter: *Assigned, not acknowledged* is the one
  this exists for.

## 2. Request reassignment

- The assignee (or backup) files a `task_reassignment_request` row with a
  required reason. `task.assigned_to` is **not** touched; the task keeps its
  due date, keeps ageing, shows late when late.
- Routed to the **same** Operations seat as Error Found: `OPERATIONS_ROLE`
  from `src/lib/taskErrorFound.js`, reused by `src/lib/taskReassignment.js`.
  No holder → platform owner + `routing_warning` event, exactly as Error Found.
- Operations (or an Executive) works the **Reassignments** tab: reassign (the
  only moment `assigned_to` changes) or decline with a required reason. Both
  notify the requester (`task_reassigned` / `task_reassign_declined`); a
  reassignment also sends the new assignee the normal `task_assigned` alert.
- One open request per task (partial unique index). First decision wins
  (`claimReassignmentDecision`, a compare-and-set on `status = 'pending'`).

### Who may change `assigned_to`

`canReassignTask(functionalRole, additionalRoles)` in `src/lib/permissions.js`:
**executive_director, app_manager, or the `operations` token.** Nobody else.

What an ordinary creator or reviewer lost: the **Assign to** select in the
Edit Task dialog (it is now disabled for them, and `editMutation` refuses the
write). They keep every other edit: title, due date, acceptance criteria,
reviewer, priority, description, resident and home links, approval / error
fields. Before this change `canEditTask` let the creator and the reviewer
reassign freely — that was the only user-facing path, and it is closed.

## 3. Resident links

Already shipped in PR #685 (searchable resident picker on create and edit;
resident Tasks tab reads `task` by `resident_id`). This round adds only a
**Type** column (same buckets as the /tasks Type filter, with the department
where applicable) and **open-before-closed** ordering on the resident's tab.
Department and insurance tasks carry `resident_id` (insurance ones always;
department ones when the creator picked a resident). No task data is copied
onto the resident record.

## 4. Department tasks

- "Assign to" offers **Resident Services / Accounting / Office** under a
  Departments group. `src/lib/taskDepartments.js`.
- **Updated 2026-12-30 (owner):** a department task goes to EVERY active holder
  of the department's role (primary or additional): Resident Services =
  `resident_services_coordinator`, Accounting = `accounting_manager`, Office =
  `office_manager`. Each holder gets a shared copy (`source_entity_type
  'department_task'`, one shared `source_entity_id`); the first copy approved
  closes the others (trigger `task_close_department_task_siblings`, migration
  `20261231063000`). Inactive or opted-out logins are skipped. The default
  assignee below is now only the fallback when nobody holds the role.
- Not a queue: on save the task resolves to the department's default assignee
  and is an ordinary assigned task from that moment. `task.department` records
  how it arrived (chip on every card; "department task · X → Y" on the timeline).
- Defaults live in **`app_config`**, value = the seat holder's email, same
  convention as `collections_task_assignees`:

  | Key | Seeded to |
  |---|---|
  | `task_department_default_resident_services` | Alyssa Kerswell (RSC) |
  | `task_department_default_accounting` | Desiree Morales (Accountant) |
  | `task_department_default_office` | Esther Waqalala (the Office Assistant seat; her `office_manager` additional role is a different thing and was not renamed) |
  | `insurance_verification_default_assignee` | Alyssa Kerswell (Resident Services) |

  Edited on **Admin Users → Task routing** (`TaskRoutingConfigCard`). Changing
  a seat affects new tasks only.
- Empty / inactive seat: the task goes to the platform owner, a
  `routing_warning` event is written, the creator sees a warning toast, the
  Tasks page shows a banner (to admins and the reassign tier) and **System
  Health → Department & Insurance Task Routing** lists it. Never dropped.
- Redirecting a department task = reassignment (same `canReassignTask` tier).
- Executive Approval tasks are unchanged.

## 5. Monthly Anthem insurance verification

> **Superseded (2026-10-21).** The cron `insurance-verification-daily` is
> inactive, and the weekly check (`weekly_insurance_check`, see CLAUDE.md →
> "Weekly Anthem Insurance Check") replaces this. Nothing below was deleted.
> As of 2026-10-21, `insurance_verification_default_assignee` holds Esther
> Waqalala's login, not Alyssa Kerswell's as the table below says.

- **Affected set** = one view, `v_insurance_verification_targets`: active
  MasterCare (Long-Term / Recuperative) billing profiles on active residents,
  with `has_anthem` = the resident has an *Anthem Blue Cross (Medi-Cal)*
  policy in status active or renewed. Tasks are raised for `has_anthem` rows
  (133 on 2026-09-09). The 6 MasterCare profiles with no Anthem policy get no
  task and are listed on **System Health → Insurance Verification Coverage**.
  The 27 Anthem residents with no active MasterCare profile are out of scope.
- **Generator** `generate_insurance_verification_tasks(p_dry_run, p_today)`,
  pg_cron `insurance-verification-daily` at `15 14 * * *` UTC (07:15 PT).
  Each profile is dealt a slot 1–5 by resident name; a run on Pacific business
  day *N* raises slots 1..N, so day one raises a fifth. Idempotent by a partial
  unique index on `(source_entity_id, verification_period)` — a second run in
  the same month changes nothing. A profile that becomes affected later in the
  month is raised by the next daily run. Due date = slot day + 3 business days.
  Assignee = `insurance_verification_default_assignee`, else platform owner +
  `routing_warning`.
- Each task: `task_type = 'insurance_verification'`, `source_entity_type =
  'billing_profile'`, `resident_id` set, `verification_period = 'YYYY-MM'`.
  It closes **only** by recording an outcome (`verification_outcome`: active /
  lapsed / unable_to_verify, plus `verification_note`) — trigger Rule 3
  refuses `approved` without one; the queue's Mark done is hidden and refused.
  The assignee also gets a `task_assigned` alert with `task_id` set, so the
  next-morning `send-alert-task-emails` digest includes it.
- **Month-to-date view**: Tasks → Insurance tab. Counts come from
  `insurance_verification_month_summary(p_period)` (SECURITY DEFINER, so they
  stay right under any future task RLS); the row list is what the viewer can
  read. Type filter on All Tasks has an "Insurance verification" bucket.

## Notes for the queued task-visibility RLS

Every table touched here still carries the blanket `authenticated` policy.
When task visibility narrows, the policies must allow:

- assignee (or backup) UPDATE of `acknowledged_*` and of the verification
  outcome columns on their own row;
- assignee INSERT on `task_reassignment_request`; SELECT by requester,
  operations-token holders and the exec tier; UPDATE by the latter two;
- operations-token holders (an *additional* role) SELECT on any task with a
  pending request and on department-routed tasks;
- a resident-scoped SELECT so the resident Tasks tab is not blank for
  non-assignees.

`is_exec()` is `user_profile.role = 'admin'`, not the functional exec tier —
see the separate issue before building on it.
