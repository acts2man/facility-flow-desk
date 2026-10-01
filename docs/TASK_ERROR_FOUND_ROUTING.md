# Error Found routing — the Operations token

**Error Found** tasks (`task.task_type = 'error_found'`) are internal error
reports. They are routed to **Operations**, and only Operations can close them.

## How the route is resolved

Operations is not a functional role of its own. The person who is Operations
keeps their real primary role (today: `executive_director`) and additionally
holds the token **`operations`** in `functional_assignment.additional_roles`.

- The constant lives in [`src/lib/taskErrorFound.js`](../src/lib/taskErrorFound.js)
  as `OPERATIONS_ROLE = "operations"`. That is the only place the string is
  defined; every check reads it from there.
- Routing matches the token in **either** `assigned_role` or `additional_roles`
  (`rolesForFromAssignments` → `operationsRecipients`).
- The token grants **no access**. It is a routing address, nothing more. It is
  offered on Admin Users only in the **Additional Roles** picker, never as a
  primary role.

## Handover: when the Operations position changes

No code changes. On **Admin Users → Additional Roles**:

1. Remove **Operations** from the outgoing person.
2. Add **Operations** to the incoming person.

The seed that set it originally is
`supabase/migrations/20260908120100_operations_routing_token.sql`.

## Healthy state = exactly one active holder

| Holders | What happens |
|---|---|
| 1 | Reports go to that person. Healthy. |
| 0 | Reports go to the platform owner (`app_manager`) only. A `routing_warning` task_event is written, the reporter's toast says so, and a red banner shows on the Tasks page (to platform admins and closers) and under **System Health → Error Found Routing** until the token is set. |
| 2+ | **Every** holder is alerted (a report is never dropped), **and** it is treated as a misconfiguration: a `routing_warning` event is written and the same banner / health check warn that ownership is ambiguous until it is one person. |

Error Found reports **never** fan out to the executive tier.

## Who can close a report

`ERROR_FOUND_CLOSER_ROLES` in the same file: the `operations` holder and the
platform owner. The close is a compare-and-set update that stamps
`error_closed_by`; the database trigger refuses `status = 'approved'` on an
`error_found` row without it.

## "Who made the error?" (record-keeping only)

An Error Found report can name the staff member who made the error, in
`task.error_made_by` (migration `20260930184519_task_error_made_by.sql`).

- **Optional.** The reporter may pick a person or leave it on "Not sure / not
  a person" (stored as NULL). The picker lists every visible staff member,
  caregivers included.
- **Operations confirms.** On the Errors tab card and in the task detail
  dialog, a closer (`canCloseErrorFound`) can confirm or change it. Saving
  stamps `error_made_by_confirmed_by` + `error_made_by_confirmed_at` (a pair —
  both or neither) and writes a `task_event` line with old → new. It does
  **not** close the report, and closing without touching it still works.
- **Reporter edits are guesses.** If the reporter changes it in Edit, any
  earlier Operations confirmation is cleared so the record never shows
  "confirmed" against a name Operations did not pick.
- **It grants nothing and notifies nobody.** `can_see_task` and RLS are
  unchanged: the named person does **not** gain visibility of the report, and
  no alert or email is sent to them. It does not affect routing, assignment,
  or `v_task_metrics`.
- `task_error_fields_check` requires all three columns to be NULL unless
  `task_type = 'error_found'`.
