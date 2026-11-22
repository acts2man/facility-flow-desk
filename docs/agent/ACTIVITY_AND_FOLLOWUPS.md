# Activity Log and Follow-up Management

Two additions to the existing AI Developer, in one migration
(`supabase/migrations/20261122034532_ai_developer_activity_followups.sql`). Proof:
`bash scripts/verify-ai-developer-github-sql.sh` (326 PASS on a throwaway cluster, 100 of them for this feature).

**Post-deployment corrections (migration `20261122042112_ai_developer_activity_refs_and_grants.sql`).** Acceptance
against production found two defects, both now fixed:

1. **Nine of the seventeen live entries carried no evidence link.** The `link` and `release` triggers passed refs, but
   the backfill passed `'{}'::jsonb` for its message, assessment and release loops, and the message trigger passed
   nothing - so the entries projected from existing history had nothing to click. `ai_dev_activity_refs_resolve()` is
   now the single place that decides what an entry links to, and `ai_dev_activity_record()` calls it at the one INSERT
   choke point, so a future source cannot forget. A value the caller passes still wins, so an administrator's
   `evidence_url` is never replaced. An idempotent `UPDATE` filled the nine existing rows, merging computed keys *under*
   whatever a row already held; no `event_key`, timestamp or summary moved and the entry count is asserted unchanged.
   - **It never guesses.** A message carries no `link_id`, so a comment URL is built only when the thread has exactly
     one assignment with an issue number; a thread with two yields no link rather than a plausible wrong one. A release
     entry's commit comes from the release event named by its `event_key`, not from whatever sha the assignment happens
     to carry.
   - The append-only rule was **narrowed, not loosened**: with the transaction-local flag
     `app.ai_dev_activity_refs_fill` an UPDATE may change `refs` and nothing else - every other column, every DELETE and
     any UPDATE without the flag are refused as before. The flag is not a permission; the table still has RLS on, no
     policy and no grant, so a browser cannot issue the UPDATE at all.
2. **The eleven browser-callable functions kept PostgreSQL's default `GRANT EXECUTE TO PUBLIC`**, which `anon`
   inherits. Each gates on `ai_developer_is_admin()` as its first statement, so nothing leaked and no anonymous caller
   could do anything - but it contradicted this document, which claimed there was no anon grant. **That claim was
   wrong.** PUBLIC and anon are now revoked; `authenticated` (the administrator path) and `service_role` keep EXECUTE.
   The signatures are read from the catalogue rather than written out, the count is asserted, and the migration proves
   the privileges took effect in the same transaction. `aiDeveloperActivity.test.js` pins all of it.

The backfill is proven in a **second database**, where the five authoritative tables are filled *before* the migration is
applied (`supabase/tests/ai_developer_github/05_prebackfill_history.sql`, asserted by `06_backfill_proof.sql`). Every other
proof creates its records after the migrations, so the backfill loops over zero rows and its body never runs - the opposite
of a production merge. That gap hid a real defect: the link loop's variable was a generic `record`, which PostgreSQL cannot
cast to the table type `ai_dev_activity_refs` takes, so the migration aborted the first time the loop met a real row,
creating `ai_developer_activity` and never reaching `ai_developer_followup`.

---

## Why the activity log is derived, not written

The CRM already held the authoritative account of every engineering event:

| Record | What it already knows |
|---|---|
| `ai_developer_github_link` | one assignment: status, `status_source`, tests, protected-code check, `pr_*`, `release_state`, `merge_sha` |
| `ai_developer_github_event` | the webhook ledger, de-duplicated by GitHub's own delivery id |
| `ai_developer_message` | the agent's finding / question / plan / result comments, keyed by `github_comment_id` |
| `ai_developer_assessment` | the structured assessment and its revision |
| `ai_developer_release_event` | the release gate's phases, already unique per (link, phase, commit) |

So `ai_developer_activity` does not re-observe anything. Triggers on those five tables record one entry per fact, each
with a deterministic `event_key`:

```
link:<uuid>:sent            link:<uuid>:status:<status>     link:<uuid>:tests:<state>:<commit>
link:<uuid>:policy:<state>:<commit>    link:<uuid>:pr:<number>
message:<github_comment_id>            assessment:<uuid>:rev:<n>
release:<link>:<phase>:<commit>        followup:<uuid>:<status>
```

A unique index on `event_key` is the whole de-duplication story. A webhook redelivery, the manual "Refresh from GitHub"
replay and the migration's own backfill all collapse onto the same row, because they all describe the same fact.

**Nothing can be fabricated.** The table has RLS on, no policy and no grant to `anon` or `authenticated`, so no
browser can insert, edit or delete an entry; the only INSERT path is the definer-owned recorder. `UPDATE` and `DELETE`
are refused by trigger even for the owner.

**A deployment is never described as completed unless the gate said so.** `deploy_verified` is minted only from
`ai_developer_release_event` phase `deployed`, and `ai_dev_gh_release_record` already refuses that phase unless the
merge was recorded first. A merge produces `pr_merged` and nothing more; the dashboard's daily summary has only a
`deployments_verified` count to print, so it cannot imply a deployment that was not verified.

### The one labelled exception

`ai_developer_activity_record_historical(summary, occurred_at, evidence_url, …)` lets an administrator record something
that happened before this log existed or outside the pipeline. Those rows carry `source = 'manual_admin'`,
`verified = false` and a **mandatory https evidence URL**; a future timestamp is refused. The dashboard prints them as
*"recorded by an administrator, not observed by the pipeline"*.

### Reading it

- `ai_developer_activity_feed(from, to, search, kinds, limit)` — grouped by **Pacific** day (`occurred_on`), newest
  first, with free-text search and a kind filter.
- `ai_developer_activity_summary(day)` — counts only. It never writes a narrative.

Both are administrator-only, like the rest of `/ai-developer`.

---

## Follow-ups

`ai_developer_followup` records work an assessment or a run **uncovered but did not do**: problem, expected outcome,
priority, modules, dependencies, acceptance criteria, evidence, protection classification, status and next action,
linked to the thread, the originating assignment and the assessment.

### It cannot quietly disappear

- Every write goes through `ai_developer_followup_*`; a direct `INSERT`/`UPDATE` is refused by the guard.
- **A follow-up is never deleted.** `DELETE` is refused; you cancel it with a reason.
- `resolved` is refused unless there is a note saying **what was verified**, and by whom. Reopening clears the
  verification, so a reopened follow-up can never read as verified.
- **Nothing in the assessment or pull-request path closes one.** The proof closes the thread, merges the pull request and
  verifies the deployment, then asserts the follow-up is still open.

### Duplicates are impossible

`ai_dev_followup_fingerprint()` normalises case, punctuation and spacing (trimming *after* the substitution, so a
trailing `!!` is not a new problem). A partial unique index allows one **active** follow-up per problem per thread, and
re-recording the same residue returns the existing id instead of erroring — so a second run reporting the same thing is
idempotent, while a genuine recurrence after cancellation is allowed.

### Status

`open → dispatched → in_progress` and, from any of those, `blocked`, `resolved` (verified), `cancelled` (reason) or
`wont_do` (recorded decision). Each move demands what that move needs; there is deliberately no generic setter.

### Dispatch uses the pipeline that already exists

The three Stage C functions (`ai_dev_implement_candidates` / `_prepare` / `_reserve`) are **replaced** so one path
serves either an actionable assessment or an eligible follow-up. That means the **already-deployed `ai-dev-assess`
function needs no change**. An assessment still waiting to be built always wins; a follow-up is considered only when the
thread has none.

Eligibility for automatic dispatch: `status = 'open'`, **not protected**, at least one acceptance criterion, not already
dispatched, nothing of the thread's in flight, the ticket still open, `followup_dispatch_enabled` **and**
`implement_enabled` on, and within both daily caps (`followup_max_per_day`, default 2, and `implement_max_per_day`).

An assignment that already *finished* does not block follow-up work on that thread — otherwise residue could never be
worked at all — but anything in flight does.

### Protected work

Protected follow-ups are **escalated, never dispatched**: the guard refuses `status = 'dispatched'` even on a direct
write, `ai_dev_followup_next()` never offers one, and `_prepare` / `_reserve` refuse. Recording one writes a
`followup_escalated` entry in the activity log, and `ai_developer_followup_handoff(id)` returns a prepared handoff —
problem, expected outcome, acceptance criteria, dependencies, evidence, next action, and why a person is needed.

### The ticket's side

A follow-up writes **one internal note** when it is recorded and one when it is settled
(`is_internal = true`, `author_kind = 'ai'`). The reporter is never shown engineering detail: the proof asserts the
ticket is never told which function or file is involved, that no public reply is written whatever the
`report_to_reporter` switch says, and that `stamp_first_response` is unaffected.

---

## Switches

| Switch | Default | Effect |
|---|---|---|
| `followup_dispatch_enabled` | **off** | Send eligible unprotected follow-ups through the pipeline |
| `followup_max_per_day` | 2 | Hard daily cap on follow-up dispatches (0–10) |

Nothing else changed: the release gate, `implement_release_auto`, `report_to_reporter` and every protected-path rule are
exactly as they were. The release tick on a follow-up assignment still requires both release switches and still only
nominates — the independent gate decides for itself.

---

## TKT-01067 acceptance case

Seeded by the migration, conditionally and idempotently (a database without that ticket records nothing):

1. **The completed assessment.** The pipeline produced its own structured assessment of TKT-01067 live on
   **2026-11-17 at 16:19 PT**, about seven minutes after the assessment assignment was dispatched as issue #1061. The
   backfill records **that** row — `verified = true`, from `ai_developer_assessment` — so it is a gate-observed fact,
   not an administrator's account of one. The administrator-recorded note about the committed artifact
   (`docs/agent/acceptance/tkt-01067-assessment.json`) is written **only when no agent-produced assessment exists**, so
   the log never carries two competing accounts of the same event.
2. **The merged lead-creation change** — recorded as an administrator-recorded historical fact with PR #1060 as
   evidence, because the pipeline never observed that merge (the change was made by hand, not by the agent).
3. **The remaining duplicate-resident risk** — a tracked follow-up, classified **protected**, priority **high**,
   status `open`.

### What the live assessment found, and why the follow-up says what it says

The agent classified the ticket `training_request` / `training_reply` with `protected_area: true`, and it was right to:
by the time it ran, the lead-creation fix from PR #1060 was live, so an honest path existed and the reporter should
simply be shown it — *and* told it changed on 2026-11-17, so they are not told they were mistaken.

It then found something the hand-written assessment had missed. Converting such a lead does not merely ask for a second
override: **it inserts a second resident row for the same person.** `ConvertToResidentDialog` calls `Resident.create`
with `source_lead_id`, which exempts only the lead, so the discharged resident is still a strong match; and nothing
downstream catches the duplicate because `resident` RLS is open, `resident_match_key` has no unique constraint and
`trg_flag_duplicate_resident` only flags. The correct route — reactivating the resident — is a *narrower* role than
converting (`canReactivateResident` vs `canConvertToResident`), and `reactivate_resident()` takes no lead argument, so
reactivation leaves the new lead unconverted. A duplicate resident row would corrupt placement and billing, which
derive from Assignment and from the denormalised copies `sync_resident_from_assignment` keeps in step.

The seeded follow-up carries that finding, at **high** priority, with those acceptance criteria and dependencies.

The follow-up cannot be closed because the assessment is complete: the thread has a finished assessment (now a real one)
and the proof asserts the follow-up is still `open`.

## Known limitation

A dispatched follow-up travels in the assignment payload's `assessment` field, because that is the shape the deployed
issue builder renders. Its `intent` says plainly *"TRACKED FOLLOW-UP … not a fresh assessment"*, but the issue's heading
still reads "The assessment this comes from". Fixing the heading means editing and redeploying
`supabase/functions/_shared/githubHandoff.ts`; it is cosmetic, and it is deliberately not bundled with a database
migration.

<!-- temporary gate proof (issue #1081). This PR is never merged; it exists to confirm the protected-code check now fires on a non-claude branch. -->
