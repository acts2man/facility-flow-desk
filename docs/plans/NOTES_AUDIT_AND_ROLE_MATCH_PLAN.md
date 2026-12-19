# Resident notes: delete/restore audit + server role match (PLAN ONLY)

**Status: plan, awaiting owner approval. This PR changes no code, no access rule
and no database object.** The SQL lives in
[`notes-audit-role-match.draft.sql`](notes-audit-role-match.draft.sql), which is
deliberately **not** in `supabase/migrations/`, so merging this PR deploys nothing.
Follows PR #991 (test + docs fix). Touches no billing, invoice, payment or payout code.

Labels: **ran** = executed this session; **read** = read in code / live
definitions; **inferred** = my conclusion.

Owner decision (2026-11-01): **the accounting manager CAN delete any note at any
time.** Override roles stay `app_manager`, `executive_director`, `admin`,
`accounting_manager`.

---

## 1. Record who deleted and who restored a note, and when

### Today
- **(ran)** Live `resident_note` has `deleted_at` only. There is no
  `deleted_by_user_id`, `deletion_reason`, `restored_at` or `restored_by_user_id`,
  although `docs/RESIDENT_NOTES.md:20-21` lists the first two.
- **(ran)** `audit_log` holds 0 rows for `resident_note`. So today nobody can
  tell who deleted or restored a note. One live note was deleted 27 days after
  it was written, and its deleter can't be identified.

### Proposal (both, recommended)
- **Columns** on `resident_note`, for display: `deleted_by_user_id`,
  `restored_at`, `restored_by_user_id`. They hold the *latest* delete and restore.
- **One `audit_log` row per delete and per restore**, for full history (a note
  can be deleted and restored more than once; the columns only keep the last).
  `audit_log` already backs `/audit-log`, and users can only read it
  (**ran:** its single policy is `audit_log_read_restricted`, SELECT only). So a
  browser can't forge or erase these rows. Shape matches `set_room_type`'s rows:
  `entity_type 'resident_note'`, `action 'delete' | 'restore'`, `resident_id`,
  `field_changes = {deleted_at: {old, new}}`, actor id / email / name.
- Writing to `audit_log` needs the three note functions to run as
  `SECURITY DEFINER` (the caller has no INSERT right on `audit_log`). That is
  part of item 2.
- Not proposed: a separate log table. `audit_log` already does this job.
- Not proposed: a "deletion reason". The screen doesn't ask for one. Say if you
  want it added.

### SQL
See `notes-audit-role-match.draft.sql`, sections 1 and 3.

### Rolled-back dry run (ran on live, 2026-11-01)
Script: [`notes-audit-role-match.dryrun.sql`](notes-audit-role-match.dryrun.sql).
It is one transaction ending in `ROLLBACK`: it applies the draft, calls the
functions as real live logins, reports, and discards everything.

Actors:
- **AM:** the one `accounting_manager` login (platform role `user`).
- **HD:** a `home_director` login.

Note: a 3-day-old `billing_general` note that AM did not write, with 1 open follow-up.

| Step | Result |
|---|---|
| A. TODAY's live `note_soft_delete`, as AM | `{"error":"not_authorized"}` |
| C. Draft `note_soft_delete`, as AM | `{"success":true}` |
| C. State after delete | deleted; `deleted_by_user_id` = AM; open follow-ups 1 → 0; 1 cancelled with `note_deleted` |
| D. Draft `note_restore`, as HD | `{"error":"not_authorized"}` |
| E. Draft `note_restore`, as AM | `{"success":true}` |
| E. Draft `note_edit` (same body), as AM | `{"success":true,"unchanged":true}`: gate passes |
| E. Draft `note_soft_delete` / `note_edit`, as HD | both `{"error":"not_authorized"}`; `note_override_role()` = false |
| F. State after restore | not deleted; `deleted_by` = AM, `restored_by` = AM, `restored_at` set; open follow-ups back to 1 |
| F. `audit_log` rows | 2: `delete` then `restore`, actor = AM, name + resident set, `field_changes.deleted_at` old/new correct |
| F. Function security | all four `SECURITY DEFINER` = true (inside the transaction) |

**(ran)** After rollback, live was unchanged:
- 0 new columns and 0 new functions
- the three functions still `SECURITY INVOKER`
- the test note still active with 1 open follow-up
- 0 `resident_note` rows in `audit_log`
- ledger max still `20261031153915`

---

## 2. Make the server's checks match the screen's job-role rules

### The mismatch (read)
- **Screen** (`src/lib/notesAccess.js:75/96/123`) checks the *functional role*
  from `src/lib/AuthContext.jsx:211-233`: `functional_assignment.assigned_role`,
  or `app_manager` for a platform admin with no assignment row.
- **Server** (`note_soft_delete` / `note_edit` / `note_restore`, live = repo
  migration `20260625000000_note_edit_restore.sql`) compares the same four role
  names to `user_profile.role`, the *platform* role. **(ran)** Live, that column
  is only ever `admin` (4) or `user` (12). So only platform admins get the
  override, whatever their job role.

### Proposal
New `public.note_override_role()` (SECURITY DEFINER, same shape as
`is_legal_exec()`): an **active** login whose functional role (resolved exactly
as the screen does) is one of the four override roles. The three functions call
it instead of reading `user_profile.role`. The author windows are unchanged
(delete 1 h, edit 24 h, restore any time).

### Who this changes (ran, live 2026-11-01)

| Login | Platform role | Functional role | Override today (server) | Override after |
|---|---|---|---|---|
| The accounting manager login | user | accounting_manager | **no** | **yes (newly allowed)** |
| App manager (owner) | admin | app_manager | yes | yes |
| Executive director 1 | admin | executive_director | yes | yes |
| Executive director 2 | admin | executive_director | yes | yes |
| Executive director 3 | admin | executive_director | yes | yes |

- **Newly allowed: 1 account** (the accounting manager). It can then delete,
  edit and restore any note at any time, as the screen already shows it.
- **Newly refused: none.** No platform admin has a non-override job role today.
  (inferred) A future admin given e.g. `home_director` would lose the server
  override, matching the screen.
- **(ran)** No login has more than one `functional_assignment` row, so the
  helper's "any matching row" and the screen's "first row" agree.

### Other behaviour changes in the draft (inferred, please confirm)
1. `edit_history.edited_by_role` would store the functional role
   (e.g. `executive_director`) instead of the platform role (`admin` / `user`).
2. Deleting an already-deleted note returns `already_deleted` and changes
   nothing. Today it overwrites the original `deleted_at` and re-cancels follow-ups.
3. `anon` loses EXECUTE on the three functions. Today anon can call them but is
   always refused.
4. As `SECURITY DEFINER`, the functions no longer run under the caller's row
   rules. Today those rules are open (`authenticated_all`), so nothing changes in
   practice. The function checks are the only gate either way.

### Still open after this (fix C, separate decision)
`resident_note` and `note_follow_up` keep the `authenticated_all` (true/true)
policy, and authenticated users keep DELETE/UPDATE grants. A direct table write
still skips every rule above, and a direct soft-delete would leave no
`deleted_by` and no audit row. Item 1's audit only covers deletes that go
through the functions until fix C lands.

---

## 3. Task-to-note sync vs follow-ups (report only, no change proposed yet)

**What the sync does (read: `20261001170620_approval_questions_resident_notes.sql:169-300`;
ran: the live function has the same branches, SECURITY DEFINER):**
`resident_note_sync_approval_task(task_id)` mirrors an `approval_request` task
into one `billing_general` note.
- When the task's resident is removed, it sets `deleted_at = now()` (line 196).
  It does **not** touch `note_follow_up`. A manual delete cancels open follow-ups
  with `cancelled_reason = 'note_deleted'`.
- When the task's resident changes, it moves the note and sets
  `deleted_at = NULL` (lines 286-287).

**Can it cancel follow-ups like a manual delete? Yes (inferred).** It is the
single writer and already runs as `SECURITY DEFINER`, so adding the same
`UPDATE note_follow_up SET status='cancelled', cancelled_reason='note_deleted' …
WHERE note_id = … AND status='open'` in the unlink branch would work. `note_follow_up`
has no triggers (ran) and no status CHECK, so nothing else fires. Using the same
`note_deleted` marker means a later restore (manual or by the sync) reopens only
those follow-ups.

**Things to decide before building it (inferred):**
1. **Relink also restores a hand-deleted note.** Lines 286-287 clear
   `deleted_at` whenever the task's resident changes, even if a *person* deleted
   the note. Option: only auto-restore notes the sync itself deleted (needs
   `deleted_by_user_id IS NULL` from item 1, or a marker).
2. **Follow-ups don't move with the note.** `note_follow_up.resident_id` stays on
   the old resident when the sync moves the note. Reopened follow-ups would point
   at the old resident.
3. **Alerts.** A manual delete doesn't touch follow-up alerts either. Whether
   `syncFollowUpAlerts` skips cancelled follow-ups wasn't checked.
4. With item 1 in place, the sync would also write an `audit_log` row
   (`source 'system'`, actor NULL) on unlink and relink.

**Live impact today (ran):** 6 task-sourced notes, 0 of them deleted, 0
follow-ups on any of them. There are also 0 open follow-ups on any deleted note,
from any cause. So this is a latent gap with nothing to clean up.

---

## Approval checklist
- [ ] Item 1: columns + `audit_log` rows (as drafted)? Add a deletion reason?
- [ ] Item 2: server role check = screen rule (as drafted), incl. the 4
      behaviour changes listed?
- [ ] Item 3: build the follow-up cancel in the sync? Decide points 1–3 first.
- [ ] Fix C (close `authenticated_all` on both note tables): separate approval.

On approval, items 1 + 2 ship as **one** migration file (current UTC version,
later than the ledger max at merge time), with a pinning test, and are verified
live after merge (CLAUDE.md §0A rules 3–4).
