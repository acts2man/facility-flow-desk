# Error Found routing — the Operations token

**Error Found** tasks (`task.task_type = 'error_found'`) are internal error
reports. They are routed to **Operations**, and only Operations can close them.

## On-screen names

Since 2026-10-08 the screen calls these **"Possible correction"**. Only the
words changed; every internal name stays: `task_type = 'error_found'`, every
`error_*` column, `OPERATIONS_ROLE`, and the stored `task_event.detail` strings
(`"error reported · …"`, `"error report reopened"`), which the timeline parses.

| Where | On screen |
|---|---|
| Task type (dropdown, Type filter, badge) | Possible correction |
| Operations' tab on /tasks | Possible corrections |
| Monthly report card | Corrections found by month |
| Create dialog | Report a possible correction (button: Submit) |
| Alert / email subject | Possible correction: … |
| System Health check | Possible Correction Routing |

"Correction" is also used for timecard correction links, payroll/rate
corrections, hold corrections, invoice `correction_note`, the licensing "Plan of
correction", and the Help & Support category "Data Correction". The create
dialog points CRM bugs to Help & Support.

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

## Review outcome and type

Migration `20261031153915_task_error_review_outcome_and_type.sql` adds four
columns, all NULL unless `task_type = 'error_found'` (`task_error_fields_check`):

- **`error_review_outcome`**: `needs_review` / `confirmed_error` /
  `not_an_error`. **NULL reads as needs review.** There is no column default,
  because a default would also be written onto ordinary tasks, which the check
  refuses. Existing reports stay NULL and are marked by hand.
- **`error_review_decided_by` + `error_review_decided_at`**: who decided and
  when. Both or neither, and present **exactly** when the outcome is
  `confirmed_error` or `not_an_error` (`task_error_review_decided_check`).
  "Back to needs review" writes NULL and clears both.
- **`error_type`**: optional. One of `wrong_account_or_invoice`,
  `payment_not_posted`, `wrong_amount`, `check_not_logged`,
  `wrong_status_or_coding`, `other` (`task_error_type_check`). Labels live in
  `src/lib/taskErrorReview.js` (`ERROR_TYPE_OPTIONS`).

Who can do what (`src/lib/taskErrorReview.js`):

- **Outcome:** only a closer (`canCloseErrorFound`), on an open **or** closed
  report, from the Possible corrections tab card or the task detail dialog.
  Each change writes an `edited` task_event whose detail starts with
  `review outcome`. Setting it closes nothing, creates nothing and alerts nobody.
- **Type:** the reporter while the report is open (Edit dialog); Operations
  always (the review panel, which also works on closed reports).
- **The reporter never sees the outcome on screen.** The card and the detail
  dialog show it only to closers, and the timeline drops `review outcome` lines
  for everyone else. This is screen-level only: RLS and `can_see_task` are
  unchanged, so the column is still readable through the API by anyone who
  can read the row.

## Attachments on the create form

The create form takes screenshots and files (drag and drop, Attach, or paste a
screenshot anywhere in the dialog), using `src/components/support/AttachmentPicker.jsx`
as-is (25 MB per file; images, pdf, doc/docx, xls/xlsx, txt). On submit they
are uploaded to the **`care-home-files`** bucket (public, no login needed to
open a link) under a fresh UUID folder, then stored in `task.attachments` in
the same `{ name, url, uploaded_at, uploaded_by }` shape the card **Attach**
button writes. `uploaded_by` is the uploader's email. The comment box in the
task detail dialog also accepts a pasted screenshot.

## Confirm / Not an error (Part B, database side)

Migration `20261116235043_possible_correction_confirm_flow.sql`. The screens
that call it ship separately; until then nothing uses it.

- **`confirm_possible_correction(report, title, description, done_when, fixer, due, priority, attachments)`**
  is one transaction: it refuses unless `can_close_error_found()`, locks the
  report (open `error_found`, no correction task yet; a second click or a
  second Operations seat is refused), creates an ordinary `task` for the fixer
  (`assigned_by` = `reviewer_id` = the caller, resident and home copied,
  nothing else), and closes the report as `confirmed_error`.
- **`decide_not_an_error(report)`**: same gate and lock; closes the report as
  `not_an_error`; creates nothing.
- **The link lives on the report only:** `task.error_correction_task_id`. The
  fixer's task has `source_entity_type = 'error_found_report'` and
  `source_entity_id = NULL` (CHECK `task_correction_no_report_pointer_check`),
  so nothing on the fixer's row leads back to the report or the reporter. The
  link requires a confirmed outcome (`task_error_correction_link_check`).
- **Attachments** given to the fixer must already be copies in their own
  folder under neutral names (`Attachment N.ext`); the report's own files are
  refused, and every entry is rebuilt with `uploaded_by` = NULL.
- **Same closing line for both outcomes:** the report's `approved` event reads
  `error closed` either way; the outcome line starts with `review outcome`,
  which the timeline hides from anyone who cannot close reports.
- `can_close_error_found()` is the SQL twin of `canCloseErrorFound()`
  (`operations` or `app_manager`, primary or additional role);
  `correctionFlowSql.test.js` pins the list.
- Unchanged on purpose: `can_see_task`, every RLS policy, `system_alert` /
  `communication_*` access, routing, alerts and emails.
- Proof: `scripts/verify-task-sql.sh` (`07_correction_fixture.sql`,
  `08_correction_behaviour.sql`, plus a two-connection race).

### The screens (Part B, step 2)

- **Open reports only** get the decisions. On the Errors tab and in the detail
  dialog, Operations choose **Confirmed error** (opens
  `ConfirmCorrectionDialog`, then `confirm_possible_correction`) or **Not an
  error** (`decide_not_an_error`, creates nothing). A second click or a second
  seat is told "This report was already decided". Reports closed before this
  keep the Part A outcome buttons and their old "Corrected?" data; nothing new
  asks for it.
- **The dialog** (Operations only) pre-fills "Correction needed", the
  description and "Done when" from the report's own wording only (never the
  reporter or `error_made_by`; the header shows both to Operations, not copied).
  A hint says names typed into the report text are not removed. Attachments
  start unticked; ticked files are copied to a new folder under neutral names
  *before* the call and only the copies are sent (`possibleCorrection.js`).
- **Warn, don't refuse:** if the chosen fixer is the reporter, holds
  `executive_director` / `app_manager` / `home_director`, or is a platform
  admin, the dialog shows "This person can see the original report, including
  who submitted it." Operations decides.
- **The fixer is told** by the existing `task_assigned` alert + email, sent from
  the screen after the RPC succeeds (best effort; a toast says if it did not go
  out). The alert and email are built from the new task's own fields only, so
  their `source_entity_id`, link and text point at the correction task alone.
- **Reporter-neutral:** every submit toast is "Thank you for submitting this.
  We will review it." (plus the one routing line when the reporter is the only
  Operations holder). The reporter is never alerted or emailed about the
  outcome, and sees no Corrected badge, "Corrected?" box, "confirmed by" line,
  outcome line or month card.
- **Operations-only reporting:** the month table (Reported / Confirmed / Fixed /
  Fix in progress / Confirmed (closed before correction tracking) / Not an error
  / Needs review; Fixed + Fix in progress + closed-before-tracking = Confirmed)
  and "Corrections by person" (confirmed errors only, `errorFoundByPerson`).
