# Resident Notes System

A multi-type, role-gated notes system on the resident profile, with routable
follow-ups, a server-enforced snooze ladder, manager-approval escalation, a
"My Follow-ups" dashboard widget, and Alerts-tab integration. It **replaces the
old "Care Notes" tab** (the legacy `CareNote` entity and `CareNotesTab.jsx`
remain in the repo; existing care notes are migrated forward — nothing deleted).

> Role naming: CLAUDE.md §10 calls one role "Operations Supervisor"; the code
> identifier is **`office_manager`**, which is authoritative throughout this feature.

---

## Entities (`entities/*.json` — deploy path; `base44/entities/*.jsonc` doc mirrors)

### `ResidentNote`
`resident_id`, `llc_id`, `note_type` (enum: `care`, `billing_general`,
`billing_collections`, `administrative`, `internal`), `body`, `author_user_id`,
`author_role`, `pinned`, `attachments[]`, `thread[]` (completion/reply entries),
`source_care_note_id` (idempotent migration), `deleted_at`, `deleted_by_user_id`,
`deletion_reason` (soft-delete only).

### `NoteFollowUp`
`note_id`, `resident_id`, `llc_id`, `assigned_to_user_id`, `assigned_by_user_id`,
`due_date` (date), `status` (`open`/`completed`/`cancelled`), `snooze_count`,
`snooze_history[]` (`snooze` + `reassigned` events), `escalation_notified`,
`manager_approval_granted`, `manager_approver_user_id`, `completion_reply`,
`completed_at`, `completed_by_user_id`, `active_alert_id`, soft-delete fields.

### `ManagerApprovalRequest`
`follow_up_id`, `resident_id`, `llc_id`, `requested_by_user_id`, `assignee_role`,
`manager_role`, `manager_user_id`, `status` (`pending`/`granted`/`denied`),
`resolved_by_user_id`, `resolved_at`. One live request per follow-up.

### Additive changes
- `SystemAlert`: new `notes` domain value + `assigned_to_user_id` (personally-routed alerts).
- `ResidentAlert`: new `note_follow_up` alert_type + `source_follow_up_id` + `action_url`
  (existing fields, incl. `create_care_note`, preserved).

---

## RBAC matrix (`canAccessNoteType(role, noteType, action)` in `src/lib/permissions.js`)

Read and write are identical. Explicit whitelist — **no admin/ED fallthrough**.

| Role | care | billing_general | billing_collections | administrative | internal |
|------|:--:|:--:|:--:|:--:|:--:|
| caregiver | ✓ | ✗ | ✗ | ✗ | ✗ |
| placement_agent (changed 2026-11-12, owner decision) | ✓ | ✓ | ✓ | ✓ | ✓ |
| accounting_manager | ✓ | ✓ | ✓ | ✓ | ✓ |
| home_admin | ✓ | ✓ | ✓ | ✓ | ✓ |
| home_director | ✓ | ✓ | ✓ | ✓ | ✓ |
| office_manager | ✓ | ✓ | ✓ | ✓ | ✓ |
| executive_director | ✓ | ✓ | ✓ | ✓ | ✓ |
| app_manager | ✓ | ✓ | ✓ | ✓ | ✓ |
| resident_services_coordinator | ✓ | ✓ | ✓ | ✓ | ✓ |
| **compliance_manager** | ✗ | ✗ | ✗ | ✗ | ✗ (explicitly excluded) |

The composer chips (write), feed/filter (read), and assignee dropdown (read)
all consult this helper. Backends inline-copy the matrix (Deno no-cross-import).

---

## Snooze ladder (`src/lib/snoozeLadder.js`; enforced in `snoozeFollowUp`)

`snooze_count` = count *before* the attempt:

| Transition | Behavior |
|---|---|
| 0→1, 1→2, 2→3 | allowed (normal) |
| 3→4 | allowed **and** notifies the note author (SystemAlert + email), sets `escalation_notified` |
| 4→5 | **blocked** unless `manager_approval_granted` — then allowed exactly once |
| 5+ | terminal, never allowed |

Banner tone/copy escalates by attempt (neutral 1–2 → amber 3 → amber warning 4 →
red request-approval 5). Enforcement is **server-side**, not just UI.

### Manager-approval routing (`managerRoleFor`)
accounting_manager→executive_director · accounting→accounting_manager ·
home_admin→home_director · home_director→executive_director ·
office_manager→executive_director · RSC→executive_director ·
executive_director→app_manager · caregiver→home_admin. No mapped manager → falls
back to executive_director.

---

## Backend functions (`base44/functions/*/entry.ts`)

| Function | Purpose |
|---|---|
| `snoozeFollowUp` | Enforce ladder; notify author at 3→4; block 4→5 w/o approval |
| `completeFollowUp` | Complete, write `completion_reply`, append to note thread, dismiss alert |
| `reassignFollowUp` | Reassign (counter carries over), validate new assignee read access, notify (alert only) |
| `requestSnoozeApproval` | Create `ManagerApprovalRequest`, route to manager (alert + email) |
| `resolveSnoozeApproval` | Manager grant/deny; on grant set `manager_approval_granted`; notify requester (alert) |
| `syncFollowUpAlerts` | **Scheduled daily (PT)** — raise `ResidentAlert` on due date only; idempotent |
| `migrateCareNotesToResidentNotes` | One-time, idempotent (`source_care_note_id`) |
| `softDeleteNote` | 1h author window / app_manager, executive_director, admin override (accounting_manager removed 2026-12-11); cancel open follow-ups |
| `listAssignableNoteUsers` | Active users + functional role for the assignee dropdown |

### Delete / edit / restore rules (changed by owner decisions 2026-12-11 and 2026-12-12)

Screen gates live in `src/lib/notesAccess.js`; the database re-checks in the
`note_soft_delete` / `note_edit` / `note_restore` functions.

| Action | Author | Override roles (any note, any time) |
|---|---|---|
| Delete (soft) | within 1 hour of creation | app_manager, executive_director, admin |
| Edit body | within 24 hours of creation (never a deleted note) | app_manager, executive_director, admin |
| Restore | any time | app_manager, executive_director, admin |

- **Accounting Manager can no longer delete, restore or edit other people's notes** (delete / restore: owner
  decision 2026-12-11, restating 2026-10-20; edit: owner decision 2026-12-12, migration
  `20261212052500_note_edit_remove_accounting_manager.sql`, which removes the one word from `note_edit` and
  `canEditNote`). She keeps the author rights on her OWN notes (edit within 24 hours, delete within 1 hour).
  The three actions now carry the same override list (`NOTE_DELETE_RESTORE_OVERRIDE_ROLES`).
- **Known gap (read on live 2026-12-12, NOT closed by that change):** the functions are the rule, not a lock.
  `resident_note_update_authenticated` is `FOR UPDATE TO authenticated USING (true) WITH CHECK (true)`, `authenticated`
  holds table UPDATE, and `resident_note` has no triggers, so any signed-in login can change another person's note
  body (and `author_user_id`, `deleted_at`, `edit_history`) with a direct API UPDATE and leave no edit trail. Same
  for `care_note` and `note_follow_up`. Closing it is an owner decision (route every body edit through `note_edit`
  and stop direct UPDATE of those columns); see the PR description.
- **Nobody can permanently delete a note.** Soft delete (`deleted_at`) and `note_restore` are the only ways a
  note leaves or returns to the feed. `resident_note`, `care_note` and `note_follow_up` have SELECT / INSERT /
  UPDATE policies for signed-in logins and **no DELETE policy** (migration
  `20261211140500_notes_delete_gate_and_close_delete_policy.sql`), so a direct DELETE through the API matches
  zero rows. The only hard removal is the cascade when the resident row itself is deleted (Purge Test Resident),
  which the database runs as the table owner.
- The functions read `user_profile.role` (the platform role), not the functional role. On live that is the same
  four logins as the App Manager / Executive Director seats (all hold platform `admin`), but a person who holds
  one of those functional roles WITHOUT platform `admin` would see the buttons and be refused by the database.
`src/lib/__tests__/notesAccess.test.js` pins the delete rule.

**Known gaps (open, not fixed):**
- The database functions compare these role names to `user_profile.role`,
  which holds only `admin` / `user`. So on the server only platform admins get
  the override. An accounting manager who is not a platform admin sees the
  Delete button on any note, but the database refuses the delete.
- `resident_note` and `note_follow_up` have one open policy for every
  signed-in user (`authenticated_all`). A direct table write skips all of the
  rules above.

### Notification policy
- 3→4 author escalation: **SystemAlert + email**
- Reassignment: **SystemAlert only** (avoids noise)
- Manager approval request: **SystemAlert + email** (time-sensitive)
- Approval grant/deny back to requester: **SystemAlert only**

---

## UI

- **Tab**: `ResidentDetail` renames "Care Notes" → **"Notes"**; shown to every role
  with any note access, including `placement_agent` since 2026-11-12. Deep link `/residents/:id?tab=notes&note=<id>` highlights
  and scrolls to a note. An unreadable `?note` falls through silently (the feed
  only contains readable notes — nothing to highlight, no error).
- **Composer**: write-gated type chips, body, collapsible follow-up (date default
  +7d, read-gated assignee dropdown defaulting to self), pin toggle (soft cap 5 —
  6th pin shows a friction dialog with override), attach (mirrors documents flow).
- **Feed**: filter row (All visible + each readable type), pinned-first reverse-chron,
  type badge / author / body / attachments / follow-up indicator with snooze-count
  badge, note thread, inline snooze history.
- **Modals**: completion (reply + Complete/Reassign/Snooze), snooze (tone-adaptive),
  reassign (read-access-filtered).
- **Dashboard widget** "My Follow-ups" on: accounting_manager, home_admin,
  home_director, office_manager, executive_director, app_manager, RSC. **Not** on
  caregiver or placement_agent. Top 5 sorted overdue→today→upcoming; "View all"
  → `/my-followups`.

---

## Migration

`migrateCareNotesToResidentNotes` (admin-only, idempotent):
`care`→`care`; `communication`→`internal` (body prefixed
`[migrated from legacy communication] `); `internal`→`internal`. `author_role`
resolved from FunctionalAssignment where possible (else null); `llc_id` derived
from Assignment→Facility. Re-running selects nothing (dedupe on
`source_care_note_id`). Pure logic lives in `src/lib/careNoteMigration.js`
(unit-tested; backend inline-copies it).

The `ResidentAlertsTab` "Also add to notes" bridge now writes a `ResidentNote`
(`note_type="care"`) instead of a legacy `CareNote`.

---

## Tests

`npm test` (vitest) — 38 tests across 4 files, all passing. Pure logic only:
`canAccessNoteType` full matrix, snooze ladder transitions (incl. 4→5 block +
approval grant), assignee read-access filtering, soft-delete policy, and migration
mapping + idempotency.

---

## Base44 entity-sync verification (post-merge — do BEFORE smoke testing)

GitHub→Base44 schema sync via `entities/*.json` is **unverified for this app**
(CLAUDE.md §0). After merge and the 2-commit sync, confirm `ResidentNote`,
`NoteFollowUp`, and `ManagerApprovalRequest` appear in Base44. **If they do not,
STOP** and use the Base44 AI `write_file` fallback before any UI testing.

---

## Approval-request history (`source_task_id`)

Every `approval_request` task that has a `resident_id` gets **exactly one**
`billing_general` note on that resident (author = the requester), linked by
`resident_note.source_task_id` (unique). The note body is what was requested
(category, amount, "Done when", requested by, due date); its `thread` carries the
request's history:

| thread `kind` | Source |
|---|---|
| `question` | `task_comment.kind = 'question'` — an approver's "Ask a question" |
| `reply` | the requester's comment while a question was pending (labelled by trigger) |
| `comment` | any other comment on the request |
| `decision` | `task_event` approved / declined / cancelled / reopened |

Written only by `public.resident_note_sync_approval_task(task_id)` — idempotent,
called by triggers on `task`, `task_comment` and `task_event`, so it works from
any page. Task entries are keyed by `source_ref` (`task_comment:<id>` /
`task_event:<id>`) and rebuilt on each sync; non-task entries (e.g. follow-up
completions) are kept. If the task's resident changes the note moves with it; if
the resident is removed the note is soft-deleted. The note body refreshes from
the task until someone edits it by hand.

The note card shows **Open approval request** (`/tasks?task=<id>`); the task
dialog shows **View in resident Notes** (`/residents/:id?tab=notes&note=<id>`).
Migration: `20261001170620_approval_questions_resident_notes.sql`. Questions and
the "Question pending" badge: `src/lib/approvalQuestions.js`.
