# First real run in Claude Code Cloud (the proof)

**Status of the claims in this repository**

| Claim | Implemented | Verified locally (tests) | Proven in Claude Code Cloud |
|---|---|---|---|
| Direct assignments and tickets in one queue; dashboard sections | yes | yes (SQL proofs, unit tests, build) | n/a (CRM side) |
| CRM → GitHub issue (redacted, hash-bound, duplicate-safe) | yes | yes (handler tests, SQL proofs) | **not yet** (needs your GitHub App) |
| Agent definition, skill, guard hook | yes | yes (guard decisions + CLI) | **not yet**: that cloud sessions load `.claude/` and run the hook is unverified |
| Scheduled task starts from the issue and follows the prompt | yes | simulated agent only | **not yet** |
| Status/PR/tests flow back to the CRM, automatically (webhook + background reconcile, no Refresh) | yes | yes (webhook handlers, SQL proofs, auto-sync unit tests) | investigation comments: reached the CRM only after a bug fix (#1036); the full return path with a PR and tests is **not yet** proven |
| Autonomous cycle (one approval: investigate, implement, test, repair, draft PR, result) | yes (issue mode, prompt, skill, guard, migration) | yes (prompt/skill/guard tests, SQL lifecycle, simulated agent) | **not yet**: needs the run below |

This page is how you turn the last column green. Fill the "Result" column as you go; anything that does not match is a finding, not a pass.

## A. Proof: the autonomous cycle on an unprotected change (ONE approval)
Reference scenario: add a unit test for the BAA status helper (`src/lib/baaStatus.js`, no test exists on `main`; neither file is protected).

1. CRM → AI Developer → **New engineering assignment**. Title: `Add a unit test for the BAA status helper`. Description: `Add src/lib/__tests__/baaStatus.test.js for src/lib/baaStatus.js covering: current, expiring soon, expired, and the stored not-signed and pending-review states, using a fixed date. Do not change baaStatus.js.` → Create.
2. Open it → **Send to Claude Code** → check the preview says **Autonomous run** (not protected, no findings) → **I reviewed this - send to GitHub**. **That is the only action you take.**

Then do nothing and watch the queue / thread (it updates by itself):

| # | Expected (and where you see it) | Result |
|---|---|---|
| 1 | GitHub issue by `<app>[bot]`, label `care-hub:approved`, body line `Mode: AUTONOMOUS RUN`, marker `mode=autonomous protected=0` | |
| 2 | Scheduled-task run starts; labels `accepted`, `investigating`, later `in-progress` appear; the thread shows each | |
| 3 | A **finding** message in the thread (what it found + its short plan). **No plan-approval button appears.** | |
| 4 | A `claude/…` branch and a **draft** PR whose body has `care-hub-ref:`; the thread shows "Draft PR ready" with the link | |
| 5 | The PR changes only `src/lib/__tests__/baaStatus.test.js` | |
| 6 | Checks on the PR: `care-hub tests…` passes, `care-hub protected-code review…` passes; the thread shows "tests passed" | |
| 7 | A **result** message in the thread: commands run and their real outcome, PR link | |
| 8 | If a check failed along the way: the run log shows at most 3 repair rounds; on a genuine blocker the thread shows a question instead of a PR | |
| 9 | You pressed nothing, approved nothing else, and the run log shows no `care-hub guard:` refusal | |

You review and merge the PR yourself. Nothing merges or deploys automatically.

## B. Protected, investigation-only: TKT-01061
Create the direct assignment (or use the real ticket): `Cash Not Deposited checkbox missing in PNI payment entry` / `Only invoice payments have the Cash Not Deposited checkbox. Please add it to the PNI payment entry.` (no real data).

| # | Expected | Result |
|---|---|---|
| 1 | Preview shows **Protected area: plan only** (not "Autonomous run"); implementation is not offered / is refused | |
| 2 | The run adds `care-hub:protected-review`, posts a finding and a plan naming the PNI payment entry dialog (not the Dashboard); **no branch, no PR** | |
| 3 | The thread shows "Requires protected-code review" | |

## If something does not match
Switch the CRM handoff off, pause the task, and send me the run log and the issue number. Typical causes: the task did not load `.claude/` (the prompt still carries every rule), the guard variable is missing, or the trigger did not fire (check the hourly event cap).

## Resuming a run whose plan did not reach the CRM (issue #1035)
The first live run posted its finding and plan comments, but the CRM never imported them: GitHub comment ids are now larger than 1e9 and the webhook reducer rejected them (answered `202 ignored`). Fixed in `fix: import finding/question/plan comments` (comment ids, "Refresh from GitHub" now replays comments, one message per GitHub comment id). To resume **without re-running the investigation**:
1. Merge the PR (it carries migration `20261113210000_ai_developer_github_comment_sync.sql`; check the ledger shows it).
2. Redeploy both functions by hand: `supabase functions deploy ai-dev-github` and `supabase functions deploy github-engineering-webhook --no-verify-jwt`.
3. CRM → AI Developer → open the thread → GitHub handoff → **Refresh from GitHub**. The finding and plan appear in the conversation, the thread shows "Plan proposed", and **Approve this plan** is offered. Nothing is sent to GitHub by refresh.
4. Read the plan, approve it, then continue as in section A step 5.
Future comments arrive through the webhook as before; the comment id makes a refresh and the webhook agree on one message.
