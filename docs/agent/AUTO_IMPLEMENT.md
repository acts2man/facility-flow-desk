# Stage C — an assessment becomes the work, and the ticket hears back

Status: **in the repository, switched OFF.** `implement_enabled` defaults to false, `implement_release_auto` defaults to
false, `report_to_reporter` defaults to false, and the dispatcher runs from the same hand-deployed `ai-dev-assess` edge
function and the same **inactive** cron job as Stage B. Nothing in this document has run against live.

Stage B ([`TICKET_ASSESSMENT.md`](TICKET_ASSESSMENT.md)) turns a support ticket into a structured assessment. Stage C is the
step after: an assessment that asks for a code change and says what "done" means becomes an implementation assignment with
nobody translating it, and the engineering thread's progress is mirrored back onto the ticket.

Migration: `supabase/migrations/20261118040000_ai_developer_auto_implement.sql`.
Proof: `bash scripts/verify-ai-developer-github-sql.sh` (replays Stage B and Stage C on a throwaway cluster; 200 PASS lines).

---

## What makes an assessment eligible

`ai_dev_implement_candidates(limit)` returns a thread only when **all** of these hold. The list lives in SQL, not in the
dispatcher, so a bug in the TypeScript cannot widen it:

| Condition | Why |
|---|---|
| `recommendation = 'code_change'` | A training request, a configuration problem or a data problem is not code to write. |
| `confidence <> 'low'` | A low-confidence assessment is a reason to ask a person, not to start building. |
| at least one acceptance criterion | Without one there is no definition of done, so there is nothing to verify against. |
| at least one evidence path | A change justified by nothing read is a guess. `ai_dev_assess_problem()` refuses it at the source too. |
| no open questions | An assessment that ended in a question is waiting for an answer, not for an implementation. |
| `protected_area = false` **and** the thread's `protected_review = false` | Protected work is never implemented automatically, whatever the switches say. |
| the thread has no live `implement` link | One implementation per thread, ever. A second attempt is a human decision. |
| the day's `implement_max_per_day` is not used up | A runaway dispatcher costs money and review attention. |

`ai_dev_implement_prepare()` re-checks every one of these and raises rather than returning a half-prepared assignment, so a
race between the candidate read and the dispatch cannot smuggle an ineligible thread through.

## What reaches GitHub

The issue body carries the assessment **verbatim** — intent, kind, confidence, summary, requirements, acceptance criteria,
cross-module risks, regression tests and evidence — under a heading that says to implement that and not to re-scope it. The
agent is told to read the knowledge store (`arch.mjs`, `knowledge.mjs`) rather than infer the schema from client code, and to
re-pin any record whose evidence it changes; CI fails the pull request if it does not.

Before anything is reserved, the assembled title and body go through the same fail-closed scan as Stage B. A hit records
counts only on `ai_developer_thread.assess_blocked_at` and dispatches nothing. If the resident-name check itself cannot run,
the whole run dispatches nothing — the scan is never skipped because it was unavailable.

## The release tick is not this dispatcher's decision

`ai_dev_implement_reserve()` sets the pull request's "may be considered for automatic release" tick only when:

```
release_enabled AND implement_release_auto AND NOT assessment.protected_area AND NOT thread.protected_review
```

The tick is a nomination, not a release. The gate in `.github/workflows/` still runs every check for the exact commit,
verifies the deployment and the live application afterwards, and pauses all automatic merging on any failure
([`AUTO_RELEASE.md`](AUTO_RELEASE.md)). The pull request is opened as a **draft**, which cannot merge at all.

## Reporting back to the ticket

`ai_dev_mirror_to_ticket()` fires after each `ai_developer_message` insert:

- Every engineering status line becomes an **internal note** on the ticket (`is_internal = true`, `author_kind = 'ai'`,
  prefixed `AI Developer: `). Internal notes are excluded from `stamp_first_response`, so mirroring cannot make the ticket
  look answered when nobody has answered it — the SLA metric stays honest.
- **Exactly one** public reply ever reaches the reporter, keyed on `metadata ? 'ai_developer_outcome'`, and only once the
  work is merged or deployed **and** the owner turned `report_to_reporter` on. Later status lines add nothing. The default is
  internal notes only.

## The switches

`ai_developer_implement_get_config()` / `_set_config()` (platform administrator only; the UI is on `/support` under
"Claude Code via GitHub"):

| Switch | Default | Effect |
|---|---|---|
| `implement_enabled` | off | Dispatch eligible assessments as implementation assignments. |
| `implement_max_per_day` | 2 | Hard daily cap, 0–20. |
| `implement_release_auto` | off | Nominate those pull requests for automatic release. Needs `release_enabled` too. |
| `report_to_reporter` | off | Allow the single public reply. |

## To turn it on

1. Deploy `ai-dev-assess` by hand (`supabase functions deploy ai-dev-assess --no-verify-jwt`) with its `CRON_TOKEN` secret
   set to the same value as the Vault secret `timesheet_cron_token`. It is not in `supabase/config.toml`, so no merge
   deploys it (§11 of CLAUDE.md).
2. Activate the cron job:
   `select cron.alter_job((select jobid from cron.job where jobname = 'ai-dev-assess-tickets'), active := true);`
3. Switch on `assess_enabled` first and read a few assessments before switching on `implement_enabled`.
4. Leave `implement_release_auto` off until several of these pull requests have been reviewed by hand.

## What is still not proven

- Nothing here has run against live. The SQL is proven on a throwaway cluster, the dispatcher by unit tests.
- The Netlify deploy signal names on `main` remain unobserved, so the gate's post-merge deployment check is unverified in
  production (recorded as an open question in the knowledge store).
